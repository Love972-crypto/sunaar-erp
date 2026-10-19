import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import { exportMineList, exportMineXlsx } from '../src/controllers/vendorOrder.controller.js';
import { vendorOrdersRouter } from '../src/routes/vendorOrder.routes.js';
import {
    buildReportWorkbook,
    buildVendorOrderXlsx,
    exportOrderXlsx,
    exportOrdersXlsx,
    exportReceiptRegisterXlsx,
    exportVendorOrdersXlsx,
    getOrder,
    listOrders,
    normalizeOrderListFilters,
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
    'Cancelled Pieces',
    'Pieces To Supply',
];

/* U192: what is still owed after per-line cancellation sits right after the
   ordered quantity, and the totals count the pieces to supply. */
const ITEM_HEADERS = [
    'Line',
    'Product',
    'Vendor Product Code',
    'Category',
    'Quantity (PCS)',
    'Cancelled PCS',
    'To Supply PCS',
    'Net Weight / Piece (g)',
    'Total Net Weight (g)',
    'Gross Weight / Piece (g)',
    'Total Gross Weight (g)',
    'Diamond / Piece (ct)',
    'Total Diamond (ct)',
];

/* Owner decision 18-Oct-2026: a What Is Sold (replacement) order's workbook
   carries no gross or net weight for any viewer; diamond carat stays. */
const WEIGHT_HEADERS = ['Net Weight / Piece (g)', 'Total Net Weight (g)', 'Gross Weight / Piece (g)', 'Total Gross Weight (g)'];
const REPLACEMENT_ITEM_HEADERS = ITEM_HEADERS.filter((header) => !WEIGHT_HEADERS.includes(header));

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
                primary_photo_url: '/api/vendors/products/photos/900000301?exp=1893456000&sig=PRIVATE-SIGNED-PHOTO-LINK-SIGNATURE-0000001',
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
                primary_photo_url: '/api/vendors/products/photos/900000302?exp=1893456000&sig=PRIVATE-SIGNED-PHOTO-LINK-SIGNATURE-0000002',
            },
        ],
    });

    const exported = buildVendorOrderXlsx(order);

    assert.equal(exported.filename, 'vendor-order-VO-202607-0002.xlsx');
    assert.equal(exported.contentType, XLSX_MIME);
    assert.ok(Buffer.isBuffer(exported.buffer));
    assert.ok(exported.buffer.length > 0);

    const workbook = readWorkbook(exported.buffer);
    // SEC-19 (W7-04): the shared 'Report info' sheet opens every server export.
    assert.deepEqual(workbook.SheetNames, ['Report info', 'Order Summary', 'Category Summary', 'Items']);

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
    assert.equal(summary['Cancelled Pieces'], 0);
    assert.equal(summary['Pieces To Supply'], 3);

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
    for (const address of ['B19', 'B20', 'B21', 'B22']) assert.equal(summarySheet[address].t, 'n', `${address} is a number`);

    /* Category rollup sheet — totals are per-piece values × pieces to supply,
       gold and PJWS lead with weight, diamond with carat, and the sheet closes
       on an order total. Same numbers the detail screen and the PDF print. */
    const categoryRows = sheetRows(workbook, 'Category Summary');
    assert.deepEqual(categoryRows[0], [
        'Category', 'Product', 'Item Lines', 'Cancelled Pieces', 'Pieces To Supply',
        'Net Weight (g)', 'Gross Weight (g)', 'Diamond (ct)',
    ]);
    assert.deepEqual(categoryRows.slice(1), [
        /* Gold Plain sorts first (catalog order), 1 pc at 2.86 g. */
        ['Gold Plain', 'All products', 1, 0, 1, 2.86, 2.9, 0.13],
        ['Gold Plain', 'BRACELET LADIES', 1, 0, 1, 2.86, 2.9, 0.13],
        /* Diamond line is qty 2, so 4.34 g and 0.44 ct each are doubled. */
        ['Diamond Jewellery', 'All products', 1, 0, 2, 8.68, 8.86, 0.88],
        ['Diamond Jewellery', 'BRACELET LADIES', 1, 0, 2, 8.68, 8.86, 0.88],
        ['Total', '', 2, 0, 3, 11.54, 11.76, 1.01],
    ]);

    const itemsRows = sheetRows(workbook, 'Items');
    assert.deepEqual(itemsRows[0], ITEM_HEADERS);
    assert.deepEqual(itemsRows[1], [
        1,
        'BRACELET LADIES',
        'LMD0998',
        'Diamond Jewellery',
        2,
        0,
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
        0,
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
        'A2', 'E2', 'F2', 'G2', 'H2', 'I2', 'J2', 'K2', 'L2', 'M2',
        'A3', 'E3', 'F3', 'G3', 'H3', 'I3', 'J3', 'K3', 'L3', 'M3',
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
        // U244: photo URLs are signed links now; neither the route nor a signature is ever exported.
        '/products/photos/',
        '/api/photos/',
        'PRIVATE-SIGNED-PHOTO-LINK-SIGNATURE',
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

test('buildVendorOrderXlsx exports self-contained replacement snapshot fields, never a gross or net weight', () => {
    /* The order as staff read it: the lines still carry their weights. */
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
    assert.deepEqual(itemsRows[0], REPLACEMENT_ITEM_HEADERS, 'no weight column, not even an empty one');
    assert.deepEqual(itemsRows[1], [
        1,
        'CUSTOM BANGLE',
        'VPC-991',
        'PJWS Jewellery',
        1,
        0,
        1,
        '',
        '',
    ]);
    assert.equal(workbook.Sheets.Items['!autofilter']?.ref, 'A1:I2', 'the filter spans the nine columns shown');

    const categoryRows = sheetRows(workbook, 'Category Summary');
    assert.deepEqual(categoryRows[0], ['Category', 'Product', 'Item Lines', 'Cancelled Pieces', 'Pieces To Supply', 'Diamond (ct)']);
    assert.deepEqual(categoryRows.slice(1), [
        ['PJWS Jewellery', 'All products', 1, 0, 1, 0],
        ['PJWS Jewellery', 'CUSTOM BANGLE', 1, 0, 1, 0],
        ['Total', '', 1, 0, 1, 0],
    ]);

    const info = sheetRows(workbook, 'Report info').flat().map(String).join(' | ');
    assert.match(info, /diamond totals count the pieces to supply/);

    const exportedValues = workbookValues(workbook);
    assert.doesNotMatch(
        exportedValues,
        /900000401|PRIVATE-REPLACEMENT-(?:BATCH|SOURCE-LINE|PHOTO)|\/api\/uploads\//,
    );
    assert.doesNotMatch(exportedValues, /weight/i, 'no weight header or wording anywhere in the workbook');
    assert.doesNotMatch(exportedValues, /(?:^|\D)(?:20\.5|22\.75)(?:\D|$)/, 'neither weight value is exported');
});

test('a replacement diamond line keeps its carat in the workbook; a catalog order keeps every weight column', () => {
    const line = {
        quantity: 2, cancelled_qty: 0, snapshot_name: 'SOLD SOLITAIRE', snapshot_vendor_tag_id: 'VPC-77',
        snapshot_master_category: 'diamond-jewellery', snapshot_net_weight: 3.1, snapshot_gross_weight: 3.4, snapshot_diamond_carat: 0.5,
    };
    /* Column widths are read back only with cellStyles. */
    const widths = (buffer, sheetName) => XLSX.read(buffer, { type: 'buffer', cellStyles: true })
        .Sheets[sheetName]['!cols'].map((column) => column.wch);
    const replacementBuffer = buildVendorOrderXlsx(baseOrder({ order_type: 'replacement', items: [line] })).buffer;
    const replacement = readWorkbook(replacementBuffer);
    assert.deepEqual(sheetRows(replacement, 'Items')[1], [1, 'SOLD SOLITAIRE', 'VPC-77', 'Diamond Jewellery', 2, 0, 2, 0.5, 1]);
    assert.deepEqual(sheetRows(replacement, 'Category Summary').at(-1), ['Total', '', 1, 0, 2, 1]);
    assert.deepEqual(widths(replacementBuffer, 'Items'), [8, 28, 24, 22, 16, 15, 15, 22, 21], 'each width stays with its column');
    assert.deepEqual(widths(replacementBuffer, 'Category Summary'), [22, 28, 12, 16, 16, 14]);

    const catalogBuffer = buildVendorOrderXlsx(baseOrder({ items: [line] })).buffer;
    const catalog = readWorkbook(catalogBuffer);
    assert.deepEqual(widths(catalogBuffer, 'Items'), [8, 28, 24, 22, 16, 15, 15, 24, 24, 26, 25, 22, 21], 'catalog widths as before');
    assert.deepEqual(widths(catalogBuffer, 'Category Summary'), [22, 28, 12, 16, 16, 16, 18, 14]);
    assert.equal(catalog.Sheets.Items['!autofilter']?.ref, 'A1:M2', 'the catalog filter spans all thirteen columns');
    assert.deepEqual(sheetRows(catalog, 'Items')[0], ITEM_HEADERS);
    assert.deepEqual(sheetRows(catalog, 'Items')[1], [1, 'SOLD SOLITAIRE', 'VPC-77', 'Diamond Jewellery', 2, 0, 2, 3.1, 6.2, 3.4, 6.8, 0.5, 1]);
    assert.deepEqual(sheetRows(catalog, 'Category Summary').at(-1), ['Total', '', 1, 0, 2, 6.2, 6.8, 1]);
    assert.match(sheetRows(catalog, 'Report info').flat().map(String).join(' | '), /weight totals count the pieces to supply/);
});

test('U192: cancelled pieces leave the vendor workbook\'s totals; ordered, cancelled and to-supply pieces are all shown', () => {
    const exported = buildVendorOrderXlsx(baseOrder({
        items: [
            /* The staff line picture: 10 ordered, 4 cancelled after confirmation. */
            { quantity: 10, cancelled_qty: 4, line_cancelled_pcs: 4, snapshot_name: 'RING', snapshot_vendor_tag_id: 'R-1',
                snapshot_master_category: 'gold-plain', snapshot_net_weight: 2, snapshot_gross_weight: 2.5, snapshot_diamond_carat: null },
            /* The vendor projection carries only cancelled_qty: a fully cancelled line. */
            { quantity: 3, cancelled_qty: 3, snapshot_name: 'BANGLE', snapshot_vendor_tag_id: 'B-1',
                snapshot_master_category: 'gold-plain', snapshot_net_weight: 10, snapshot_gross_weight: 11, snapshot_diamond_carat: null },
            { quantity: 4, cancelled_qty: 1, snapshot_name: 'SOLITAIRE', snapshot_vendor_tag_id: 'S-1',
                snapshot_master_category: 'diamond-jewellery', snapshot_net_weight: 3, snapshot_gross_weight: 3.25, snapshot_diamond_carat: 0.5 },
        ],
    }));
    const workbook = readWorkbook(exported.buffer);
    const summary = Object.fromEntries(sheetRows(workbook, 'Order Summary').slice(1));
    assert.deepEqual([summary['Total Pieces'], summary['Cancelled Pieces'], summary['Pieces To Supply']], [17, 8, 9]);

    const items = sheetRows(workbook, 'Items');
    assert.deepEqual(items[0].slice(4, 7), ['Quantity (PCS)', 'Cancelled PCS', 'To Supply PCS']);
    assert.deepEqual(items[1], [1, 'RING', 'R-1', 'Gold Plain', 10, 4, 6, 2, 12, 2.5, 15, '', '']);
    assert.deepEqual(items[2], [2, 'BANGLE', 'B-1', 'Gold Plain', 3, 3, 0, 10, 0, 11, 0, '', ''], 'a fully cancelled line totals 0');
    assert.deepEqual(items[3], [3, 'SOLITAIRE', 'S-1', 'Diamond Jewellery', 4, 1, 3, 3, 9, 3.25, 9.75, 0.5, 1.5]);

    const categories = sheetRows(workbook, 'Category Summary');
    assert.deepEqual(categories.at(-1), ['Total', '', 3, 8, 9, 21, 24.75, 1.5], 'the rollup counts pieces to supply');
    const gold = categories.find((row) => row[0] === 'Gold Plain' && row[1] === 'All products');
    assert.deepEqual(gold, ['Gold Plain', 'All products', 2, 7, 6, 12, 15, 0]);

    const info = sheetRows(workbook, 'Report info').flat().map(String).join(' | ');
    assert.match(info, /Pieces to supply/);
    assert.match(info, /weight totals count the pieces to supply/);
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
        /* A replacement line's What Is Sold piece photos (4-Oct-2026): none here. */
        if (/FROM sales\.what_is_sold_photos/i.test(sql)) return { rows: [], rowCount: 0 };
        /* Without a piece photo, the vendor's catalog photo of the same design (18-Oct-2026): none here. */
        if (/FROM vendors\.products design/i.test(sql)) return { rows: [], rowCount: 0 };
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
        /* The vendor's own workbook of a What Is Sold order: no weight column. */
        assert.deepEqual(sheetRows(readWorkbook(owned.buffer), 'Items')[0], REPLACEMENT_ITEM_HEADERS);

        const notOwned = await exportOrderXlsx(88, { vendorId: 77 });
        assert.equal(notOwned, null);

        assert.equal(calls.length, 5);
        assert.match(calls[0].sql, /o\.vendor_id = \$2/);
        assert.deepEqual(calls[0].params, [88, 12]);
        assert.match(calls[1].sql, /FROM vendors\.order_items/);
        assert.deepEqual(calls[1].params, [88]);
        /* The replacement line's piece photos, one lookup for the order. */
        assert.match(calls[2].sql, /FROM sales\.what_is_sold_photos/);
        assert.deepEqual(calls[2].params, [88]);
        /* No piece photo: one lookup of its design's catalog photo. */
        assert.match(calls[3].sql, /FROM vendors\.products design/);
        assert.deepEqual(calls[3].params, [[501]]);
        assert.match(calls[4].sql, /o\.vendor_id = \$2/);
        assert.deepEqual(calls[4].params, [88, 77]);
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
            ['Report info', 'Order Summary', 'Category Summary', 'Items'],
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

/* ─── W5-02 server exports (RCPT-23) ─────────────────────────────────── */

const EXPORT_NOW = new Date('2026-07-20T06:00:00.000Z');
const showroomManager = { role: 'branch_manager', account_type: 'employee', sub: 41, branch_ids: [4] };
const inventoryUser = { role: 'inventory', account_type: 'employee', sub: 42, branch_ids: [] };

const withQuery = async (query, work) => {
    const original = pool.query;
    pool.query = query;
    try { return await work(); } finally { pool.query = original; }
};

test('buildReportWorkbook: the Report info sheet first, then the data sheet; numbers stay numeric, text is formula-safe, blanks stay blank', () => {
    const built = buildReportWorkbook({
        sheetName: 'Orders',
        headers: ['Order No', 'Outstanding PCS', 'Vendor'],
        rows: [['1001', 5, '=HYPERLINK("x")'], ['VO-2', null, undefined]],
        info: [['Report', 'Vendor orders'], ['Rows', 2], ['Search', '+SUM(1,2)']],
        filenameStem: 'vendor-orders',
        generatedAt: EXPORT_NOW,
    });
    assert.equal(built.filename, 'vendor-orders-2026-07-20.xlsx');
    assert.equal(built.contentType, XLSX_MIME);
    const workbook = readWorkbook(built.buffer);
    assert.deepEqual(workbook.SheetNames, ['Report info', 'Orders']);
    const sheet = workbook.Sheets.Orders;
    assert.equal(sheet.A2.t, 's', 'a numeric-looking order number stays text');
    assert.equal(sheet.A2.v, '1001');
    assert.equal(sheet.B2.t, 'n');
    assert.equal(sheet.C2.v, `'=HYPERLINK("x")`);
    assert.deepEqual(sheetRows(workbook, 'Orders')[2], ['VO-2', '', ''], 'missing values stay blank, never zero');
    // Report info cells are all text; unset metadata reads 'Not available', never blank or 0.
    assert.deepEqual(sheetRows(workbook, 'Report info'), [
        ['Field', 'Value'], ['Report', 'Vendor orders'],
        ['Generated (IST)', '20-Jul-2026 11:30:00 IST'], ['Generated (ISO 8601)', '2026-07-20T11:30:00+05:30'],
        ['Timezone', 'Asia/Kolkata (IST)'], ['Access scope', 'Not available'], ['Date basis', 'Not available'],
        ['Data as of', 'Not available'], ['Coverage', 'Not available'], ['Rows', '2'], ['Search', "'+SUM(1,2)"],
    ]);
    for (const name of workbook.SheetNames) {
        for (const cell of Object.values(workbook.Sheets[name])) {
            if (cell && typeof cell === 'object' && 'v' in cell) assert.equal(cell.f, undefined);
        }
    }
});

test('list export: the same WHERE and parameters as the list, unpaged, pieces blank when unknown, IST stamps and a Report info sheet', async () => {
    const calls = [];
    const exportRows = [
        { order_no: '1001', order_type: 'catalog', vendor_name: 'Vendor Twelve', branch_code: 'TEST', branch_name: 'Fixture Showroom', status: 'completed',
            created_at: '2026-07-01T04:30:00.000Z', submitted_at: null, sent_at: '2026-07-01T05:00:00.000Z', confirmed_at: null, dispatched_at: null, dispatch_reference: null,
            completed_at: '2026-07-10T06:00:00.000Z', cancelled_at: null, rejected_at: null, lines: 2, pieces: 5,
            committed_pcs: 5, cancelled_pcs: 0, reflected_pcs: 0, outstanding_pcs: 5, receipt_state: 'awaiting_receipt' },
        { order_no: 'VO-LEGACY', order_type: 'replacement', vendor_name: 'Vendor Twelve', branch_code: 'TEST', branch_name: 'Fixture Showroom', status: 'completed',
            created_at: '2026-06-01T04:30:00.000Z', submitted_at: null, sent_at: null, confirmed_at: null, dispatched_at: null, dispatch_reference: null,
            completed_at: null, cancelled_at: null, rejected_at: null, lines: 1, pieces: 1,
            committed_pcs: null, cancelled_pcs: null, reflected_pcs: null, outstanding_pcs: null, receipt_state: 'not_applicable' },
    ];
    const filters = normalizeOrderListFilters({ q: '=cmd', status: 'completed', branch_id: '4', receipt_state: 'awaiting_receipt,not_applicable' });
    const exported = await withQuery(async (sql, params = []) => {
        calls.push({ sql, params });
        if (/^\s*SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 2 }], rowCount: 1 };
        if (/ORDER BY o\.created_at DESC, o\.id DESC\s+LIMIT \$\d+ OFFSET/.test(sql)) return { rows: [], rowCount: 0 };
        return { rows: exportRows, rowCount: exportRows.length };
    }, async () => {
        const listed = await listOrders({ filters, actor: showroomManager, limit: 15, offset: 0, now: EXPORT_NOW });
        assert.equal(listed.total, 2);
        return exportOrdersXlsx(filters, showroomManager, { now: EXPORT_NOW });
    });
    const [count, , exportCall] = calls;
    const whereOf = (sql) => sql.slice(sql.indexOf('WHERE (o.order_no ILIKE')).replace(/\s+ORDER BY[\s\S]*$/, '').trim();
    assert.ok(whereOf(count.sql).length > 20);
    assert.equal(whereOf(exportCall.sql), whereOf(count.sql), 'the export selects exactly the listed orders');
    assert.deepEqual(exportCall.params.slice(0, -1), count.params, 'same bound filters, plus the row ceiling');
    assert.equal(exportCall.params.at(-1), 50001);
    assert.doesNotMatch(exportCall.sql, /OFFSET|LATERAL|product_photos/i, 'unpaged, grouped, no photo lookups');
    assert.match(exportCall.sql, /o\.branch_id = ANY\(\$\d+::int\[\]\)/, 'the showroom scope of the screen');

    const workbook = readWorkbook(exported.buffer);
    assert.deepEqual(workbook.SheetNames, ['Report info', 'Orders']);
    const rows = sheetRows(workbook, 'Orders');
    assert.equal(rows.length - 1, 2, 'export rows equal the list total');
    const header = rows[0];
    const cell = (row, name) => row[header.indexOf(name)];
    assert.equal(workbook.Sheets.Orders.A2.t, 's');
    assert.equal(cell(rows[1], 'Outstanding PCS'), 5);
    assert.equal(cell(rows[1], 'Receipt State'), 'Awaiting receipt');
    assert.equal(cell(rows[1], 'Completed (IST)'), '10-Jul-2026 11:30:00 IST');
    assert.equal(cell(rows[2], 'Outstanding PCS'), '', 'a legacy order without commitments is blank, not zero');
    assert.equal(cell(rows[2], 'Order Type'), 'Replacement');
    const info = Object.fromEntries(sheetRows(workbook, 'Report info').slice(1));
    assert.equal(info['Generated (IST)'], '20-Jul-2026 11:30:00 IST');
    assert.equal(info['Access scope'], 'Your assigned showrooms only');
    assert.equal(info['Filter: Search'], "'=cmd");
    assert.equal(info['Filter: Receipt state'], 'Awaiting receipt, Not applicable');
    assert.match(info.Coverage, /blank, not zero/);

    await withQuery(async () => ({ rows: exportRows, rowCount: 2 }), async () => {
        await assert.rejects(exportOrdersXlsx(filters, showroomManager, { now: EXPORT_NOW, limit: 1 }), { status: 422, code: 'EXPORT_TOO_LARGE' });
    });
});

test('list export retries without dispatch columns on 42703 and never answers RECEIPTS_NOT_CONFIGURED', async () => {
    const calls = [];
    const built = await withQuery(async (sql, params = []) => {
        calls.push({ sql, params });
        if (/\bo\.dispatched_at\b/.test(sql)) {
            throw Object.assign(new Error('column "dispatched_at" does not exist'), { code: '42703' });
        }
        return { rows: [], rowCount: 0 };
    }, async () => exportOrdersXlsx(normalizeOrderListFilters({}), showroomManager, { now: EXPORT_NOW }));
    assert.ok(calls.some(({ sql }) => /\bo\.dispatched_at\b/.test(sql)));
    assert.ok(calls.some(({ sql }) => /NULL::timestamptz AS dispatched_at/.test(sql)));
    assert.equal(built.contentType, XLSX_MIME);
});

test('vendor list export (U253): only the signed-in vendor\'s sent orders, only the list filters, never receipt or approval columns', async () => {
    const calls = [];
    const vendorRows = [
        { order_no: '0001', order_type: 'replacement', branch_code: 'TEST', branch_name: 'Fixture Showroom', status: 'dispatched',
            created_at: '2026-07-01T04:30:00.000Z', sent_at: '2026-07-01T05:00:00.000Z', confirmed_at: '2026-07-02T05:00:00.000Z',
            dispatched_at: '2026-07-05T05:00:00.000Z', dispatch_reference: '=DISPATCH', completed_at: null, cancelled_at: null, rejected_at: null,
            lines: 2, pieces: 5 },
    ];
    const query = {
        q: 'VO', status: 'dispatched', date_from: '2026-07-01', date_to: '2026-07-31',
        /* Staff-only filters and another vendor's id: all ignored. */
        vendor_id: '99', branch_id: '4', receipt_state: 'awaiting_receipt', outstanding: 'true', age_basis: 'sent_at', age_min: '8',
    };
    const exported = await withQuery(async (sql, params = []) => {
        calls.push({ sql, params });
        return { rows: vendorRows, rowCount: vendorRows.length };
    }, () => exportVendorOrdersXlsx(query, { vendorId: 12, now: EXPORT_NOW }));

    assert.equal(calls.length, 1, 'one unpaged statement');
    const [{ sql, params }] = calls;
    assert.match(sql, /o\.vendor_id = \$1/, 'the vendor filter comes first and is the signed-in vendor');
    assert.equal(params[0], 12);
    assert.ok(!params.includes(99) && !params.includes(4), 'another vendor or a showroom id never reaches the statement');
    assert.match(sql, /o\.sent_at IS NOT NULL/, 'never an order the vendor was not sent');
    assert.doesNotMatch(sql, /order_commitments|stock_receipts|outstanding_pcs|receipt_state|submitted_at|approv|created_by|OFFSET|LATERAL/i,
        'no receipt picture, approval trail or paging');
    assert.equal(params.at(-1), 50001);

    const workbook = readWorkbook(exported.buffer);
    assert.deepEqual(workbook.SheetNames, ['Report info', 'Orders']);
    const [header, first] = sheetRows(workbook, 'Orders');
    assert.deepEqual(header, [
        'Order No', 'Order Type', 'Branch Code', 'Branch', 'Status',
        'Created (IST)', 'Sent (IST)', 'Confirmed (IST)', 'Dispatched (IST)', 'Dispatch Reference',
        'Completed (IST)', 'Cancelled (IST)', 'Rejected (IST)', 'Lines', 'Pieces Ordered',
    ]);
    for (const staffOnly of ['Committed PCS', 'Cancelled PCS', 'Reflected PCS', 'Outstanding PCS', 'Receipt State', 'Submitted (IST)', 'Vendor']) {
        assert.equal(header.includes(staffOnly), false, `${staffOnly} is staff-only`);
    }
    const cell = (name) => first[header.indexOf(name)];
    assert.equal(workbook.Sheets.Orders.A2.t, 's', 'the order number stays text, leading zeros kept');
    assert.equal(cell('Order No'), '0001');
    assert.equal(cell('Order Type'), 'Replacement');
    assert.equal(cell('Dispatch Reference'), "'=DISPATCH", 'formula-safe text');
    assert.equal(cell('Completed (IST)'), '', 'a missing date is blank');
    assert.equal(cell('Pieces Ordered'), 5);
    const info = Object.fromEntries(sheetRows(workbook, 'Report info').slice(1));
    assert.equal(info['Access scope'], 'Your own orders, as sent to you');
    assert.equal(info['Filter: Status'], 'Dispatched');
    assert.equal(info['Filter: Created from'], '2026-07-01');
    assert.equal(Object.keys(info).some((key) => /^Filter: (Vendor ID|Showroom ID|Receipt state|Age|Pieces outstanding)$/.test(key)), false,
        'the staff filters are neither applied nor described');
    assert.equal(exported.filename, 'my-orders-2026-07-20.xlsx');

    await assert.rejects(exportVendorOrdersXlsx({}, { vendorId: null }), { status: 403 });
    await withQuery(async () => ({ rows: vendorRows, rowCount: 1 }), async () => {
        await assert.rejects(exportVendorOrdersXlsx({}, { vendorId: 12, now: EXPORT_NOW, limit: 0 }), { status: 422, code: 'EXPORT_TOO_LARGE' });
    });
    await withQuery(async () => ({ rows: [], rowCount: 0 }), async () => {
        await assert.rejects(exportVendorOrdersXlsx({ date_from: '2026-07-31', date_to: '2026-07-01' }, { vendorId: 12 }), { status: 422, code: 'INVALID_DATE_RANGE' });
    });
});

test('vendor list export controller (U253): vendors only, the vendor id from the session, XLSX headers', async () => {
    const calls = [];
    await withQuery(async (sql, params = []) => {
        calls.push({ sql, params });
        return { rows: [], rowCount: 0 };
    }, async () => {
        const refused = responseHarness();
        await exportMineList({ query: {}, user: { account_type: 'employee', role: 'admin', sub: 1 } }, refused.res);
        assert.equal(refused.state.status, 403);
        assert.equal(calls.length, 0, 'refused before any read');

        const ok = responseHarness();
        await exportMineList({ query: { vendor_id: '99' }, user: { account_type: 'vendor', role: 'vendor', sub: 12 } }, ok.res);
        assert.equal(ok.state.status, 200);
        assert.equal(ok.state.headers['content-type'], XLSX_MIME);
        assert.match(ok.state.headers['content-disposition'], /^attachment; filename="my-orders-\d{4}-\d{2}-\d{2}\.xlsx"$/);
        assert.equal(calls[0].params[0], 12, 'the session vendor, never the query');
    });
    const layer = vendorOrdersRouter.stack.find((entry) => entry.route?.path === '/export.xlsx');
    assert.ok(layer, 'GET /api/vendor/orders/export.xlsx is registered');
    assert.equal(layer.route.stack.at(-1).handle, exportMineList);
    assert.equal(layer.route.stack[0].handle.exportDataset, 'vendorOrders');
});

const RECEIPT_REGISTER_HEADERS = [
    'Receipt Reference', 'Order No', 'Order Branch', 'Receiving Branch', 'Vendor', 'Received (IST)', 'Recorded By',
    'State', 'Exception Code', 'Exception', 'Verified By', 'Verified (IST)',
    'Received PCS', 'Reflected PCS', 'Items Outside Reviewed Scopes', 'Stock Source Reference', 'Latest Stock Snapshot Date',
    'Accepted PCS', 'Returned PCS', 'Returned PCS (Replacement Expected)', 'Written Off PCS', 'Kept Unassigned PCS',
    'Reversal Obligation', 'Reversal Cancelled PCS',
];
const DISPOSITION_HEADERS = RECEIPT_REGISTER_HEADERS.slice(17);

const registerRow = (overrides) => ({
    id: 31, source_reference: 'INWARD-9', state: 'verified', exception_code: 'RECEIPT_RECONCILIATION_PENDING',
    received_at: '2026-07-19T04:30:00.000Z', verified_at: '2026-07-19T06:30:00.000Z', updated_at: '2026-07-19T06:30:00.000Z',
    recorded_by_name: 'Fixture Manager', verified_by_name: 'Fixture Inventory',
    order_id: 88, order_no: 'VO-202607-0088', vendor_name: 'Vendor Twelve', order_branch_code: 'TEST', receiving_branch_code: 'TEST',
    received_pcs: 4, reflected_pcs: 2, unmapped_lines: 0, stock_source_references: 'SRC-1', latest_snapshot_date: '2026-07-19',
    ...overrides,
});

/* A receipt with no resolved line: the register's CASE WHEN resolved_lines > 0
   guard returns NULL for every figure, so the export prints blank, never 0. */
const pendingDispositions = () => ({
    reversal_obligation: null, reversal_cancelled_pcs: null,
    accepted_pcs: null, returned_pcs: null, replacement_expected_pcs: null, written_off_pcs: null, kept_unassigned_pcs: null,
});

/* CLEANUP-R3-G1-FU1: there is ONE read. listReceiptRegister brings the U196
   disposition and reversal columns back with the rest of the row, inside its
   REPEATABLE READ READ ONLY snapshot, through pool.connect; nothing reads
   pool.query afterwards, so this harness fails the test if anything does.
   `schemaError` makes the first (with-dispositions) statement raise it, which
   is how a database without the U196 columns behaves. */
const withReceiptRegister = async ({ register, schemaError = null }, work) => {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const statements = [];
    const strayReads = [];
    let connected = 0;
    pool.connect = async () => {
        connected += 1;
        return {
            query: async (sql, params = []) => {
                statements.push({ sql, params });
                if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
                if (schemaError && /dp\.resolved_lines/.test(sql)) throw schemaError;
                /* The fallback read selects none of the disposition columns, so
                   neither do its rows — the export then has nothing to print. */
                const rows = /dp\.resolved_lines/.test(sql) ? register : register.map((row) => {
                    const { reversal_obligation: _o, reversal_cancelled_pcs: _c, accepted_pcs: _a, returned_pcs: _r,
                        replacement_expected_pcs: _re, written_off_pcs: _w, kept_unassigned_pcs: _k, ...rest } = row;
                    return rest;
                });
                return { rows, rowCount: rows.length };
            },
            release() {},
        };
    };
    pool.query = async (sql, params = []) => {
        strayReads.push({ sql, params });
        throw new Error('the receipt register must not read outside its snapshot');
    };
    try {
        const result = await work({ statements, strayReads, connected: () => connected });
        assert.deepEqual(strayReads, [], 'no second read after the register snapshot closes');
        return result;
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
};

test('receipt register export: approvers only, grouped register columns with state and exception labels', async () => {
    const register = [registerRow({ ...pendingDispositions() })];
    await withReceiptRegister({ register }, async ({ statements, connected }) => {
        await assert.rejects(exportReceiptRegisterXlsx({}, showroomManager), { status: 403 });
        assert.equal(connected(), 0, 'refused before a connection is taken');
        assert.equal(statements.length, 0, 'refused before any read');
        await assert.rejects(exportReceiptRegisterXlsx({ state: 'lost' }, inventoryUser), { status: 422, code: 'RECEIPT_STATE_INVALID' });
        const exported = await exportReceiptRegisterXlsx({ state: 'verified,exception', vendor_id: '12', date_from: '2026-07-01' }, inventoryUser, { now: EXPORT_NOW });
        const registerRead = statements.find(({ sql }) => /FROM inventory\.stock_receipts r/.test(sql));
        assert.match(registerRead.sql, /WHERE r\.state = ANY\(\$1::text\[\]\) AND o\.vendor_id = \$2 AND \(r\.received_at AT TIME ZONE 'Asia\/Kolkata'\)::date >= \$3::date/);
        assert.deepEqual(registerRead.params, [['verified', 'exception'], 12, '2026-07-01', 50001]);
        assert.match(registerRead.sql, /GROUP BY l\.receipt_id\) lp ON lp\.receipt_id = r\.id/);
        assert.doesNotMatch(registerRead.sql, /LATERAL/i);
        assert.equal(statements[0].sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const workbook = readWorkbook(exported.buffer);
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Receipts']);
        const rows = sheetRows(workbook, 'Receipts');
        const header = rows[0];
        assert.deepEqual(header, RECEIPT_REGISTER_HEADERS);
        const value = (name) => rows[1][header.indexOf(name)];
        assert.equal(value('Receipt Reference'), 'INWARD-9');
        assert.equal(value('State'), 'Awaiting stock proof');
        assert.equal(value('Exception'), 'Waiting for the received tags to appear in authoritative stock.');
        assert.equal(value('Received (IST)'), '19-Jul-2026 10:00:00 IST');
        assert.deepEqual([value('Received PCS'), value('Reflected PCS')], [4, 2]);
        assert.equal(value('Latest Stock Snapshot Date'), '2026-07-19');
        assert.deepEqual(DISPOSITION_HEADERS.map(value), ['', '', '', '', '', '', ''],
            'a receipt nobody resolved line by line has blank disposition cells, never zeros');
        assert.equal(exported.filename, 'receipt-register-2026-07-20.xlsx');
    });
});

test('receipt register export (U196): one grouped read inside the register snapshot; resolved figures, reversal choice, blank when unknown', async () => {
    const register = [
        /* Resolved with nothing accepted: every figure is known, zeros included. */
        registerRow({ id: 41, source_reference: 'INWARD-41', state: 'resolved', exception_code: null, ...pendingDispositions(),
            accepted_pcs: 0, returned_pcs: 3, replacement_expected_pcs: 2, written_off_pcs: 1, kept_unassigned_pcs: 1 }),
        registerRow({ id: 42, source_reference: 'INWARD-42', state: 'reversed', exception_code: null, ...pendingDispositions(),
            accepted_pcs: 2, returned_pcs: 0, replacement_expected_pcs: 0, written_off_pcs: 0, kept_unassigned_pcs: 1,
            reversal_obligation: 'cancel', reversal_cancelled_pcs: 2 }),
        registerRow({ id: 43, source_reference: 'INWARD-43', state: 'reversed', exception_code: null, ...pendingDispositions(),
            reversal_obligation: 'restore', reversal_cancelled_pcs: 0 }),
        /* Reversed before the choice was recorded: unknown, so blank. */
        registerRow({ id: 44, source_reference: 'INWARD-44', state: 'reversed', exception_code: null, ...pendingDispositions() }),
        /* An exception nobody resolved line by line: blank, never zeros. */
        registerRow({ id: 45, source_reference: 'INWARD-45', state: 'exception', exception_code: 'RECEIPT_CONDITION_EXCEPTION', ...pendingDispositions() }),
    ];
    await withReceiptRegister({ register }, async ({ statements }) => {
        const exported = await exportReceiptRegisterXlsx({}, inventoryUser, { now: EXPORT_NOW });
        const reads = statements.filter(({ sql }) => /FROM inventory\.stock_receipts r/.test(sql));
        assert.equal(reads.length, 1, 'one read for the whole register, never a second pass');
        const [{ sql }] = reads;
        /* It is inside the snapshot, and the snapshot is read-only. */
        assert.equal(statements[0].sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        assert.ok(statements.indexOf(reads[0]) > 0 && statements.at(-1).sql === 'COMMIT');
        assert.match(sql, /FROM inventory\.stock_receipt_lines l\s+GROUP BY l\.receipt_id\) dp ON dp\.receipt_id = r\.id/);
        assert.doesNotMatch(sql, /LATERAL/i);
        for (const disposition of ['accepted_against_order', 'returned_to_vendor', 'written_off', 'retained_unassigned']) {
            assert.match(sql, new RegExp(`l\\.disposition = '${disposition}'`), disposition);
        }
        assert.match(sql, /l\.disposition = 'returned_to_vendor' AND l\.replacement_expected = TRUE/);
        assert.match(sql, /CASE WHEN dp\.resolved_lines > 0 THEN dp\.accepted_pcs END/, 'an unresolved receipt reads NULL, never 0');
        assert.match(sql, /r\.reversal_obligation, r\.reversal_cancelled_pcs/);

        const workbook = readWorkbook(exported.buffer);
        const rows = sheetRows(workbook, 'Receipts');
        const header = rows[0];
        assert.deepEqual(header, RECEIPT_REGISTER_HEADERS);
        const byReference = new Map(rows.slice(1).map((row) => [row[0], row]));
        const cells = (reference) => DISPOSITION_HEADERS.map((name) => byReference.get(reference)[header.indexOf(name)]);
        const state = (reference) => byReference.get(reference)[header.indexOf('State')];
        assert.equal(state('INWARD-41'), 'Exception resolved');
        assert.equal(state('INWARD-42'), 'Receipt reversed');
        assert.deepEqual(cells('INWARD-41'), [0, 3, 2, 1, 1, '', '']);
        assert.deepEqual(cells('INWARD-42'), [2, 0, 0, 0, 1, 'Cancelled from the order', 2]);
        assert.deepEqual(cells('INWARD-43'), ['', '', '', '', '', 'Owed again', 0]);
        assert.deepEqual(cells('INWARD-44'), ['', '', '', '', '', '', '']);
        assert.deepEqual(cells('INWARD-45'), ['', '', '', '', '', '', ''], 'no line resolved: blank, never zeros');
        const sheet = workbook.Sheets.Receipts;
        const acceptedColumn = XLSX.utils.encode_col(header.indexOf('Accepted PCS'));
        assert.equal(sheet[`${acceptedColumn}2`].t, 'n', 'a known zero stays a number');
        assert.equal(sheet[`${acceptedColumn}4`].v, '', 'unknown stays blank, never 0');
        const cancelledColumn = XLSX.utils.encode_col(header.indexOf('Reversal Cancelled PCS'));
        assert.equal(sheet[`${cancelledColumn}3`].t, 'n');

        const info = Object.fromEntries(sheetRows(workbook, 'Report info').slice(1));
        assert.match(info.Coverage, /resolved line by line; blank means its pieces follow the receipt state/);
        assert.match(info.Coverage, /same snapshot as the rest of the row/);
        assert.match(info.Coverage, /reversed before the choice was recorded/);
        /* One read, so there is no "changed while exporting" case left to report. */
        assert.equal(Object.hasOwn(info, 'Receipts changed while exporting (disposition columns left blank)'), false);
        assert.equal(info.Rows, '5');
    });
});

test('receipt register export (U196): disposition columns missing are blank, never zero; other failures surface', async () => {
    const register = [registerRow({ id: 51, source_reference: 'INWARD-51', state: 'resolved', exception_code: null, ...pendingDispositions(),
        accepted_pcs: 3, returned_pcs: 0, replacement_expected_pcs: 0, written_off_pcs: 0, kept_unassigned_pcs: 0 })];
    const missingColumn = Object.assign(new Error('column l.disposition does not exist'), { code: '42703' });
    await withReceiptRegister({ register, schemaError: missingColumn }, async ({ statements }) => {
        const workbook = readWorkbook((await exportReceiptRegisterXlsx({}, inventoryUser, { now: EXPORT_NOW })).buffer);
        const [header, row] = sheetRows(workbook, 'Receipts');
        assert.deepEqual(DISPOSITION_HEADERS.map((name) => row[header.indexOf(name)]), ['', '', '', '', '', '', '']);
        assert.equal(row[header.indexOf('Received PCS')], 4, 'the register itself is unaffected');
        /* The aborted statement poisons the snapshot, so the fallback opens its
           own transaction rather than reading on inside the failed one. */
        const kinds = statements.map(({ sql }) => (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) ? sql.split(' ')[0] : 'SELECT'));
        assert.deepEqual(kinds, ['BEGIN', 'SELECT', 'ROLLBACK', 'BEGIN', 'SELECT', 'COMMIT']);
        assert.doesNotMatch(statements[4].sql, /dp\.resolved_lines/, 'the retry asks for no disposition column');
        const info = Object.fromEntries(sheetRows(workbook, 'Report info').slice(1));
        assert.match(info.Coverage, /no receipt disposition columns yet/);
    });
    /* Any other failure is still a failure: it is not mistaken for an old schema. */
    const timeout = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    await withReceiptRegister({ register, schemaError: timeout }, async () => {
        await assert.rejects(exportReceiptRegisterXlsx({}, inventoryUser, { now: EXPORT_NOW }), { code: '57014' });
    });
    await withReceiptRegister({ register: [] }, async ({ statements }) => {
        const workbook = readWorkbook((await exportReceiptRegisterXlsx({}, inventoryUser, { now: EXPORT_NOW })).buffer);
        assert.deepEqual(sheetRows(workbook, 'Receipts'), [RECEIPT_REGISTER_HEADERS]);
        assert.equal(statements.filter(({ sql }) => /FROM inventory\.stock_receipts r/.test(sql)).length, 1,
            'an empty register still takes exactly one read');
    });
});

test('a hidden vendor contact leaves its workbook row out, never exports it blank', () => {
    /* getOrder deletes vendor_email and vendor_mobile for the showroom roles
       (W2-06), so a missing key means "hidden", not "blank". Exporting an empty
       cell would read as if the vendor had no email or mobile — the same defect
       U255 fixed in the PDF. */
    const visible = baseOrder();
    const hidden = baseOrder();
    delete hidden.vendor_email;
    delete hidden.vendor_mobile;

    const fields = (order) => sheetRows(readWorkbook(buildVendorOrderXlsx(order).buffer), 'Order Summary').map(([field]) => field);
    assert.deepEqual(fields(visible), SUMMARY_FIELDS, 'a vendor-contact role sees both rows');
    assert.deepEqual(fields(hidden), SUMMARY_FIELDS.filter((field) => field !== 'Email' && field !== 'Mobile'),
        'a showroom role gets no Email and no Mobile row at all');

    /* A key that IS present but blank still exports its empty cell: that is a
       vendor with no recorded email, not a hidden one. */
    const blank = baseOrder({ vendor_email: '', vendor_mobile: null });
    const blankSummary = Object.fromEntries(sheetRows(readWorkbook(buildVendorOrderXlsx(blank).buffer), 'Order Summary').slice(1));
    assert.equal(blankSummary.Email, '');
    assert.equal(blankSummary.Mobile, '');
});

test('staff order detail omits vendor email and mobile outside the vendor-contact roles; the vendor keeps its own contacts', async () => {
    const detail = { ...databaseOrder, status: 'completed', branch_id: 4, submitted_at: null };
    const read = (scope) => withQuery(async (sql) => {
        if (/FROM vendors\.orders o/i.test(sql)) return { rows: [{ ...detail }], rowCount: 1 };
        if (/FROM vendors\.order_items/i.test(sql)) return { rows: [databaseItem], rowCount: 1 };
        if (/FROM sales\.what_is_sold_photos/i.test(sql)) return { rows: [], rowCount: 0 };
        if (/FROM vendors\.products design/i.test(sql)) return { rows: [], rowCount: 0 };
        throw new Error(`Unexpected SQL: ${sql}`);
    }, () => getOrder(88, scope));
    for (const role of ['branch_manager', 'manager', 'floor_manager']) {
        const order = await read({ actor: { ...showroomManager, role } });
        assert.equal(Object.hasOwn(order, 'vendor_email'), false, role);
        assert.equal(Object.hasOwn(order, 'vendor_mobile'), false, role);
        assert.equal(order.contact_person, 'Test Contact', 'the contact person stays visible');
        assert.equal(order.outstanding_pcs, null);
        assert.equal(order.receipt_state_label, null);
    }
    const inventory = await read({ actor: { ...inventoryUser, branch_ids: [4] } });
    assert.equal(inventory.vendor_email, 'vendor12@example.com');
    assert.equal(inventory.vendor_mobile, '9000000012');
    const mine = await read({ vendorId: 12 });
    assert.equal(mine.vendor_email, 'vendor12@example.com');
    assert.equal(Object.hasOwn(mine, 'outstanding_pcs'), false, 'the vendor projection carries no receipt picture');
    /* 18-Oct-2026: staff still read a What Is Sold line's weights; its vendor never does. */
    assert.equal(inventory.items[0].snapshot_net_weight, 20.5);
    assert.equal(inventory.summary.totals.grossWeight, 22.75);
    assert.equal(Object.hasOwn(mine.items[0], 'snapshot_net_weight'), false);
    assert.equal(Object.hasOwn(mine.summary.totals, 'grossWeight'), false);
});
