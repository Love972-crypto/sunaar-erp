import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';

import { pool } from '../src/config/db.js';
import {
    assertBriefOptionsExist,
    createSpecOption,
    normalizeAdvanceOrderBrief,
    specificationsFromRow,
} from '../src/services/advanceOrderSpecs.service.js';
import {
    deriveAdvanceOrderTracking,
    listOrders,
    ordersSummary,
} from '../src/services/advanceOrdersQuery.service.js';
import { projectFulfilmentDetail } from '../src/services/fulfilment.service.js';

test('vendor brief canonicalizes category aliases and clears hidden category fields', () => {
    const pjws = normalizeAdvanceOrderBrief({
        category: 'Antique',
        productName: '  Bridal   Necklace  ',
        grossWeightMin: '10.125',
        grossWeightMax: '12.500',
        netWeightMin: '8',
        netWeightMax: '9.750',
        goldCarat: '22K',
        diamondColor: 'D',
        clarity: 'VVS1',
        goldColor: 'Yellow',
        diamondCaratMin: '1',
        diamondCaratMax: '2',
    });
    assert.equal(pjws.category, 'pjws');
    assert.equal(pjws.productName, 'Bridal Necklace');
    assert.equal(pjws.grossWeightMin, 10.125);
    assert.equal(pjws.netWeightMax, 9.75);
    assert.equal(pjws.goldCarat, null);
    assert.equal(pjws.diamondCaratMin, null);

    const gold = normalizeAdvanceOrderBrief({
        category: 'gold-plain',
        productName: 'Plain Ring',
        netWeightMin: '4.250',
        netWeightMax: '5.000',
        grossWeightMin: '99',
        grossWeightMax: '100',
    });
    assert.equal(gold.category, 'gold_plain');
    assert.equal(gold.grossWeightMin, null);
    assert.equal(gold.netWeightMin, 4.25);
});

test('vendor brief strictly validates required fields, decimal precision, and ranges', () => {
    assert.throws(
        () => normalizeAdvanceOrderBrief({ category: 'pjws', productName: 'Ring' }),
        /Gross weight minimum must be a positive number/,
    );
    assert.throws(
        () => normalizeAdvanceOrderBrief({
            category: 'gold_plain', productName: 'Ring', netWeightMin: '4.0001', netWeightMax: '5',
        }),
        /up to 3 decimal places/,
    );
    assert.throws(
        () => normalizeAdvanceOrderBrief({
            category: 'gold_plain', productName: 'Ring', netWeightMin: '6', netWeightMax: '5',
        }),
        /minimum cannot exceed maximum/,
    );
    assert.throws(
        () => normalizeAdvanceOrderBrief({ category: 'not-real', productName: 'Ring' }),
        /valid category/,
    );
});

test('Diamond brief exposes the exact camelCase snapshot contract', () => {
    const brief = normalizeAdvanceOrderBrief({
        category: 'diamond-jewellery',
        productName: 'Solitaire Ring',
        goldCarat: '18K',
        diamondColor: 'F',
        clarity: 'VVS2',
        goldColor: 'White',
        diamondCaratMin: '0.500',
        diamondCaratMax: '0.750',
    });
    assert.equal(brief.category, 'diamond');
    assert.deepEqual(specificationsFromRow({
        requested_category: brief.category,
        gross_weight_min: brief.grossWeightMin,
        gross_weight_max: brief.grossWeightMax,
        net_weight_min: brief.netWeightMin,
        net_weight_max: brief.netWeightMax,
        gold_carat: brief.goldCarat,
        diamond_color: brief.diamondColor,
        diamond_clarity: brief.clarity,
        gold_color: brief.goldColor,
        diamond_carat_min: brief.diamondCaratMin,
        diamond_carat_max: brief.diamondCaratMax,
    }), {
        category: 'diamond',
        grossWeightMin: null,
        grossWeightMax: null,
        netWeightMin: null,
        netWeightMax: null,
        goldCarat: '18K',
        diamondColor: 'F',
        clarity: 'VVS2',
        goldColor: 'White',
        diamondCaratMin: 0.5,
        diamondCaratMax: 0.75,
    });
});

test('vendor detail projection exposes the production brief without staff or source internals', () => {
    const detail = {
        order: {
            branch_code: 'CHK', order_no: '120', fy_year: 2026, order_date: '2026-07-20',
            delivery_date: '2026-08-02', product: 'Edited Ring', source_product_name: 'Original Ring',
            total_order_wt: 8.125, weight_range: '7-9', size: '14', qty: 1,
            making_per: 15, goldrate: 70000, rate_freeze: true, src_vendor_name: 'Internal Vendor',
            src_vendor_tag: 'SV-1', tag_id_no: 'TAG-1', rso_name: 'RSO', emp_code: '101',
            rso_key: 'E:101', _branch_id: 5, status: 'open',
        },
        fulfilment: {
            id: 9, fy_year: 2026, branch_code: 'CHK', order_id: 120, order_no: '120',
            stage: 'sent_to_vendor', product_name: 'Edited Ring', category: 'diamond',
            specifications: { category: 'diamond', goldCarat: '18K' }, vendor_name: 'Assigned Vendor',
            inventory_remark: 'Follow this brief', notification_error: 'smtp secret', created_by: 99,
        },
        stage: 'sent_to_vendor', product_name: 'Edited Ring', source_product_name: 'Original Ring',
        category: 'diamond', specifications: { category: 'diamond', goldCarat: '18K' },
        notification_status: 'failed', notification_error: 'smtp secret',
        photos: [{ id: 3, mime_type: 'image/webp', sort_order: 0, photo_kind: 'reference', file_data: 'secret' }],
        photo_count: 1, reference_photo_id: 3, tags: [{ id: 2, tag_id: 'TAG-1' }],
        timeline: [
            { id: 1, event_type: 'stage_change', from_stage: 'pending_send', to_stage: 'sent_to_vendor', actor_name: 'Admin', actor_role: 'admin', reason: 'Follow this brief', metadata_json: { vendor_id: 7 }, created_at: '2026-07-20' },
            { id: 2, event_type: 'vendor_email_failed', from_stage: 'sent_to_vendor', to_stage: 'sent_to_vendor', metadata_json: { error: 'secret' }, created_at: '2026-07-20' },
        ],
    };

    assert.equal(projectFulfilmentDetail(detail, { role: 'inventory' }), detail);
    const vendor = projectFulfilmentDetail(detail, { role: 'vendor' });
    assert.equal(vendor.order.product, 'Edited Ring');
    assert.equal(vendor.order.size, '14');
    assert.equal(vendor.order.making_per, undefined);
    assert.equal(vendor.order.src_vendor_name, undefined);
    assert.equal(vendor.order.rso_name, undefined);
    assert.equal(vendor.fulfilment.notification_error, undefined);
    assert.equal(vendor.notification_error, undefined);
    assert.equal(vendor.source_product_name, undefined);
    assert.deepEqual(vendor.tags, []);
    assert.deepEqual(vendor.timeline, [{
        id: 1,
        event_type: 'stage_change',
        from_stage: 'pending_send',
        to_stage: 'sent_to_vendor',
        reason: 'Follow this brief',
        created_at: '2026-07-20',
    }]);
    assert.equal(vendor.photos[0].file_data, undefined);
});

test('Diamond dropdown selections must exist in active persistent masters', async () => {
    const brief = normalizeAdvanceOrderBrief({
        category: 'diamond', productName: 'Ring', goldCarat: '18K', diamondColor: 'F',
        clarity: 'VVS2', goldColor: 'White', diamondCaratMin: '0.5', diamondCaratMax: '0.75',
    });
    const allClient = {
        query: async () => ({ rows: [
            { option_type: 'gold_carat', normalized_value: '18k' },
            { option_type: 'diamond_color', normalized_value: 'f' },
            { option_type: 'diamond_clarity', normalized_value: 'vvs2' },
            { option_type: 'gold_color', normalized_value: 'white' },
        ] }),
    };
    await assert.doesNotReject(() => assertBriefOptionsExist(allClient, brief));
    await assert.rejects(
        () => assertBriefOptionsExist({ query: async () => ({ rows: [] }) }, brief),
        (err) => err.status === 400 && /Gold carat is not an active saved option/.test(err.message),
    );
});

test('24-hour SLA boundary and workflow queues are deterministic', () => {
    const firstSeenAt = '2026-07-20T10:00:00.000Z';
    assert.equal(deriveAdvanceOrderTracking({ firstSeenAt, now: '2026-07-21T09:59:59.999Z' }).isDelayed, false);
    const exact = deriveAdvanceOrderTracking({ firstSeenAt, now: '2026-07-21T10:00:00.000Z' });
    assert.equal(exact.isDelayed, true);
    assert.equal(exact.queue, 'needs_send');
    assert.equal(exact.sendDueAt.toISOString(), '2026-07-21T10:00:00.000Z');
    assert.equal(deriveAdvanceOrderTracking({ stage: 'rejected_by_vendor', firstSeenAt }).queue, 'needs_send');
    assert.equal(deriveAdvanceOrderTracking({ stage: 'confirmed_by_vendor', firstSeenAt }).queue, 'confirmed');
    assert.equal(deriveAdvanceOrderTracking({ stage: 'received_at_ho', firstSeenAt }).queue, 'in_transit');
    assert.equal(deriveAdvanceOrderTracking({ stage: 'delivered', firstSeenAt }).queue, 'completed');
});

test('spec option creation is role-guarded and case-insensitive duplicate-safe', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (sql.includes('CREATE SCHEMA IF NOT EXISTS orders')) return { rows: [], rowCount: 0 };
        if (sql.includes('INSERT INTO orders.advance_order_spec_options')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM orders.advance_order_spec_options')) {
            return { rows: [{ id: 17, option_type: 'gold_carat', value: '18K' }], rowCount: 1 };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
    };
    try {
        await assert.rejects(
            () => createSpecOption({ actor: { role: 'user' }, optionType: 'goldCarat', value: '20K' }),
            (err) => err.status === 403,
        );
        const result = await createSpecOption({
            actor: { role: 'inventory', account_type: 'employee', sub: 9, full_name: 'Inventory User' },
            optionType: 'goldCarat',
            value: ' 18K ',
        });
        assert.deepEqual(result, {
            optionType: 'goldCarat',
            option: { id: 17, value: '18K' },
            created: false,
        });
        assert.match(calls.find((call) => call.sql.includes('FROM orders.advance_order_spec_options')).sql, /LOWER\(BTRIM\(value\)\)/);
    } finally {
        pool.query = originalQuery;
    }
});

test('command-center queries keep source lifecycle, queues, attention, and scoped counts separate', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (sql.includes('CREATE SCHEMA IF NOT EXISTS orders')) return { rows: [], rowCount: 0 };
        if (sql.includes('SELECT COUNT(*)::int AS n')) return { rows: [{ n: 1 }], rowCount: 1 };
        if (sql.includes('SELECT d.branch_code, d.order_no')) {
            return { rows: [{ order_no: '100', queue: 'needs_send', is_delayed: true }], rowCount: 1 };
        }
        if (sql.includes('AS all_count')) {
            return {
                rows: [{
                    open_count: 2, open_weight: '12.500', closed_count: 1,
                    oldest_open_date: null, next_delivery_date: null, open_branches: 1,
                    needs_send: 2, awaiting_vendor: 1, confirmed: 1, in_transit: 1,
                    completed: 1, all_count: 6, delayed: 1, vendor_rejected: 1, email_failed: 1, action_count: 3,
                }],
                rowCount: 1,
            };
        }
        if (sql.includes('GROUP BY d.branch_code')) return { rows: [{ branch_code: 'CHK', open_count: 2, open_weight: '12.500' }] };
        throw new Error(`Unexpected SQL: ${sql}`);
    };
    try {
        const list = await listOrders({
            user: { role: 'inventory' }, sourceStatus: 'closed', queue: 'needs_send',
            attention: 'delayed', page: 1, perPage: 25, sortBy: 'needs_send',
        });
        assert.equal(list.total, 1);
        assert.equal(list.rows[0].queue, 'needs_send');
        const listSql = calls.find((call) => call.sql.includes('SELECT COUNT(*)::int AS n')).sql;
        assert.match(listSql, /d\.status = \$2/);
        assert.match(listSql, /f\.id IS NULL OR f\.stage='rejected_by_vendor'/);
        assert.match(listSql, /NOW\(\) >= d\.first_seen_at \+ INTERVAL '24 hours'/);

        const summary = await ordersSummary({ user: { role: 'inventory' }, sourceStatus: 'all' });
        assert.deepEqual(summary.queue_counts, {
            needs_send: 2, awaiting_vendor: 1, confirmed: 1, in_transit: 1, completed: 1, all: 6,
        });
        assert.deepEqual(summary.attention_counts, {
            delayed: 1, rejected: 1, vendor_rejected: 1, email_failed: 1,
        });
        assert.equal(summary.action_count, 3);
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor email contains category specs and compressed inline source plus upload photos', async () => {
    // Keep the mailer's non-blocking startup verification local and fast.
    process.env.MAIL_HOST = '127.0.0.1';
    process.env.MAIL_PORT = '1';
    const { buildVendorOrderEmailMessage } = await import('../src/services/email.service.js');
    const image = await sharp({
        create: { width: 12, height: 12, channels: 3, background: { r: 220, g: 180, b: 50 } },
    }).png().toBuffer();
    const message = await buildVendorOrderEmailMessage({
        kind: 'assigned',
        vendorName: 'Test Vendor',
        orderNo: '101',
        product: 'Solitaire Ring',
        category: 'diamond',
        specifications: {
            category: 'diamond', goldCarat: '18K', diamondColor: 'F', clarity: 'VVS2',
            goldColor: 'White', diamondCaratMin: 0.5, diamondCaratMax: 0.75,
        },
        photos: [
            { id: 1, kind: 'reference', buffer: image },
            { id: 2, kind: 'upload', buffer: image },
        ],
        remark: 'Match the reference finish.',
    });
    assert.match(message.text, /Category: Diamond/);
    assert.match(message.text, /Diamond carat: 0.5–0.75 ct/);
    assert.match(message.html, /cid:advance-order-reference-1@sunaar/);
    assert.equal(message.attachments.length, 2);
    assert.equal(message.attachments[0].contentType, 'image/jpeg');
    assert.equal(message.attachments[0].contentDisposition, 'inline');
    assert.ok(message.attachments.every((attachment) => attachment.content.length > 0));
});

test('schema and routes remain additive, idempotent, and secure', async () => {
    const schema = await readFile(new URL('../db/orders-schema.sql', import.meta.url), 'utf8');
    const query = await readFile(new URL('../src/services/advanceOrdersQuery.service.js', import.meta.url), 'utf8');
    const fulfilment = await readFile(new URL('../src/services/fulfilment.service.js', import.meta.url), 'utf8');
    const routes = await readFile(new URL('../src/routes/advanceOrders.routes.js', import.meta.url), 'utf8');

    assert.match(schema, /CREATE TABLE IF NOT EXISTS orders\.advance_order_spec_options/);
    assert.match(schema, /LOWER\(BTRIM\(value\)\)/);
    assert.match(schema, /ADD COLUMN IF NOT EXISTS requested_product_name/);
    assert.match(schema, /ADD COLUMN IF NOT EXISTS notification_status/);
    assert.match(schema, /WHERE photo_kind = 'reference'/);
    assert.match(schema, /n\.nspname = 'orders'/);
    assert.match(query, /NOW\(\) >= d\.first_seen_at \+ INTERVAL '24 hours'/);
    assert.match(query, /d\.status = \$\$\{idx\+\+\}/,
        'source lifecycle filter is separate from fulfilment queue filtering');
    assert.match(fulfilment, /JOIN orders\.advance_fulfilment f ON f\.id = p\.fulfilment_id/);
    assert.match(fulfilment, /assertOrderAccess\(user/);
    assert.match(fulfilment, /notification_status='failed'/);
    assert.match(fulfilment, /remark: reassignedFulfilment\.inventory_remark/,
        'reassign email reuses the saved vendor remark instead of exposing its internal reason');
    assert.match(routes, /\/fulfilment\/resend-email/);
});
