import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import { exportMineXlsx } from '../src/controllers/vendorOrder.controller.js';
import { vendorOrdersRouter } from '../src/routes/vendorOrder.routes.js';
import {
    buildVendorOrderXlsx,
    exportOrderXlsx,
} from '../src/services/vendorOrder.service.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const SUMMARY_FIELDS = [
    'Field',
    'Order Number',
    'Order Type',
    'Status',
    'Vendor',
    'Contact Person',
    'Email',
    'Mobile',
    'Branch Code',
    'Branch',
    'Created (IST)',
    'Sent (IST)',
    'Confirmed (IST)',
    'Rejected (IST)',
    'Cancelled (IST)',
    'Completed (IST)',
    'Instructions',
    'Vendor Reply',
    'Item Lines',
    'Total Pieces',
];

const ITEM_HEADERS = [
    'Line',
    'Product',
    'Vendor Product Code',
    'Category',
    'Quantity (PCS)',
    'Net Weight / Piece (g)',
    'Total Net Weight (g)',
    'Gross Weight / Piece (g)',
    'Total Gross Weight (g)',
    'Diamond / Piece (ct)',
    'Total Diamond (ct)',
];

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

const readWorkbook = (buffer) => XLSX.read(buffer, {
    type: 'buffer',
    raw: true,
});

const sheetRows = (workbook, sheetName) => XLSX.utils.sheet_to_json(
    workbook.Sheets[sheetName],
    { header: 1, defval: '', raw: true },
);

const workbookValues = (workbook) => workbook.SheetNames
    .flatMap((sheetName) => sheetRows(workbook, sheetName).flat())
    .map(String)
    .join(' | ');

const baseOrder = (overrides = {}) => ({
    id: 900000001,
    order_no: 'VO-202607-0002',
    order_type: 'catalog',
    status: 'confirmed_by_vendor',
    vendor_id: 900000002,
    vendor_name: 'Jewellex India Pvt Ltd.',
    contact_person: 'Mayank Nagotra',
    vendor_email: 'mayank@example.com',
    vendor_mobile: '9871618683',
    branch_id: 900000003,
    branch_code: 'KHO',
    branch_name: 'Mohali Citi Center 3',
    created_at: '2026-07-07T17:14:46.000Z',
    sent_at: '2026-07-07T17:14:47.000Z',
    confirmed_at: '2026-07-23T06:13:13.000Z',
    rejected_at: null,
    cancelled_at: null,
    completed_at: null,
    vendor_instructions: 'Pack each bracelet separately.',
    manager_remarks: 'Pack each bracelet separately.',
    vendor_remarks: 'Accepted for production.',
    source_batch_id: 'INTERNAL-SOURCE-BATCH-MUST-NOT-EXPORT',
    created_by_type: 'admin',
    created_by_id: 900000004,
    items: [],
    ...overrides,
});

test('buildVendorOrderXlsx emits the exact vendor-safe catalog workbook contract', () => {
    const formulaLikeValues = {
        vendor_name: ' =HYPERLINK("https://bad.example")',
        contact_person: ' +SUM(1,2)',
        vendor_email: ' -cmd@example.com',
        vendor_mobile: ' @SUM(1,2)',
    };
    const order = baseOrder({
        ...formulaLikeValues,
        items: [
            {
                id: 900000101,
                product_id: 900000201,
                source_line_key: 'PRIVATE-CATALOG-SOURCE-LINE',
                quantity: 2,
                snapshot_name: 'BRACELET LADIES',
                snapshot_vendor_tag_id: 'LMD0998',
                snapshot_master_category: 'diamond-jewellery',
                snapshot_net_weight: '4.34',
                snapshot_gross_weight: '4.43',
                snapshot_diamond_carat: '0.44',
                snapshot_primary_photo: 'PRIVATE-CATALOG-PHOTO.jpg',
                primary_photo_url: '/api/photos/900000301',
            },
            {
                id: 900000102,
                product_id: 900000202,
                source_line_key: 'PRIVATE-CATALOG-SOURCE-LINE-2',
                quantity: 1,
                snapshot_name: 'BRACELET LADIES',
                snapshot_vendor_tag_id: 'LMD5530',
                snapshot_master_category: 'gold-plain',
                snapshot_net_weight: 2.86,
                snapshot_gross_weight: 2.9,
                snapshot_diamond_carat: 0.13,
                snapshot_primary_photo: 'PRIVATE-CATALOG-PHOTO-2.jpg',
                primary_photo_url: '/api/photos/900000302',
            },
        ],
    });

    const exported = buildVendorOrderXlsx(order);

    assert.equal(exported.filename, 'vendor-order-VO-202607-0002.xlsx');
    assert.equal(exported.contentType, XLSX_MIME);
    assert.ok(Buffer.isBuffer(exported.buffer));
    assert.ok(exported.buffer.length > 0);

    const workbook = readWorkbook(exported.buffer);
    assert.deepEqual(workbook.SheetNames, ['Order Summary', 'Category Summary', 'Items']);

    const summaryRows = sheetRows(workbook, 'Order Summary');
    assert.deepEqual(summaryRows.map(([field]) => field), SUMMARY_FIELDS);
    assert.deepEqual(summaryRows[0], ['Field', 'Value']);

    const summary = Object.fromEntries(summaryRows.slice(1));
    assert.equal(summary['Order Number'], 'VO-202607-0002');
    assert.equal(summary['Order Type'], 'Catalog');
    assert.equal(summary.Status, 'Confirmed');
    assert.equal(summary['Branch Code'], 'KHO');
    assert.equal(summary.Branch, 'Mohali Citi Center 3');
    assert.equal(summary['Created (IST)'], '07-Jul-2026 22:44:46 IST');
    assert.equal(summary['Sent (IST)'], '07-Jul-2026 22:44:47 IST');
    assert.equal(summary['Confirmed (IST)'], '23-Jul-2026 11:43:13 IST');
    assert.equal(summary['Rejected (IST)'], '');
    assert.equal(summary['Cancelled (IST)'], '');
    assert.equal(summary['Completed (IST)'], '');
    assert.equal(summary.Instructions, 'Pack each bracelet separately.');
    assert.equal(summary['Vendor Reply'], 'Accepted for production.');
    assert.equal(summary['Item Lines'], 2);
    assert.equal(summary['Total Pieces'], 3);

    for (const [field, unsafeValue] of Object.entries({
        Vendor: formulaLikeValues.vendor_name,
        'Contact Person': formulaLikeValues.contact_person,
        Email: formulaLikeValues.vendor_email,
        Mobile: formulaLikeValues.vendor_mobile,
    })) {
        assert.equal(summary[field], `'${unsafeValue}`,
            `${field} must escape a formula marker that follows leading whitespace`);
    }

    const summarySheet = workbook.Sheets['Order Summary'];
    for (const address of ['B5', 'B6', 'B7', 'B8']) {
        assert.equal(summarySheet[address].t, 's');
        assert.equal(summarySheet[address].f, undefined,
            `${address} must remain plain text, never an Excel formula`);
    }
    assert.equal(summarySheet.B19.t, 'n');
    assert.equal(summarySheet.B20.t, 'n');

    /* Category rollup sheet — totals are per-piece values × quantity, gold
       and PJWS lead with weight, diamond with carat, and the sheet closes on
       an order total. Same numbers the detail screen and the PDF print. */
    const categoryRows = sheetRows(workbook, 'Category Summary');
    assert.deepEqual(categoryRows[0], [
        'Category', 'Product', 'Item Lines', 'Pieces',
        'Net Weight (g)', 'Gross Weight (g)', 'Diamond (ct)',
    ]);
    assert.deepEqual(categoryRows.slice(1), [
        /* Gold Plain sorts first (catalog order), 1 pc at 2.86 g. */
        ['Gold Plain', 'All products', 1, 1, 2.86, 2.9, 0.13],
        ['Gold Plain', 'BRACELET LADIES', 1, 1, 2.86, 2.9, 0.13],
        /* Diamond line is qty 2, so 4.34 g and 0.44 ct each are doubled. */
        ['Diamond Jewellery', 'All products', 1, 2, 8.68, 8.86, 0.88],
        ['Diamond Jewellery', 'BRACELET LADIES', 1, 2, 8.68, 8.86, 0.88],
        ['Total', '', 2, 3, 11.54, 11.76, 1.01],
    ]);

    const itemsRows = sheetRows(workbook, 'Items');
    assert.deepEqual(itemsRows[0], ITEM_HEADERS);
    assert.deepEqual(itemsRows[1], [
        1,
        'BRACELET LADIES',
        'LMD0998',
        'Diamond Jewellery',
        2,
        4.34,
        8.68,
        4.43,
        8.86,
        0.44,
        0.88,
    ]);
    assert.deepEqual(itemsRows[2], [
        2,
        'BRACELET LADIES',
        'LMD5530',
        'Gold Plain',
        1,
        2.86,
        2.86,
        2.9,
        2.9,
        0.13,
        0.13,
    ]);

    const itemsSheet = workbook.Sheets.Items;
    for (const address of [
        'A2', 'E2', 'F2', 'G2', 'H2', 'I2', 'J2', 'K2',
        'A3', 'E3', 'F3', 'G3', 'H3', 'I3', 'J3', 'K3',
    ]) {
        assert.equal(itemsSheet[address].t, 'n', `${address} must be a numeric Excel cell`);
    }

    const exportedValues = workbookValues(workbook);
    for (const privateValue of [
        '900000001',
        '900000002',
        '900000003',
        '900000004',
        '900000101',
        '900000102',
        '900000201',
        '900000202',
        '900000301',
        '900000302',
        'INTERNAL-SOURCE-BATCH-MUST-NOT-EXPORT',
        'PRIVATE-CATALOG-SOURCE-LINE',
        'PRIVATE-CATALOG-SOURCE-LINE-2',
        'PRIVATE-CATALOG-PHOTO.jpg',
        'PRIVATE-CATALOG-PHOTO-2.jpg',
        '/api/photos/',
    ]) {
        assert.equal(exportedValues.includes(privateValue), false,
            `workbook must not expose internal value "${privateValue}"`);
    }
    assert.equal(
        ITEM_HEADERS.some((header) => /\b(?:id|source|photo)\b/i.test(header)),
        false,
        'the item sheet must not expose internal ID, source, or photo columns',
    );
});

test('buildVendorOrderXlsx exports self-contained replacement snapshot fields', () => {
    const exported = buildVendorOrderXlsx(baseOrder({
        order_no: 'VO-202607-0042',
        order_type: 'replacement',
        status: 'sent_to_vendor',
        confirmed_at: null,
        vendor_instructions: 'Remake to the sold-piece specification.',
        vendor_remarks: null,
        source_batch_id: 'PRIVATE-REPLACEMENT-BATCH',
        items: [{
            id: 900000401,
            product_id: null,
            source_line_key: 'PRIVATE-REPLACEMENT-SOURCE-LINE',
            quantity: 1,
            snapshot_name: 'CUSTOM BANGLE',
            snapshot_vendor_tag_id: 'VPC-991',
            snapshot_master_category: 'pjws',
            snapshot_net_weight: 20.5,
            snapshot_gross_weight: 22.75,
            snapshot_diamond_carat: null,
            snapshot_primary_photo: 'PRIVATE-REPLACEMENT-PHOTO.jpg',
            primary_photo_url: '/api/uploads/PRIVATE-REPLACEMENT-PHOTO.jpg',
        }],
    }));

    assert.equal(exported.filename, 'vendor-order-VO-202607-0042.xlsx');
    const workbook = readWorkbook(exported.buffer);
    const summary = Object.fromEntries(sheetRows(workbook, 'Order Summary').slice(1));
    assert.equal(summary['Order Type'], 'Replacement');
    assert.equal(summary.Status, 'Sent to Vendor');
    assert.equal(summary.Instructions, 'Remake to the sold-piece specification.');
    assert.equal(summary['Vendor Reply'], '');
    assert.equal(summary['Item Lines'], 1);
    assert.equal(summary['Total Pieces'], 1);

    const itemsRows = sheetRows(workbook, 'Items');
    assert.deepEqual(itemsRows[1], [
        1,
        'CUSTOM BANGLE',
        'VPC-991',
        'PJWS Jewellery',
        1,
        20.5,
        20.5,
        22.75,
        22.75,
        '',
        '',
    ]);

    const exportedValues = workbookValues(workbook);
    assert.doesNotMatch(
        exportedValues,
        /900000401|PRIVATE-REPLACEMENT-(?:BATCH|SOURCE-LINE|PHOTO)|\/api\/uploads\//,
    );
});

test('formula-like branch, remarks, product, code, and category values stay plain text', () => {
    const exported = buildVendorOrderXlsx(baseOrder({
        branch_code: ' =BRANCH()',
        branch_name: ' +SUM(1,2)',
        manager_remarks: ' -DDE payload',
        vendor_remarks: ' @REMOTE payload',
        items: [{
            quantity: 1,
            snapshot_name: ' =HYPERLINK("https://bad.example")',
            snapshot_vendor_tag_id: ' +SUM(1,2)',
            snapshot_master_category: ' @UNSAFE CATEGORY',
            snapshot_net_weight: 1,
            snapshot_gross_weight: 1,
            snapshot_diamond_carat: null,
        }],
    }));

    const workbook = readWorkbook(exported.buffer);
    const summary = Object.fromEntries(sheetRows(workbook, 'Order Summary').slice(1));
    const item = sheetRows(workbook, 'Items')[1];

    assert.equal(summary['Branch Code'], "' =BRANCH()");
    assert.equal(summary.Branch, "' +SUM(1,2)");
    assert.equal(summary.Instructions, "' -DDE payload");
    assert.equal(summary['Vendor Reply'], "' @REMOTE payload");
    assert.equal(item[1], "' =HYPERLINK(\"https://bad.example\")");
    assert.equal(item[2], "' +SUM(1,2)");
    assert.equal(item[3], "' @UNSAFE CATEGORY");

    for (const sheet of workbook.SheetNames.map((name) => workbook.Sheets[name])) {
        for (const cell of Object.values(sheet)) {
            if (!cell || typeof cell !== 'object' || !('v' in cell)) continue;
            assert.equal(cell.f, undefined, 'exported cells must never become formulas');
        }
    }
});

const databaseOrder = {
    id: 88,
    order_no: 'VO-202607-0088',
    order_type: 'replacement',
    status: 'sent_to_vendor',
    vendor_id: 12,
    vendor_name: 'Vendor Twelve',
    contact_person: 'Test Contact',
    vendor_email: 'vendor12@example.com',
    vendor_mobile: '9000000012',
    branch_id: 4,
    branch_code: 'BR04',
    branch_name: 'Branch Four',
    created_at: '2026-07-20T08:00:00.000Z',
    sent_at: '2026-07-20T08:01:00.000Z',
    confirmed_at: null,
    rejected_at: null,
    cancelled_at: null,
    completed_at: null,
    vendor_instructions: 'Make one replacement.',
    vendor_remarks: null,
};

const databaseItem = {
    id: 501,
    product_id: null,
    source_line_key: 'PRIVATE-DB-SOURCE-LINE',
    quantity: 1,
    snapshot_name: 'CUSTOM BANGLE',
    snapshot_vendor_tag_id: 'VPC-991',
    snapshot_master_category: 'pjws',
    snapshot_net_weight: 20.5,
    snapshot_gross_weight: 22.75,
    snapshot_diamond_carat: null,
    snapshot_primary_photo: null,
    added_at: '2026-07-20T08:00:00.000Z',
    primary_photo_url: null,
};

const installOwnedOrderStub = (calls, ownerVendorId = 12) => {
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM vendors\.orders o/i.test(sql)) {
            return Number(params[1]) === ownerVendorId
                ? { rows: [databaseOrder], rowCount: 1 }
                : { rows: [], rowCount: 0 };
        }
        if (/FROM vendors\.order_items/i.test(sql)) {
            return { rows: [databaseItem], rowCount: 1 };
        }
        if (/FROM vendors\.product_photos/i.test(sql)) {
            throw new Error('NULL product_id must not trigger a product photo query');
        }
        throw new Error(`Unexpected SQL: ${sql}`);
    };
};

test('exportOrderXlsx enforces vendor ownership and skips photo lookup for replacement lines', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        installOwnedOrderStub(calls);

        const owned = await exportOrderXlsx(88, { vendorId: 12 });
        assert.ok(owned);
        assert.equal(owned.filename, 'vendor-order-VO-202607-0088.xlsx');
        assert.equal(owned.contentType, XLSX_MIME);
        assert.ok(Buffer.isBuffer(owned.buffer));
        assert.equal(
            sheetRows(readWorkbook(owned.buffer), 'Items')[1][2],
            'VPC-991',
        );

        const notOwned = await exportOrderXlsx(88, { vendorId: 77 });
        assert.equal(notOwned, null);

        assert.equal(calls.length, 3);
        assert.match(calls[0].sql, /o\.vendor_id = \$2/);
        assert.deepEqual(calls[0].params, [88, 12]);
        assert.match(calls[1].sql, /FROM vendors\.order_items/);
        assert.deepEqual(calls[1].params, [88]);
        assert.match(calls[2].sql, /o\.vendor_id = \$2/);
        assert.deepEqual(calls[2].params, [88, 77]);
        assert.equal(
            calls.some(({ sql }) => /FROM vendors\.product_photos/i.test(sql)),
            false,
        );
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor export controller validates IDs, sends XLSX headers, and hides unowned orders', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        installOwnedOrderStub(calls);

        for (const id of ['not-an-id', '0', '-1', '1.5']) {
            const { res, state } = responseHarness();
            await exportMineXlsx({
                params: { id },
                user: { account_type: 'vendor', role: 'vendor', sub: 12 },
            }, res);
            assert.equal(state.status, 400);
            assert.deepEqual(state.body, { message: 'Invalid order id.' });
            assert.equal(state.ended, null);
        }
        assert.equal(calls.length, 0, 'invalid IDs must be rejected before querying');

        const success = responseHarness();
        await exportMineXlsx({
            params: { id: '88' },
            user: { account_type: 'vendor', role: 'vendor', sub: 12 },
        }, success.res);

        assert.equal(success.state.status, 200);
        assert.equal(success.state.headers['content-type'], XLSX_MIME);
        assert.equal(
            success.state.headers['content-disposition'],
            'attachment; filename="vendor-order-VO-202607-0088.xlsx"',
        );
        assert.equal(
            Number(success.state.headers['content-length']),
            success.state.ended.length,
        );
        assert.ok(Buffer.isBuffer(success.state.ended));
        assert.deepEqual(
            readWorkbook(success.state.ended).SheetNames,
            ['Order Summary', 'Category Summary', 'Items'],
        );

        const missing = responseHarness();
        await exportMineXlsx({
            params: { id: '88' },
            user: { account_type: 'vendor', role: 'vendor', sub: 77 },
        }, missing.res);
        assert.equal(missing.state.status, 404);
        assert.deepEqual(missing.state.body, { message: 'Order not found.' });
        assert.equal(missing.state.ended, null);
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor XLSX route is GET-only, vendor-only, and wired to exportMineXlsx', () => {
    const routeLayers = vendorOrdersRouter.stack.filter((layer) => layer.route);
    const routePaths = routeLayers.map((layer) => layer.route.path);
    const exportLayer = routeLayers.find(
        (layer) => layer.route.path === '/:id/export.xlsx',
    );

    assert.ok(exportLayer);
    assert.equal(exportLayer.route.methods.get, true);
    assert.deepEqual(Object.keys(exportLayer.route.methods), ['get']);
    assert.ok(routePaths.indexOf('/:id/export.xlsx') < routePaths.indexOf('/:id'));
    assert.equal(exportLayer.route.stack.at(-1).handle, exportMineXlsx);

    const vendorGuard = exportLayer.route.stack[0].handle;
    const callGuard = (user) => {
        const { res, state } = responseHarness();
        let nextCalled = false;
        vendorGuard({ user }, res, () => {
            nextCalled = true;
        });
        return { ...state, nextCalled };
    };

    assert.equal(callGuard({ role: 'vendor' }).nextCalled, true);
    assert.equal(callGuard({ role: 'admin' }).status, 403);
    assert.equal(callGuard({ role: 'inventory' }).status, 403);
    assert.equal(callGuard(undefined).status, 401);
});
