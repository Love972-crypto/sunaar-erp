import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
    createAndSendReplacementOrderTx,
    getOrder,
    notifyReplacementOrderSent,
} from '../src/services/vendorOrder.service.js';
import { pool } from '../src/config/db.js';
import { capacityFixture } from './helpers/orderCapacityFixture.js';

const actor = {
    account_type: 'admin',
    sub: 7,
    role: 'super_admin',
    full_name: 'Test Admin',
};

const request = {
    vendorId: 12,
    branchId: 4,
    sourceBatchId: '018f7dd6-60ae-7cf0-9157-a305dff14b00',
    vendorInstructions: 'Remake to the sold-piece specification.',
    actor,
    lines: [{
        sourceLineKey: '2026-07-19|BR04|INV-17|LINE-1',
        vendorProductCode: 'VPC-991',
        productName: 'BANGLE',
        category: 'pjws',
        grossWeight: 22.75,
        netWeight: 20.5,
        diamondCarat: null,
        quantity: 1,
    }],
};

const empty = { rows: [], rowCount: 0 };

test('replacement order is created sent, snapshots custom lines, and stays notification-safe until caller opts in', async () => {
    const sqlSeen = [];
    let itemParams = null;
    let historyParams = null;
    const client = {
        query: async (sql, params = []) => {
            sqlSeen.push(sql);
            const capacity=capacityFixture(sql,params,{vendorId:12,quantity:1,category:'pjws',replacementCode:'VPC-991'});
            if (capacity) return capacity;
            if (sql.includes("hashtext('vendors.replacement')")) return { rows: [{}], rowCount: 1 };
            if (sql.includes("o.order_type = 'replacement'")) return empty;
            if (sql.includes('FROM core.branches')) return { rows: [{ id: 4 }], rowCount: 1 };
            if (sql.includes('FROM vendors.accounts') && sql.includes('FOR SHARE')) {
                return { rows: [{ id: 12, vendor_name: 'Vendor Twelve', is_active: true }], rowCount: 1 };
            }
            if (sql.includes("hashtext('vendors.orders')")) return { rows: [{}], rowCount: 1 };
            if (sql.includes('MAX((SUBSTRING(order_no')) return { rows: [{ c: 41 }], rowCount: 1 };
            if (sql.includes('INSERT INTO vendors.orders')) {
                assert.match(sql, /'replacement'/);
                assert.match(sql, /'sent_to_vendor'/);
                assert.match(sql, /vendor_instructions/);
                return {
                    rows: [{
                        id: 88,
                        order_no: 'VO-202607-0042',
                        vendor_id: 12,
                        branch_id: 4,
                        order_type: 'replacement',
                        source_batch_id: request.sourceBatchId,
                        status: 'sent_to_vendor',
                        vendor_instructions: request.vendorInstructions,
                        sent_at: new Date('2026-07-20T08:00:00Z'),
                    }],
                    rowCount: 1,
                };
            }
            if (sql.includes('INSERT INTO vendors.order_items')) {
                itemParams = params;
                assert.match(sql, /VALUES \(\$1, NULL,/);
                return {
                    rows: [{
                        id: 501,
                        product_id: null,
                        source_line_key: params[1],
                        quantity: params[2],
                        snapshot_name: params[3],
                        snapshot_vendor_tag_id: params[4],
                        snapshot_master_category: params[5],
                        snapshot_gross_weight: params[6],
                        snapshot_net_weight: params[7],
                        snapshot_diamond_carat: params[8],
                        snapshot_primary_photo: null,
                        added_at: new Date('2026-07-20T08:00:00Z'),
                    }],
                    rowCount: 1,
                };
            }
            if (sql.includes('INSERT INTO vendors.order_status_history')) {
                historyParams = params;
                return { rows: [], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        },
    };

    const order = await createAndSendReplacementOrderTx(client, request);

    assert.equal(order.id, 88);
    assert.equal(order.order_no, 'VO-202607-0042');
    assert.equal(order.vendor_id, 12);
    assert.equal(order.vendor_name, 'Vendor Twelve');
    assert.equal(order.branch_id, 4);
    assert.equal(order.status, 'sent_to_vendor');
    assert.equal(order.vendor_instructions, request.vendorInstructions);
    assert.equal(order.status_display, 'Sent to Vendor');
    assert.equal(order.was_created, true);
    assert.equal(order.notification_required, true);
    assert.equal(order.items.length, 1);
    assert.equal(order.items[0].product_id, null);
    assert.equal(order.items[0].source_line_key, undefined,
        'opaque source keys never leave the transactional service boundary');
    assert.equal(order.items[0].snapshot_vendor_tag_id, 'VPC-991');
    assert.equal(itemParams[4], 'VPC-991', 'vendorProductCode becomes the vendor-facing snapshot code');
    assert.equal(historyParams[2], 'sent_to_vendor');
    assert.match(historyParams[6], /Replacement order created and sent/);
    assert.equal(sqlSeen.some((sql) => sql.includes("hashtext('vendors.orders')")), true,
        'order number allocation is protected by a transaction advisory lock');

    assert.equal(notifyReplacementOrderSent({ ...order, notification_required: false }), false,
        'notification helper skips replay/non-committed-shaped results');
});

test('same source batch, vendor, and branch replays only when the full vendor payload matches', async () => {
    const sqlSeen = [];
    const existingOrder = {
        id: 88,
        order_no: 'VO-202607-0042',
        vendor_id: 12,
        vendor_name: 'Vendor Twelve',
        branch_id: 4,
        order_type: 'replacement',
        source_batch_id: request.sourceBatchId,
        status: 'sent_to_vendor',
        vendor_instructions: request.vendorInstructions,
        sent_at: new Date('2026-07-20T08:00:00Z'),
    };
    const client = {
        query: async (sql) => {
            sqlSeen.push(sql);
            if (sql.includes('pg_advisory_xact_lock(19860913')) return empty;
            if (sql.includes("hashtext('vendors.replacement')")) return { rows: [{}], rowCount: 1 };
            if (sql.includes("o.order_type = 'replacement'")) {
                return { rows: [existingOrder], rowCount: 1 };
            }
            if (sql.includes('FROM vendors.order_items')) {
                return {
                    rows: [{
                        id: 501,
                        product_id: null,
                        source_line_key: request.lines[0].sourceLineKey,
                        quantity: 1,
                        snapshot_name: 'BANGLE',
                        snapshot_vendor_tag_id: 'VPC-991',
                        snapshot_master_category: 'pjws',
                        snapshot_gross_weight: 22.75,
                        snapshot_net_weight: 20.5,
                        snapshot_diamond_carat: null,
                        snapshot_primary_photo: null,
                    }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        },
    };

    const order = await createAndSendReplacementOrderTx(client, request);
    assert.equal(order.id, 88);
    assert.equal(order.was_created, false);
    assert.equal(order.notification_required, false);
    assert.equal(order.items[0].source_line_key, undefined);
    assert.equal(sqlSeen.some((sql) => sql.includes('INSERT INTO vendors.orders')), false);
    assert.equal(sqlSeen.some((sql) => sql.includes('FROM vendors.accounts')), false,
        'an already-sent idempotent replay does not fail merely because account state later changed');

    await assert.rejects(
        () => createAndSendReplacementOrderTx(client, {
            ...request,
            lines: [{ ...request.lines[0], vendorProductCode: 'DIFFERENT-CODE' }],
        }),
        (error) => error.status === 409 && /different replacement order payload/i.test(error.message),
        'a replay cannot silently reuse an order whose vendor-facing line snapshot differs',
    );
    await assert.rejects(
        () => createAndSendReplacementOrderTx(client, {
            ...request,
            vendorInstructions: 'Different vendor instruction.',
        }),
        (error) => error.status === 409 && /different replacement order payload/i.test(error.message),
        'a replay cannot silently reuse an order whose vendor instruction differs',
    );
});

test('replacement creation rejects inactive vendors and malformed custom lines before writing an order', async () => {
    const sqlSeen = [];
    const inactiveClient = {
        query: async (sql) => {
            sqlSeen.push(sql);
            if (sql.includes('pg_advisory_xact_lock(19860913')) return empty;
            if (sql.includes("hashtext('vendors.replacement')")) return { rows: [{}], rowCount: 1 };
            if (sql.includes("o.order_type = 'replacement'")) return empty;
            if (sql.includes('FROM core.branches')) return { rows: [{ id: 4 }], rowCount: 1 };
            if (sql.includes('FROM vendors.accounts')) {
                return { rows: [{ id: 12, vendor_name: 'Inactive Vendor', is_active: false }], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL: ${sql}`);
        },
    };
    await assert.rejects(
        () => createAndSendReplacementOrderTx(inactiveClient, request),
        (error) => error.status === 409 && /inactive/i.test(error.message),
    );
    assert.equal(sqlSeen.some((sql) => sql.includes('INSERT INTO vendors.orders')), false);

    await assert.rejects(
        () => createAndSendReplacementOrderTx(inactiveClient, {
            ...request,
            lines: [{ ...request.lines[0], vendorProductCode: '' }],
        }),
        (error) => error.status === 422 && /vendorProductCode/.test(error.message),
    );
    await assert.rejects(
        () => createAndSendReplacementOrderTx(inactiveClient, {
            ...request,
            lines: [{ ...request.lines[0], grossWeight: 0 }],
        }),
        (error) => error.status === 422 && /positive/.test(error.message),
    );
    await assert.rejects(
        () => createAndSendReplacementOrderTx(inactiveClient, {
            ...request,
            lines: [{
                ...request.lines[0],
                category: 'diamond-jewellery',
                diamondCarat: null,
            }],
        }),
        (error) => error.status === 422 && /diamondCarat must be positive/.test(error.message),
    );
});

test('inventory can track a replacement order globally and NULL product_id stays a self-contained snapshot', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql) => {
        calls.push(sql);
        if (sql.includes('FROM vendors.orders o')) {
            return {
                rows: [{
                    id: 88,
                    order_no: 'VO-202607-0042',
                    vendor_id: 12,
                    vendor_name: 'Vendor Twelve',
                    order_type: 'replacement',
                    status: 'sent_to_vendor',
                    source_batch_id: request.sourceBatchId,
                    created_by_type: 'admin',
                    created_by_id: 7,
                }],
                rowCount: 1,
            };
        }
        if (sql.includes('FROM vendors.order_items')) {
            return {
                rows: [{
                    id: 501,
                    product_id: null,
                    quantity: 1,
                    snapshot_name: 'BANGLE',
                    snapshot_vendor_tag_id: 'VPC-991',
                    snapshot_master_category: 'pjws',
                    snapshot_gross_weight: 22.75,
                    snapshot_net_weight: 20.5,
                    snapshot_diamond_carat: null,
                    snapshot_primary_photo: null,
                }],
                rowCount: 1,
            };
        }
        /* The line's What Is Sold piece photos (4-Oct-2026): none yet. */
        if (sql.includes('FROM sales.what_is_sold_photos')) return { rows: [], rowCount: 0 };
        /* Nor a catalog photo of its design (18-Oct-2026). */
        if (sql.includes('FROM vendors.products design')) return { rows: [], rowCount: 0 };
        throw new Error(`Unexpected SQL: ${sql}`);
    };

    try {
        const order = await getOrder(88, {
            actor: { role: 'inventory', account_type: 'employee', sub: 19, branch_ids: [] },
        });
        assert.equal(order.items[0].product_id, null);
        assert.equal(order.items[0].primary_photo_url, null);
        assert.equal(order.items[0].source_line_key, undefined);
        assert.match(calls[0], /o\.order_type\s*=\s*'replacement'/,
            'central inventory users retain global access only to replacement orders');
        assert.doesNotMatch(calls[1], /source_line_key/,
            'public order detail SQL does not select the private source occurrence key');
        /* No product_id photo lookup for a custom replacement line; its photos
           come from the sold piece, found in the database by the key the line
           read above never selects, and without one from its design's catalog
           photo, found by the line id. */
        assert.equal(calls.length, 4, 'no product_id photo lookup runs for a custom replacement line');
        assert.match(calls[2], /FROM sales\.what_is_sold_photos/);
        assert.doesNotMatch(calls[2], /vendors\.product_photos/);
        assert.match(calls[3], /FROM vendors\.products design/);
        assert.deepEqual(order.items[0].photo_urls, []);
        /* Staff keep the line's weights. */
        assert.equal(order.items[0].snapshot_gross_weight, 22.75);
        assert.equal(order.items[0].snapshot_net_weight, 20.5);
        assert.equal(order.summary.totals.netWeight, 20.5);
        assert.equal(order.summary.totals.grossWeight, 22.75);

        const vendorOrder = await getOrder(88, { vendorId: 12 });
        assert.equal(vendorOrder.source_batch_id, undefined);
        assert.equal(vendorOrder.created_by_type, undefined);
        assert.equal(vendorOrder.created_by_id, undefined);
        assert.equal(vendorOrder.order_no, 'VO-202607-0042');
        assert.equal(vendorOrder.items[0].snapshot_vendor_tag_id, 'VPC-991');
    } finally {
        pool.query = originalQuery;
    }
});

/* Owner decision 18-Oct-2026: the vendor never sees the gross or net weight of
   a What Is Sold order, already-sent ones included; diamond carat stays. */
const replacementOrderRow = {
    id: 88, order_no: 'VO-202607-0042', vendor_id: 12, vendor_name: 'Vendor Twelve', order_type: 'replacement',
    status: 'confirmed_by_vendor', sent_at: new Date('2026-07-20T08:00:00Z'), branch_id: 4,
};
const replacementLine = (over = {}) => ({
    id: 501, product_id: null, quantity: 1, cancelled_qty: 0, snapshot_name: 'BANGLE', snapshot_vendor_tag_id: 'VPC-991',
    snapshot_master_category: 'pjws', snapshot_gross_weight: 22.75, snapshot_net_weight: 20.5, snapshot_diamond_carat: null,
    snapshot_primary_photo: null, ...over,
});
const withOrderQuery = async ({ row = replacementOrderRow, lines, piecePhotos = [], designPhotos = [], calls = [] }, work) => {
    const originalQuery = pool.query;
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (sql.includes('FROM vendors.orders o')) return { rows: [{ ...row }], rowCount: 1 };
        if (sql.includes('FROM vendors.order_items')) return { rows: lines.map((line) => ({ ...line })), rowCount: lines.length };
        if (sql.includes('FROM vendors.product_photos pp')) {
            return { rows: params[0].map((productId) => ({ product_id: productId, id: 700 + productId, product_status: 'approved' })) };
        }
        if (sql.includes('FROM sales.what_is_sold_photos')) return { rows: piecePhotos, rowCount: piecePhotos.length };
        if (sql.includes('FROM vendors.products design')) {
            return { rows: designPhotos.filter((photo) => params[0].includes(photo.order_item_id)) };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
    };
    try { return await work(); } finally { pool.query = originalQuery; }
};
const hasWeightFigure = (bucket) => Object.hasOwn(bucket, 'netWeight') || Object.hasOwn(bucket, 'grossWeight');

test('the vendor projection of a replacement order has no gross or net weight on any line or in its summary', async () => {
    const lines = [
        replacementLine(),
        replacementLine({ id: 502, snapshot_name: 'SOLITAIRE', snapshot_vendor_tag_id: 'VPC-77', snapshot_master_category: 'diamond-jewellery',
            quantity: 2, cancelled_qty: 1, snapshot_gross_weight: 3.4, snapshot_net_weight: 3.1, snapshot_diamond_carat: 0.5 }),
    ];
    const vendor = await withOrderQuery({ lines }, () => getOrder(88, { vendorId: 12 }));
    for (const item of vendor.items) {
        assert.equal(Object.hasOwn(item, 'snapshot_gross_weight'), false, `${item.snapshot_name}: no gross weight`);
        assert.equal(Object.hasOwn(item, 'snapshot_net_weight'), false, `${item.snapshot_name}: no net weight`);
    }
    assert.equal(vendor.items[1].snapshot_diamond_carat, 0.5, 'diamond carat stays');
    assert.equal(vendor.items[1].cancelled_qty, 1, 'what is still owed stays');

    const { summary } = vendor;
    assert.equal(hasWeightFigure(summary.totals), false);
    assert.deepEqual(
        { lines: summary.totals.lines, pieces: summary.totals.pieces, orderedPieces: summary.totals.orderedPieces,
            cancelledPieces: summary.totals.cancelledPieces, diamondCarat: summary.totals.diamondCarat },
        { lines: 2, pieces: 2, orderedPieces: 3, cancelledPieces: 1, diamondCarat: 0.5 },
    );
    for (const category of summary.categories) {
        assert.equal(hasWeightFigure(category), false, category.label);
        for (const product of category.products) assert.equal(hasWeightFigure(product), false, product.name);
    }
    assert.deepEqual(summary.categories.map(({ key, measure, unit }) => ({ key, measure, unit })), [
        { key: 'diamond-jewellery', measure: 'carat', unit: 'ct' },
        { key: 'pjws', measure: 'pieces', unit: 'pcs' },
    ], 'a category that led with its weight leads with its pieces');
    assert.doesNotMatch(JSON.stringify(vendor), /weight/i, 'no weight field anywhere in the vendor response');

    /* Staff read the same order with every weight. */
    const staff = await withOrderQuery({ lines }, () => getOrder(88, {
        actor: { role: 'inventory', account_type: 'employee', sub: 19, branch_ids: [] },
    }));
    assert.equal(staff.items[0].snapshot_net_weight, 20.5);
    assert.equal(staff.items[1].snapshot_gross_weight, 3.4);
    assert.equal(staff.summary.totals.netWeight, 23.6, '20.5 + 3.1 x 1 to supply');
});

test('the vendor projection of a catalog order keeps its weights', async () => {
    const lines = [replacementLine({ id: 601, product_id: 5, snapshot_vendor_tag_id: 'CAT-5' })];
    const vendor = await withOrderQuery({ row: { ...replacementOrderRow, order_type: 'catalog' }, lines },
        () => getOrder(88, { vendorId: 12 }));
    assert.equal(vendor.items[0].snapshot_net_weight, 20.5);
    assert.equal(vendor.items[0].snapshot_gross_weight, 22.75);
    assert.equal(vendor.summary.totals.netWeight, 20.5);
    assert.equal(vendor.summary.categories[0].measure, 'weight');
});

test('a replacement line without a piece photo shows the vendor\'s own catalog photo of the design; piece photos win', async () => {
    const calls = [];
    const lines = [
        replacementLine({ id: 501, snapshot_vendor_tag_id: ' vpc-991 ' }),
        replacementLine({ id: 502, snapshot_vendor_tag_id: 'VPC-500' }),
        replacementLine({ id: 503, snapshot_vendor_tag_id: 'VPC-NONE' }),
    ];
    const scenario = {
        lines,
        calls,
        piecePhotos: [{ order_item_id: 502, photo_id: '41' }],
        designPhotos: [
            { order_item_id: 501, photo_id: 77, product_status: 'approved' },
            /* Line 502 has a piece photo, so the design is never asked for it. */
            { order_item_id: 502, photo_id: 78, product_status: 'approved' },
        ],
    };
    const vendor = await withOrderQuery(scenario, () => getOrder(88, { vendorId: 12 }));
    const design = calls.find(({ sql }) => sql.includes('FROM vendors.products design'));
    assert.deepEqual(design.params, [[501, 503]], 'only the lines without a piece photo look up their design');
    /* The rule the SQL carries (executed on PGlite with synthetic rows in the
       track's scratch check): the order's own vendor, the normalized code,
       approved or ordered products only, the lowest id, then THAT product's
       first photo — never a photo of another product. */
    const sql = design.sql.replace(/\s+/g, ' ');
    assert.ok(sql.includes('JOIN vendors.orders o ON o.id = oi.order_id'));
    assert.ok(sql.includes('JOIN line ON line.vendor_id = design.vendor_id AND line.code = UPPER(BTRIM(design.vendor_tag_id))'),
        'only the order\'s own vendor\'s products, matched on the trimmed, upper-cased code');
    assert.ok(sql.includes('UPPER(BTRIM(oi.snapshot_vendor_tag_id)) AS code'));
    assert.ok(sql.includes('WHERE design.vendor_id = ANY (ARRAY(SELECT DISTINCT line.vendor_id FROM line))'),
        'the vendor scope reaches the (vendor_id, status) index');
    assert.ok(sql.includes("AND design.status IN ('approved', 'ordered') ORDER BY line.id, design.id"),
        'only an approved or ordered product stands for the design; the lowest id wins');
    assert.doesNotMatch(sql, /draft|submitted|under_review|rejected|cancelled/, 'no lower status is ever a fallback');
    assert.ok(sql.includes('FROM design JOIN vendors.product_photos photo ON photo.product_id = design.id ORDER BY design.order_item_id, photo.sort_order, photo.id'),
        'the picked product\'s first photo, or none');

    const [fromDesign, fromPiece, none] = vendor.items;
    /* A catalog photo, on the vendor's own catalog photo route, exactly like a catalog line. */
    assert.match(fromDesign.primary_photo_url, /^\/api\/vendor\/products\/photos\/77(?:\?|$)/);
    assert.deepEqual(fromDesign.photo_urls, [fromDesign.primary_photo_url]);
    assert.match(fromPiece.primary_photo_url, /^\/api\/sales\/what-is-sold\/vendor-photos\/41\/image/);
    assert.equal(fromPiece.photo_urls.length, 1);
    assert.equal(none.primary_photo_url, null);
    assert.deepEqual(none.photo_urls, []);

    const staff = await withOrderQuery({ ...scenario, calls: [] }, () => getOrder(88, {
        actor: { role: 'inventory', account_type: 'employee', sub: 19, branch_ids: [] },
    }));
    assert.match(staff.items[0].primary_photo_url, /^\/api\/vendors\/products\/photos\/77(?:\?|$)/, 'staff get the staff route');
    assert.match(staff.items[1].primary_photo_url, /^\/api\/sales\/what-is-sold\/photos\/41\/image/);
});

test('vendor schema is idempotent and supports mapped replacement orders without weakening catalog uniqueness', async () => {
    const schema = await readFile(new URL('../db/vendors-schema.sql', import.meta.url), 'utf8');
    const service = await readFile(new URL('../src/services/vendorOrder.service.js', import.meta.url), 'utf8');
    const controller = await readFile(new URL('../src/controllers/vendorOrder.controller.js', import.meta.url), 'utf8');

    assert.match(schema, /CREATE TABLE IF NOT EXISTS vendors\.source_vendor_mappings/);
    assert.match(schema, /UNIQUE \(source_system, normalized_vendor_name\)/);
    assert.match(schema, /vendor_id\s+INTEGER\s+NOT NULL REFERENCES vendors\.accounts\(id\) ON DELETE RESTRICT/);
    assert.match(schema, /ADD COLUMN IF NOT EXISTS order_type VARCHAR\(20\) NOT NULL DEFAULT 'catalog'/);
    assert.match(schema, /ADD COLUMN IF NOT EXISTS source_batch_id UUID/);
    assert.match(schema, /ADD COLUMN IF NOT EXISTS vendor_instructions TEXT/);
    assert.match(schema, /ON vendors\.orders \(source_batch_id, vendor_id, COALESCE\(branch_id, 0\)\)/);
    assert.match(schema, /ALTER COLUMN product_id DROP NOT NULL/);
    assert.match(schema, /ADD COLUMN IF NOT EXISTS source_line_key TEXT/);
    assert.match(schema, /ON vendors\.order_items \(order_id, source_line_key\)[\s\S]*WHERE source_line_key IS NOT NULL/);
    assert.match(schema, /UNIQUE \(order_id, product_id\)/,
        'existing catalog item uniqueness remains in place');
    assert.match(service, /SELECT o\.id, o\.order_no, o\.vendor_id[\s\S]*?o\.order_type, o\.source_batch_id,[\s\S]*?o\.branch_id/,
        'order lists expose replacement metadata for portal labelling');
    assert.match(controller, /listMine[\s\S]*vendorSafe: true/,
        'vendor list responses opt into the internal-field projection');
});
