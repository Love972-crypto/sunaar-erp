import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import {
    buildReplacementLine,
    buildWhatIsSoldMetadataQuery,
    buildWhatIsSoldRowsQuery,
    buildWhatIsSoldWorkbook,
    deriveQueueStatus,
    groupReplacementRows,
    isEligiblePiece,
    isPortalOrderReopenable,
    isRealYmd,
    getSyncFreshness,
    mapWhatIsSoldRow,
    normalizeActionRequest,
    normalizeCapacityPreviewRequest,
    normalizeSendToVendorRequest,
    normalizeVendorMappingRequest,
    normalizeWhatIsSoldFilters,
    previewWhatIsSoldCapacity,
    replacementSourceItems,
    sendWhatIsSoldToVendors,
} from '../src/services/whatIsSold.service.js';
import {
    AUTO_MAPPING_REASON, autoMapReplacementCodesTx, beginOrderRequestTx, finishOrderBatchRequestTx, lockCapacityTx,
} from '../src/services/orderCapacity.service.js';
import { capacityFailure } from '../src/services/orderCapacity.rules.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import {
    attachReplacementFailureItems,
    createAndSendReplacementOrderTx,
    previewReplacementOrderCapacityTx,
} from '../src/services/vendorOrder.service.js';

const fixedNow = new Date('2026-07-20T06:30:00.000Z'); // 12:00 IST

test('eligibility includes exact Diamond and PJWS boundaries', () => {
    assert.equal(isEligiblePiece({ category: 'diamond-jewellery', age: 0, ageInHo: 0 }), true);
    assert.equal(isEligiblePiece({ category: 'diamond-jewellery', age: 90, ageInHo: 90 }), true);
    assert.equal(isEligiblePiece({ category: 'diamond-jewellery', age: 91, ageInHo: 90 }), false);
    assert.equal(isEligiblePiece({ category: 'diamond-jewellery', age: 90, ageInHo: 91 }), false);

    assert.equal(isEligiblePiece({ category: 'pjws', age: 0, ageInHo: 0 }), true);
    assert.equal(isEligiblePiece({ category: 'pjws', age: 120, ageInHo: 120 }), true);
    assert.equal(isEligiblePiece({ category: 'pjws', age: 121, ageInHo: 120 }), false);
    assert.equal(isEligiblePiece({ category: 'pjws', age: 120, ageInHo: 121 }), false);
});

test('eligibility excludes negative, null, fractional, and unknown values', () => {
    assert.equal(isEligiblePiece({ category: 'diamond-jewellery', age: -1, ageInHo: 10 }), false);
    assert.equal(isEligiblePiece({ category: 'diamond-jewellery', age: 10, ageInHo: -1 }), false);
    assert.equal(isEligiblePiece({ category: 'diamond-jewellery', age: null, ageInHo: 10 }), false);
    assert.equal(isEligiblePiece({ category: 'diamond-jewellery', age: 1.5, ageInHo: 10 }), false);
    assert.equal(isEligiblePiece({ category: 'gold-plain', age: 10, ageInHo: 10 }), false);
});

test('date validation rejects impossible calendar dates', () => {
    assert.equal(isRealYmd('2024-02-29'), true);
    assert.equal(isRealYmd('2025-02-29'), false);
    assert.equal(isRealYmd('2026-13-01'), false);
    assert.equal(isRealYmd('2026-04-31'), false);
});

test('filters default to yesterday IST and Open while Pending remains an alias', () => {
    const filters = normalizeWhatIsSoldFilters({}, fixedNow);
    assert.equal(filters.from, '2026-07-19');
    assert.equal(filters.to, '2026-07-19');
    assert.equal(filters.status, 'open');
    assert.equal(normalizeWhatIsSoldFilters({ status: 'pending' }, fixedNow).status, 'open');
    assert.equal(filters.perPage, PAGINATION_PAGE_SIZE);
    assert.equal(normalizeWhatIsSoldFilters({ perPage: 500 }, fixedNow).perPage, PAGINATION_PAGE_SIZE);
    assert.equal(normalizeWhatIsSoldFilters({ perPage: 10 }, fixedNow).perPage, PAGINATION_PAGE_SIZE);
    assert.equal(filters.sortBy, 'vendor');
});

test('filters reject reversed and open date ranges', () => {
    assert.throws(
        () => normalizeWhatIsSoldFilters({ from: '2026-07-19', to: '2026-07-20' }, fixedNow),
        (err) => err.status === 400 && err.code === 'OPEN_DATE_NOT_ALLOWED',
    );
    assert.throws(
        () => normalizeWhatIsSoldFilters({ from: '2026-07-19', to: '2026-07-18' }, fixedNow),
        (err) => err.status === 400 && err.code === 'INVALID_DATE_RANGE',
    );
});

test('generic action input deduplicates and sorts source keys', () => {
    const request = normalizeActionRequest({
        action: 'skipped',
        reason: ' Already covered ',
        items: [
            { saleDate: '2026-07-19', branchCode: 'br2', invoiceNo: 'B2', tagId: 'tag-b' },
            { saleDate: '2026-07-18', branchCode: 'br1', invoiceNo: 'B1', tagId: 'tag-a' },
            { saleDate: '2026-07-19', branchCode: 'BR2', invoiceNo: 'B2', tagId: 'TAG-B' },
        ],
    }, fixedNow);
    assert.equal(request.items.length, 2);
    assert.equal(request.items[0].saleDate, '2026-07-18');
    assert.equal(request.items[1].branchCode, 'BR2');
    assert.equal(request.reason, 'Already covered');
});

test('manual Ordered is rejected in favour of a real portal send', () => {
    assert.throws(
        () => normalizeActionRequest({
            action: 'ordered',
            items: [{ saleDate: '2026-07-19', branchCode: 'BR1', invoiceNo: 'B1', tagId: 'TAG1' }],
        }, fixedNow),
        (err) => err.status === 409 && err.code === 'PORTAL_SEND_REQUIRED',
    );
});

test('Skipped requires a reason while reopen Pending does not', () => {
    const item = { saleDate: '2026-07-19', branchCode: 'BR1', invoiceNo: 'B1', tagId: 'TAG1' };
    assert.throws(
        () => normalizeActionRequest({ action: 'skipped', items: [item] }, fixedNow),
        (err) => err.status === 400 && err.code === 'SKIP_REASON_REQUIRED',
    );
    const reopen = normalizeActionRequest({ action: 'pending', items: [item] }, fixedNow);
    assert.equal(reopen.reason, null);
});

test('portal send requires vendor-visible instructions and normalizes source keys', () => {
    const item = {
        saleDate: '2026-07-19', branchCode: 'br1', invoiceNo: 'B1', tagId: 'tag1',
        expectedPortalVendorId: 7,
    };
    assert.throws(
        () => normalizeSendToVendorRequest({ items: [item] }, fixedNow),
        (err) => err.status === 400 && err.code === 'VENDOR_INSTRUCTIONS_REQUIRED',
    );
    const request = normalizeSendToVendorRequest({
        items: [item, { ...item, branchCode: 'BR1', tagId: 'TAG1' }],
        vendorInstructions: ' Make same design ',
        internalNote: ' Daily replenishment ',
    }, fixedNow);
    assert.equal(request.items.length, 1);
    assert.equal(request.items[0].expectedPortalVendorId, 7);
    assert.equal(request.vendorInstructions, 'Make same design');
    assert.equal(request.internalNote, 'Daily replenishment');
    assert.throws(
        () => normalizeSendToVendorRequest({
            items: [{ ...item, expectedPortalVendorId: undefined }],
            vendorInstructions: 'Make same design',
        }, fixedNow),
        (err) => err.status === 400 && err.code === 'INVALID_EXPECTED_PORTAL_VENDOR',
    );
});

test('vendor mapping request requires a source name and positive portal account id', () => {
    assert.deepEqual(
        normalizeVendorMappingRequest({ sourceVendorName: ' Vendor A ', vendorAccountId: '42' }),
        { sourceVendorName: 'Vendor A', vendorAccountId: 42 },
    );
    assert.throws(
        () => normalizeVendorMappingRequest({ sourceVendorName: 'Vendor A', vendorAccountId: 0 }),
        (err) => err.code === 'INVALID_VENDOR_ACCOUNT',
    );
});

test('yesterday readiness accepts only the authoritative midnight month run', async () => {
    const genericExecutor = {
        query: async () => ({ rows: [{
            month_key: '2026-07',
            target_date: '2026-07-19',
            sync_kind: 'month',
            source: 'targets-refresh',
            started_at: fixedNow,
            finished_at: fixedNow,
        }] }),
    };
    const generic = await getSyncFreshness('2026-07-19', '2026-07-19', genericExecutor, fixedNow);
    assert.equal(generic.ready, false);

    const midnightExecutor = {
        query: async () => ({ rows: [{
            month_key: '2026-07',
            target_date: '2026-07-19',
            sync_kind: 'month',
            source: 'midnight-cron',
            started_at: fixedNow,
            finished_at: fixedNow,
        }] }),
    };
    const midnight = await getSyncFreshness('2026-07-19', '2026-07-19', midnightExecutor, fixedNow);
    assert.equal(midnight.ready, true);
});

test('historical readiness accepts a successful full-month backfill', async () => {
    const executor = {
        query: async () => ({ rows: [{
            month_key: '2026-06',
            target_date: null,
            sync_kind: 'month',
            source: 'backfill',
            started_at: fixedNow,
            finished_at: fixedNow,
        }] }),
    };
    const freshness = await getSyncFreshness('2026-06-10', '2026-06-12', executor, fixedNow);
    assert.equal(freshness.ready, true);
});

test('list-row contract exposes whether a retained snapshot is still actionable', () => {
    const base = {
        source_sale_date: '2026-07-19',
        branch_code: 'BR1',
        invoice_no: 'INV1',
        tag_id: 'TAG1',
        category: 'pjws',
        product_name: 'BANGLE',
        workflow_status: 'ordered',
        vendor_order_id: 91,
        vendor_order_no: 'VO-91',
        portal_order_status: 'sent_to_vendor',
        portal_vendor_id: 7,
        portal_vendor_name: 'Portal Vendor',
    };
    const mapped = mapWhatIsSoldRow({ ...base, current_eligible: true });
    assert.equal(mapped.currentEligible, true);
    assert.equal(mapped.productName, 'BANGLE');
    assert.equal(mapped.queueStatus, 'sent');
    assert.equal(mapped.portalOrderNo, 'VO-91');
    assert.equal(mapped.portalVendorId, 7);
    assert.equal(mapWhatIsSoldRow({ ...base, current_eligible: false }).currentEligible, false);
});

test('queue status follows the live portal order lifecycle', () => {
    assert.equal(deriveQueueStatus({ workflowStatus: 'pending', blocked: false }), 'ready');
    assert.equal(deriveQueueStatus({ workflowStatus: 'pending', blocked: true }), 'blocked');
    assert.equal(deriveQueueStatus({ workflowStatus: 'ordered' }), 'manual_ordered');
    assert.equal(deriveQueueStatus({ workflowStatus: 'ordered', portalOrderId: 1, portalOrderStatus: 'confirmed_by_vendor' }), 'confirmed');
    assert.equal(deriveQueueStatus({ workflowStatus: 'ordered', portalOrderId: 1, portalOrderStatus: 'rejected_by_vendor' }), 'rejected');
    /* Owner decision (seventh batch): a vendor-dispatched replacement order is
       in transit, never 'blocked', and it is not reopenable. */
    assert.equal(deriveQueueStatus({ workflowStatus: 'ordered', portalOrderId: 1, portalOrderStatus: 'dispatched' }), 'dispatched');
    assert.equal(isPortalOrderReopenable('dispatched'), false);
    assert.equal(isPortalOrderReopenable('rejected_by_vendor'), true);
    assert.equal(isPortalOrderReopenable('cancelled_by_manager'), true);
    assert.equal(isPortalOrderReopenable('sent_to_vendor'), false);
    assert.equal(isPortalOrderReopenable('confirmed_by_vendor'), false);
    assert.equal(isPortalOrderReopenable('completed'), false);
});

test('a dispatched portal order maps to its own queue status, label, filter and count', () => {
    const row = mapWhatIsSoldRow({
        source_sale_date: '2026-07-19', branch_code: 'BR1', invoice_no: 'INV1', tag_id: 'TAG1',
        category: 'pjws', workflow_status: 'ordered', vendor_order_id: 91, vendor_order_no: 'VO-91',
        portal_order_status: 'dispatched',
        portal_dispatched_at: '2026-07-21T09:00:00.000Z',
        portal_dispatch_reference: 'AWB-1',
    });
    assert.equal(row.queueStatus, 'dispatched');
    assert.equal(row.portalOrderStatusLabel, 'Dispatched by Vendor');
    assert.equal(row.portalDispatchedAt, '2026-07-21T09:00:00.000Z');
    assert.equal(row.portalDispatchReference, 'AWB-1');
    assert.equal(normalizeWhatIsSoldFilters({ from: '2026-07-19', to: '2026-07-19', status: 'dispatched' }, fixedNow).status, 'dispatched');

    const query = buildWhatIsSoldRowsQuery({
        from: '2026-07-19', to: '2026-07-19', category: null, branch: null,
        vendor: null, q: '', status: 'dispatched', sortBy: 'vendor', page: 1, perPage: PAGINATION_PAGE_SIZE,
    });
    /* The dispatched arm must precede the 'ordered' fallback to 'blocked'. */
    const dispatchedArm = query.text.indexOf("r.portal_order_status = 'dispatched' THEN 'dispatched'");
    const blockedFallback = query.text.indexOf("WHEN r.workflow_status = 'ordered' THEN 'blocked'");
    assert.ok(dispatchedArm > 0 && dispatchedArm < blockedFallback);
    assert.match(query.text, /portal_order\.dispatched_at AS portal_dispatched_at/);
    assert.match(query.text, /portal_order\.dispatch_reference AS portal_dispatch_reference/);
    /* Dispatched is in transit, not an attention case. */
    assert.doesNotMatch(query.text, /portal_order_status = 'dispatched'\)\) AS needs_attention/);
    assert.match(buildWhatIsSoldMetadataQuery({
        from: '2026-07-19', to: '2026-07-19', category: null, branch: null, vendor: null, q: '', status: 'all',
    }).text, /queue_status = 'dispatched'\) AS dispatched_count/);
});

test('list query resolves explicit vendor mapping, live portal status, and open queue state', () => {
    const query = buildWhatIsSoldRowsQuery({
        from: '2026-07-19', to: '2026-07-19', category: null, branch: null,
        vendor: null, q: '', status: 'open', sortBy: 'vendor', page: 1, perPage: PAGINATION_PAGE_SIZE,
    });
    assert.match(query.text, /vendors\.source_vendor_mappings/);
    assert.match(query.text, /LEFT JOIN vendors\.orders portal_order/);
    assert.match(query.text, /AS suggested_portal_vendor_id/);
    assert.match(query.text, /AS suggested_portal_vendor_name/);
    /* Owner decision 4-Oct-2026: one active account of exactly the vendor's name is the recipient. */
    assert.doesNotMatch(query.text, /Confirm and save the suggested portal vendor mapping before sending/);
    assert.match(query.text, /THEN 'exact_name'/);
    assert.match(query.text, /WHEN vm\.id IS NULL AND exact_account\.active_match_count = 1\s+THEN exact_account\.active_vendor_id/);
    /* Owner request 4-Oct-2026: case, spaces and punctuation do not count in the name match, and an empty name never matches. */
    assert.match(query.text, /SELECT REGEXP_REPLACE\(UPPER\(COALESCE\(va\.vendor_name, ''\)\), '\[\^A-Z0-9\]\+', '', 'g'\) AS vendor_key/);
    assert.match(query.text, /exact_account ON exact_account\.vendor_key = REGEXP_REPLACE\(UPPER\(COALESCE\(w\.vendor_name, ''\)\), '\[\^A-Z0-9\]\+', '', 'g'\)\s+AND exact_account\.vendor_key <> ''/);
    assert.match(query.text, /WHEN p\.source_mapping_id IS NULL AND p\.exact_active_match_count <> 1 THEN 'VENDOR_NOT_MAPPED'/);
    assert.match(query.text, /COALESCE\(portal_order\.vendor_instructions, w\.vendor_instructions_snapshot, portal_order\.manager_remarks\)/);
    assert.match(query.text, /queue_status IN \('ready', 'blocked'\)/);
    assert.match(query.text, /INVALID_DIAMOND_SPEC/);
    assert.match(query.text, /INVALID_VENDOR_PRODUCT_CODE/);
    assert.match(query.text, /INVALID_PRODUCT_NAME/);
    assert.match(query.text, /p\.net_weight > p\.gross_weight/);
    assert.match(query.text, /p\.diamond_carat < 0/);
    assert.match(query.text, /td\.sale_date = a\.source_sale_date AND td\.net_qty <= 0/);
    assert.match(query.text, /Vendor rejected order/);
});

test('an exact active portal account is the recipient by name (owner decision 4-Oct-2026)', () => {
    const row = mapWhatIsSoldRow({
        source_sale_date: '2026-07-19', branch_code: 'BR1', invoice_no: 'INV1', tag_id: 'TAG1',
        workflow_status: 'pending', queue_status: 'ready', ready_to_send: true,
        block_reason_code: null,
        portal_vendor_id: 17, portal_vendor_name: 'Exact Vendor Account', mapping_source: 'exact_name',
        suggested_portal_vendor_id: 17, suggested_portal_vendor_name: 'Exact Vendor Account',
        current_eligible: true,
    });
    assert.equal(row.portalVendorId, 17);
    assert.equal(row.portalVendorName, 'Exact Vendor Account');
    assert.equal(row.mappingSource, 'exact_name');
    assert.equal(row.readyToSend, true);
    assert.equal(row.blockReasonCode, null);
});

test('a send saves a recipient resolved by exact name as the vendor mapping, once per vendor', async () => {
    const rows = [
        { ...resolvedRow('TAG1'), mapping_source: 'exact_name' },
        { ...resolvedRow('TAG2'), mapping_source: 'exact_name' },
        { ...resolvedRow('TAG3', { vendorId: 8 }), vendor_name: 'Mapped Vendor', mapping_source: 'explicit' },
    ];
    const harness = createSendHarness({ rows });
    const client = await harness.dependencies.connect();
    const saved = [];
    const answer = client.query;
    client.query = async (sql, params = []) => {
        if (/INSERT INTO vendors\.source_vendor_mappings/.test(String(sql))) saved.push({ sql: String(sql), params });
        return answer(sql, params);
    };
    await sendWhatIsSoldToVendors({
        items: [sendItem('TAG1'), sendItem('TAG2'), sendItem('TAG3', 'BR1', 'INV-TAG3', 8)],
        vendorInstructions: 'Make the same designs',
    }, capacityActor, harness.dependencies);
    assert.equal(saved.length, 1, 'one mapping for the one vendor resolved by name');
    assert.deepEqual(saved[0].params, ['sales.transactions', 'Source Vendor', 7, 'admin', 1, 'Capacity Fixture']);
    assert.match(saved[0].sql, /ON CONFLICT \(source_system, normalized_vendor_name\) DO NOTHING/, 'a mapping saved meanwhile is kept');
});

test('replacement lines use Vendor Product Code and never expose the internal Tag ID', () => {
    const row = {
        source_sale_date_text: '2026-07-19', branch_code: 'BR1', invoice_no: 'INV1',
        normalized_tag_id: 'INTERNAL-TAG-123', tag_id: 'INTERNAL-TAG-123',
        vendor_tag_id: 'VENDOR-CODE-7', product_name: 'BANGLE', category: 'pjws',
        gross_weight: 12, net_weight: 10, diamond_carat: 0,
        portal_vendor_id: 7, portal_vendor_name: 'Vendor A', branch_id: 3,
    };
    const line = buildReplacementLine(row);
    assert.equal(line.vendorProductCode, 'VENDOR-CODE-7');
    assert.equal(Object.hasOwn(line, 'tagId'), false);
    assert.equal(JSON.stringify(line).includes('INTERNAL-TAG-123'), false);
    const groups = groupReplacementRows([row, { ...row, invoice_no: 'INV2', normalized_tag_id: 'TAG-2' }]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].lines.length, 2);
});

test('workbook helper preserves report sheets, detail rows, headers, and summary counts', () => {
    const filters = {
        from: '2026-07-18', to: '2026-07-19', category: null,
        branch: null, vendor: null, status: 'all', q: '',
    };
    const freshness = {
        generatedAt: '2026-07-20T06:30:00.000Z',
        lastSuccessfulSyncAt: '2026-07-19T18:35:00.000Z',
    };
    const metadata = {
        summary: {
            eligible: 2, pending: 1, ordered: 1, skipped: 0, attention: 1,
            ready: 1, blocked: 0, sent: 1, confirmed: 0, dispatched: 1, rejected: 0,
            cancelled: 0, completed: 0, manualOrdered: 0,
        },
        dataQuality: { invalidAgeCount: 3 },
    };
    const rows = [
        {
            saleDate: '2026-07-19', showroomName: 'Andheri', branchCode: 'BR1',
            categoryLabel: 'Diamond Jewellery', productName: 'FINGER RING LADIES', vendorName: 'Vendor A', invoiceNo: 'INV-1',
            tagId: 'TAG-1', vendorTagId: 'VT-1', age: 90, ageInHo: 90,
            netWeight: 10.125, grossWeight: 11.25, diamondCarat: 0.75,
            status: 'pending', queueStatus: 'ready', readyToSend: true,
            currentEligible: true, attention: false,
        },
        {
            saleDate: '2026-07-18', showroomName: 'Bandra', branchCode: 'BR2',
            categoryLabel: 'PJWS Jewellery', productName: 'BANGLE', vendorName: 'Vendor B', invoiceNo: 'INV-2',
            tagId: 'TAG-2', vendorTagId: 'VT-2', vendorProductCode: 'VT-2', age: 120, ageInHo: 120,
            netWeight: 20.5, grossWeight: 22.75, diamondCarat: 0,
            status: 'ordered', queueStatus: 'sent', readyToSend: false,
            currentEligible: false, attention: true,
            attentionReason: 'Returned after order', orderReference: 'VO-7',
            portalVendorId: 7, portalVendorName: 'Vendor B Portal', portalOrderId: 71,
            portalOrderNo: 'VO-7', portalOrderStatus: 'sent_to_vendor',
            portalSentAt: '2026-07-19T10:00:00.000Z', vendorInstructions: 'Same design',
            vendorRemarks: 'Will dispatch tomorrow',
        },
    ];

    const workbook = buildWhatIsSoldWorkbook({ filters, freshness, metadata, rows });
    assert.deepEqual(workbook.SheetNames, ['Report info', 'Summary', 'Sold Pieces', 'By Showroom', 'By Vendor']);

    /* SEC-19: filters, generation time and sync freshness are on Report info. */
    const info = new Map(XLSX.utils.sheet_to_json(workbook.Sheets['Report info'], { header: 1, raw: true }));
    assert.equal(info.get('Report'), 'What Is Sold — Replenishment Report');
    assert.equal(info.get('Filter: From'), '2026-07-18');
    assert.equal(info.get('Filter: To'), '2026-07-19');
    assert.equal(info.get('Filter: Category'), 'All');
    assert.equal(info.get('Filter: Showroom'), 'All');
    assert.equal(info.get('Filter: Vendor'), 'All');
    assert.equal(info.get('Filter: Status'), 'all');
    assert.ok(info.has('Filter: Search'));
    assert.ok(info.has('Generated (IST)'));
    assert.match(String(info.get('Authoritative sync')), /2026/);
    assert.equal(info.get('Date basis'), 'Closed sale date 2026-07-18 to 2026-07-19');
    assert.equal(info.get('Exported rows'), '2');

    const sold = XLSX.utils.sheet_to_json(workbook.Sheets['Sold Pieces'], { header: 1, raw: true });
    assert.equal(sold.length, 3);
    assert.equal(sold[1].length, sold[0].length);
    assert.equal(sold[2].length, sold[0].length);
    assert.deepEqual(sold[0].slice(0, 7), [
        'Sale Date', 'Showroom', 'Branch ID', 'Branch Code', 'Category',
        'Product Name', 'Source Vendor',
    ]);
    assert.ok(sold[0].includes('Vendor Product Code'));
    assert.equal(sold[0].includes('Vendor Tag ID'), false);
    assert.ok(sold[0].includes('Queue Status'));
    assert.ok(sold[0].includes('Portal Order No'));
    assert.ok(sold[0].includes('Portal Confirmed At'));
    assert.ok(sold[0].includes('Portal Dispatched At'));
    assert.ok(sold[0].includes('Dispatch Reference'));
    assert.ok(sold[0].includes('Vendor Remarks'));
    assert.ok(sold[0].includes('Block Reason'));
    assert.equal(sold[1][sold[0].indexOf('Product Name')], 'FINGER RING LADIES');
    assert.ok(sold[0].includes('Current Eligibility'));
    assert.equal(sold[1][sold[0].indexOf('Current Eligibility')], 'Eligible');
    assert.equal(sold[2][sold[0].indexOf('Current Eligibility')], 'No longer eligible');
    assert.equal(sold[2][sold[0].indexOf('Portal Order No')], 'VO-7');
    assert.equal(sold[2][sold[0].indexOf('Queue Status')], 'sent');
    assert.equal(sold[2][sold[0].indexOf('Vendor Remarks')], 'Will dispatch tomorrow');
    assert.equal(typeof sold[1][sold[0].indexOf('Net Weight')], 'number');

    const summary = new Map(XLSX.utils.sheet_to_json(workbook.Sheets.Summary, { header: 1, raw: true }));
    assert.equal(summary.get('Eligible'), 2);
    assert.equal(summary.get('Pending'), 1);
    assert.equal(summary.get('Ordered'), 1);
    assert.equal(summary.get('Attention'), 1);
    assert.equal(summary.get('Ready to send'), 1);
    assert.equal(summary.get('Sent to vendor'), 1);
    assert.equal(summary.get('Exported rows'), 2);
    assert.equal(summary.get('Invalid age records excluded'), 3);
    assert.equal(summary.get('Dispatched by vendor'), 1);
    for (const moved of ['From', 'To', 'Category', 'Showroom', 'Vendor', 'Status', 'Search', 'Generated (IST)', 'Authoritative sync']) {
        assert.equal(summary.has(moved), false, `${moved} belongs on Report info, not Summary`);
    }
    assert.ok(summary.has('Diamond rule'));
    assert.ok(summary.has('PJWS rule'));
});

const sendItem = (tagId, branchCode = 'BR1', invoiceNo = `INV-${tagId}`, expectedPortalVendorId = 7) => ({
    saleDate: '2026-07-19', branchCode, invoiceNo, tagId, expectedPortalVendorId,
});

const resolvedRow = (tagId, {
    branchCode = 'BR1', branchId = 1, vendorId = 7, workflowStatus = 'pending',
    ready = true, invoiceNo = `INV-${tagId}`,
} = {}) => ({
    source_sale_date: '2026-07-19',
    source_sale_date_text: '2026-07-19',
    branch_code: branchCode,
    branch_id: branchId,
    invoice_no: invoiceNo,
    tag_id: tagId,
    normalized_tag_id: tagId.toUpperCase(),
    category: 'pjws',
    product_name: 'BANGLE',
    vendor_name: 'Source Vendor',
    vendor_tag_id: `VC-${tagId}`,
    gross_weight: 12,
    net_weight: 10,
    diamond_carat: 0,
    age: 10,
    age_in_ho: 10,
    workflow_status: workflowStatus,
    queue_status: workflowStatus === 'pending' ? (ready ? 'ready' : 'blocked') : 'sent',
    ready_to_send: ready,
    portal_vendor_id: vendorId,
    portal_vendor_name: `Portal Vendor ${vendorId}`,
    current_eligible: true,
});

const createSendHarness = ({ rows, createOrder, insertTransitions, notifyOrder } = {}) => {
    const commands = [];
    const client = {
        query: async (sql) => {
            commands.push(String(sql).trim().split(/\s+/).slice(0, 2).join(' ').toUpperCase());
            return { rows: [], rowCount: 0 };
        },
        release: () => commands.push('RELEASE'),
    };
    const calls = { create: [], insert: 0, insertRequest: null, notify: 0, rejections: [] };
    return {
        commands,
        calls,
        dependencies: {
            ensureSchema: async () => {},
            connect: async () => client,
            recordCapacityRejection: async (actor, orderId, error) => { calls.rejections.push({ actor, orderId, error }); },
            lockCapacityTx: async () => {},
            beginOrderRequestTx: async () => ({ requestId: 1 }),
            finishOrderBatchRequestTx: async () => {},
            authorizeStockBranchTx: async () => {},
            getSyncFreshness: async () => ({ ready: true }),
            lockRequestedItems: async () => {},
            lockCurrentActions: async () => {},
            lockSourceVendorNames: async () => {},
            lockVendorResolutionRows: async () => {},
            findResolvedEligibleItems: async () => rows,
            retireCurrentRows: async () => {},
            insertTransitions: insertTransitions || (async (_client, _rows, request) => {
                calls.insert += 1;
                calls.insertRequest = request;
                return { rowCount: rows.length };
            }),
            createOrder: createOrder || (async (_client, input) => {
                calls.create.push(input);
                return {
                    id: calls.create.length,
                    order_no: `VO-${calls.create.length}`,
                    vendor_id: input.vendorId,
                    vendor_name: `Portal Vendor ${input.vendorId}`,
                    status: 'sent_to_vendor',
                    sent_at: fixedNow,
                    branch_id: input.branchId,
                };
            }),
            notifyOrder: notifyOrder || (async () => { calls.notify += 1; }),
            createBatchId: () => '11111111-1111-4111-8111-111111111111',
        },
    };
};

test('portal send groups by resolved vendor and branch, commits, then notifies', async () => {
    const rows = [resolvedRow('TAG1'), resolvedRow('TAG2')];
    const harness = createSendHarness({ rows });
    const result = await sendWhatIsSoldToVendors({
        items: [sendItem('TAG1'), sendItem('TAG2')],
        vendorInstructions: 'Make the same designs',
        internalNote: 'Daily queue',
    }, { account_type: 'admin', sub: 1, role: 'admin' }, harness.dependencies);

    assert.equal(result.updated, 2);
    assert.equal(result.orders.length, 1);
    assert.equal(harness.calls.create.length, 1);
    assert.equal(harness.calls.create[0].lines.length, 2);
    assert.equal(harness.calls.create[0].vendorInstructions, 'Make the same designs');
    assert.equal(Object.hasOwn(harness.calls.create[0], 'internalNote'), false);
    assert.equal(harness.calls.create[0].lines.some((line) => Object.hasOwn(line, 'tagId')), false);
    assert.equal(harness.calls.create[0].lines.some((line) => line.sourceLineKey.includes('TAG1')), false);
    assert.equal(harness.calls.insert, 1);
    assert.equal(harness.calls.insertRequest.vendorInstructions, 'Make the same designs');
    assert.equal(harness.calls.insertRequest.note, 'Daily queue');
    assert.equal(harness.calls.notify, 1);
    assert.equal(harness.commands[0], 'BEGIN');
    assert.equal(harness.commands[1], 'LOCK TABLE');
    assert.ok(harness.commands.includes('COMMIT'));
    assert.equal(harness.commands.includes('ROLLBACK'), false);
});

test('portal send reports a post-commit notification failure without rolling back the order', async () => {
    const rows = [resolvedRow('TAG1')];
    const harness = createSendHarness({ rows, notifyOrder: async () => false });
    const result = await sendWhatIsSoldToVendors({
        items: [sendItem('TAG1')],
        vendorInstructions: 'Make the same design',
    }, { account_type: 'admin', sub: 1, role: 'admin' }, harness.dependencies);

    assert.equal(result.updated, 1);
    assert.equal(result.notificationFailures, 1);
    assert.ok(harness.commands.includes('COMMIT'));
    assert.equal(harness.commands.includes('ROLLBACK'), false);
});

test('multi-group portal send rolls the whole batch back when any order fails', async () => {
    const rows = [
        resolvedRow('TAG1', { branchCode: 'BR1', branchId: 1 }),
        resolvedRow('TAG2', { branchCode: 'BR2', branchId: 2 }),
    ];
    let createCount = 0;
    let insertCalled = false;
    let notifyCount = 0;
    const harness = createSendHarness({
        rows,
        createOrder: async (_client, input) => {
            createCount += 1;
            if (createCount === 2) throw Object.assign(new Error('second group failed'), { code: 'VENDOR_ORDER_FAILED' });
            return { id: 1, order_no: 'VO-1', vendor_id: input.vendorId, vendor_name: 'Vendor', status: 'sent_to_vendor', sent_at: fixedNow, branch_id: input.branchId };
        },
        insertTransitions: async () => { insertCalled = true; return { rowCount: 2 }; },
        notifyOrder: async () => { notifyCount += 1; },
    });

    await assert.rejects(
        () => sendWhatIsSoldToVendors({
            items: [sendItem('TAG1', 'BR1'), sendItem('TAG2', 'BR2')],
            vendorInstructions: 'Make same designs',
        }, { account_type: 'admin', sub: 1, role: 'admin' }, harness.dependencies),
        (err) => err.code === 'VENDOR_ORDER_FAILED',
    );
    assert.equal(createCount, 2);
    assert.equal(insertCalled, false);
    assert.equal(notifyCount, 0);
    assert.ok(harness.commands.includes('ROLLBACK'));
    assert.equal(harness.commands.includes('COMMIT'), false);
});

test('stale or already-actioned items reject before creating a portal order', async () => {
    const staleHarness = createSendHarness({ rows: [resolvedRow('TAG1')] });
    await assert.rejects(
        () => sendWhatIsSoldToVendors({
            items: [sendItem('TAG1'), sendItem('TAG2')],
            vendorInstructions: 'Make same designs',
        }, {}, staleHarness.dependencies),
        (err) => err.code === 'STALE_ITEMS' && err.staleKeys.length === 1,
    );
    assert.equal(staleHarness.calls.create.length, 0);
    assert.ok(staleHarness.commands.includes('ROLLBACK'));

    const actioned = resolvedRow('TAG1', { workflowStatus: 'ordered' });
    actioned.vendor_order_id = 99;
    actioned.portal_order_status = 'sent_to_vendor';
    const replayHarness = createSendHarness({ rows: [actioned] });
    await assert.rejects(
        () => sendWhatIsSoldToVendors({
            items: [sendItem('TAG1')],
            vendorInstructions: 'Make same design',
        }, {}, replayHarness.dependencies),
        (err) => err.code === 'INVALID_TRANSITION',
    );
    assert.equal(replayHarness.calls.create.length, 0);
});

test('a blocked mapping/spec rejects the complete send batch with typed item details', async () => {
    const blocked = resolvedRow('TAG1', { ready: false });
    blocked.block_reason_code = 'VENDOR_NOT_MAPPED';
    blocked.block_reason = 'Map this sales vendor to an active portal account.';
    const harness = createSendHarness({ rows: [blocked] });
    await assert.rejects(
        () => sendWhatIsSoldToVendors({
            items: [sendItem('TAG1')],
            vendorInstructions: 'Make same design',
        }, {}, harness.dependencies),
        (err) => err.code === 'ORDER_BLOCKED'
            && err.details.blockedItems[0].blockReasonCode === 'VENDOR_NOT_MAPPED',
    );
    assert.equal(harness.calls.create.length, 0);
    assert.ok(harness.commands.includes('ROLLBACK'));
    assert.equal(harness.calls.rejections.length, 0, 'a queue readiness block is not a capacity rejection');
});

test('send re-resolves under vendor mapping locks and rejects a changed source vendor', async () => {
    const initial = resolvedRow('TAG1');
    const changed = { ...initial, vendor_name: 'Different Source Vendor', portal_vendor_id: 8 };
    const harness = createSendHarness({ rows: [initial] });
    let resolutionCount = 0;
    harness.dependencies.findResolvedEligibleItems = async () => {
        resolutionCount += 1;
        return resolutionCount === 1 ? [initial] : [changed];
    };
    await assert.rejects(
        () => sendWhatIsSoldToVendors({
            items: [sendItem('TAG1')],
            vendorInstructions: 'Make same design',
        }, {}, harness.dependencies),
        (err) => err.code === 'STALE_ITEMS',
    );
    assert.equal(resolutionCount, 2);
    assert.equal(harness.calls.create.length, 0);
    assert.ok(harness.commands.includes('ROLLBACK'));
});

test('send rejects a stale or concurrently changed portal mapping instead of silently rerouting', async () => {
    const current = resolvedRow('TAG1', { vendorId: 8 });
    const staleUiHarness = createSendHarness({ rows: [current] });
    await assert.rejects(
        () => sendWhatIsSoldToVendors({
            items: [sendItem('TAG1', 'BR1', 'INV-TAG1', 7)],
            vendorInstructions: 'Make same design',
        }, {}, staleUiHarness.dependencies),
        (err) => err.status === 409
            && err.code === 'VENDOR_MAPPING_CHANGED'
            && err.items[0].expectedPortalVendorId === 7
            && err.items[0].currentPortalVendorId === 8,
    );
    assert.equal(staleUiHarness.calls.create.length, 0);

    const initial = resolvedRow('TAG1', { vendorId: 7 });
    const remapped = resolvedRow('TAG1', { vendorId: 8 });
    const concurrentHarness = createSendHarness({ rows: [initial] });
    let resolutionCount = 0;
    concurrentHarness.dependencies.findResolvedEligibleItems = async () => {
        resolutionCount += 1;
        return resolutionCount === 1 ? [initial] : [remapped];
    };
    await assert.rejects(
        () => sendWhatIsSoldToVendors({
            items: [sendItem('TAG1', 'BR1', 'INV-TAG1', 8)],
            vendorInstructions: 'Make same design',
        }, {}, concurrentHarness.dependencies),
        (err) => err.status === 409 && err.code === 'VENDOR_MAPPING_CHANGED',
    );
    assert.equal(resolutionCount, 2);
    assert.equal(concurrentHarness.calls.create.length, 0);
    assert.ok(concurrentHarness.commands.includes('ROLLBACK'));
});

test('replacement timeout retry returns the committed batch before mutable eligibility, without new orders or notifications', async () => {
    const harness = createSendHarness({ rows: [resolvedRow('TAG1'), resolvedRow('TAG2', { branchCode: 'BR2', branchId: 2 })] });
    const client = await harness.dependencies.connect();
    const baseQuery = client.query;
    const stored = new Map();
    client.query = async (sql, params = []) => {
        await baseQuery(sql);
        const key = params.slice(0, 3).join(':');
        if (sql.includes('FROM vendors.order_requests')) return { rows: stored.has(key) ? [stored.get(key)] : [], rowCount: stored.has(key) ? 1 : 0 };
        if (sql.includes('INSERT INTO vendors.order_requests')) {
            const row = { id: stored.size + 1, payload_hash: params[3], response_body: null };
            stored.set(key, row); return { rows: [{ id: row.id }], rowCount: 1 };
        }
        if (sql.includes('UPDATE vendors.order_requests')) {
            [...stored.values()].find(row => row.id === params[0]).response_body = JSON.parse(params[1]);
        }
        return { rows: [], rowCount: 0 };
    };
    Object.assign(harness.dependencies, { beginOrderRequestTx, finishOrderBatchRequestTx, lockCapacityTx });
    const actor = { account_type: 'admin', sub: 1, role: 'super_admin' };
    const body = { requestKey: 'replacement-fixture-retry-1', items: [sendItem('TAG1'), sendItem('TAG2', 'BR2')], vendorInstructions: 'Make the same designs' };
    const first = await sendWhatIsSoldToVendors(body, actor, harness.dependencies);
    assert.equal(first.orders.length, 2);
    assert.equal(harness.commands[1], 'SELECT PG_ADVISORY_XACT_LOCK(19860913,');
    harness.dependencies.getSyncFreshness = async () => { throw new Error('Retry must return before freshness or eligibility checks'); };
    const authorizedBranches = [];
    harness.dependencies.authorizeStockBranchTx = async (_client, branchId) => authorizedBranches.push(branchId);
    const repeated = await sendWhatIsSoldToVendors({ ...body, items: [...body.items].reverse() }, actor, harness.dependencies);
    assert.deepEqual(repeated.orders, JSON.parse(JSON.stringify(first.orders)));
    assert.equal(repeated.batchId, first.batchId);
    assert.equal(repeated.replayed, true);
    assert.equal(repeated.notificationFailures, null);
    assert.deepEqual(authorizedBranches, [1, 2]);
    assert.equal(harness.calls.create.length, 2);
    assert.equal(harness.calls.insert, 1);
    assert.equal(harness.calls.notify, 2);
    await assert.rejects(sendWhatIsSoldToVendors({ ...body, internalNote: 'Changed payload' }, actor, harness.dependencies), error => error.code === 'IDEMPOTENCY_CONFLICT');
    harness.dependencies.authorizeStockBranchTx = async () => { throw Object.assign(new Error('Access changed'), { status: 403 }); };
    await assert.rejects(sendWhatIsSoldToVendors(body, actor, harness.dependencies), error => error.status === 403);
    await assert.rejects(sendWhatIsSoldToVendors({ ...body, requestKey: undefined }, actor, harness.dependencies), error => error.code === 'IDEMPOTENCY_KEY_REQUIRED');
});

/* ─── W4-06: capacity preview and piece-level send failures ─────────── */

const capacityActor = { account_type: 'admin', sub: 1, role: 'super_admin', full_name: 'Capacity Fixture' };
const emptyResult = { rows: [], rowCount: 0 };
const istDay = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);

/* The capacity service's reads for branch 1: one reviewed PJWS scope (id 10,
   slab 12 of norm product 11) with verified stock, and `incoming` outstanding
   pcs from other orders. Only the replacement codes listed in `mappedCodes`
   have a reviewed norm-product mapping for their vendor. */
/* namedNormProducts: the active PCS norm products the name match reads
   ({ id, name, main_category }). A mapping the name match inserts is kept in
   autoMapped and read back like a reviewed one. */
const capacityReads = ({ mappedCodes, norm = 10, stock = 7, incoming = 1, namedNormProducts = [], autoMapped = [] }) => {
    const asOf = new Date(Date.now() - 1000);
    const scope = {
        id: 10, branch_id: 1, norm_product_id: 11, norm_slab_id: 12, measurement_basis: 'net_weight_g', state: 'active',
        min_weight: 0, max_weight: 50, upper_inclusive: true, norm_pcs: norm,
        stock_product_column: 'Product', stock_product_value: 'BANGLE', stock_measurement_column: 'NW', stock_category_value: 'pjws',
        stock_state: 'complete', stock_pcs: stock, stock_source_reference: 'isolated-test', stock_snapshot_fingerprint: 'fixture',
        stock_snapshot_date: istDay(asOf), stock_as_of: asOf.toISOString(),
        stock_valid_until: new Date(Date.now() + 3_600_000).toISOString(),
    };
    return (sql, params = []) => {
        const result = (rows) => ({ rows, rowCount: rows.length });
        /* The order-branch roster read. It now also reads core.branches.sells
           (a warehouse is uncapped); BR1 is a selling showroom, so sells: true
           keeps every capacity check below in force. */
        if (/FROM core\.v_active_branches\b[\s\S]*?\bWHERE\b/.test(sql)) return result([{ id: Number(params[0]), code: 'BR1', active_since: '2020-01-01', sells: true }]);
        if (/^SELECT vendor_id,replacement_product_code FROM inventory\.vendor_product_norm_mappings/.test(sql.trim())) {
            const [vendorIds, codes] = params;
            return result([...mappedCodes, ...autoMapped]
                .filter(({ vendorId, code }) => vendorIds.map(Number).includes(vendorId) && codes.includes(code))
                .map(({ vendorId, code }) => ({ vendor_id: vendorId, replacement_product_code: code })));
        }
        if (/FROM inventory\.stock_norm_products\s+WHERE is_active=TRUE/.test(sql)) {
            return result(namedNormProducts.filter((product) => params[0].includes(String(product.name).trim().toUpperCase())));
        }
        if (/^INSERT INTO inventory\.vendor_product_norm_mappings/.test(sql.trim())) {
            const [vendorId, code, normProductId, reviewedByType, reviewedById, reason] = params;
            autoMapped.push({ vendorId: Number(vendorId), code });
            return result([{ id: 300 + autoMapped.length, vendor_id: vendorId, vendor_product_id: null, replacement_product_code: code,
                norm_product_id: normProductId, is_active: true, reviewed_by_type: reviewedByType, reviewed_by_id: reviewedById, review_reason: reason }]);
        }
        if (/^INSERT INTO audit\.stock_order_events/.test(sql.trim())) return result([]);
        if (/FROM inventory\.vendor_product_norm_mappings m/.test(sql)) {
            const [vendorIds, , codes] = params;
            return result([...mappedCodes, ...autoMapped]
                .filter(({ vendorId, code }) => vendorIds.map(Number).includes(vendorId) && codes.includes(code))
                .map(({ vendorId, code }, index) => ({
                    id: 90 + index, vendor_id: vendorId, vendor_product_id: null, replacement_product_code: code,
                    norm_product_id: 11, main_category: 'pjws', norm_type: 'product', norm_product_active: true, is_active: true,
                })));
        }
        if (/MAX\(max_weight\) OVER/.test(sql)) return result([{ id: 12, product_id: 11, min_weight: 0, max_weight: 50, top_weight: 50 }]);
        if (/SELECT s\.\*,v\.norm_pcs/.test(sql)) return result([scope]);
        if (/AS unresolved_scopes/.test(sql)) return result([{ unresolved_scopes: [] }]);
        if (/AS unresolved\b/.test(sql)) return result([{ unresolved: false }]);
        if (/SUM\(committed_pcs-cancelled_pcs-reflected_pcs\)/.test(sql)) return result(incoming ? [{ scope_id: 10, pcs: incoming }] : []);
        if (/SELECT s\.\* FROM inventory\.order_capacity_scopes s WHERE s\.branch_id/.test(sql)) return result([scope]);
        return undefined;
    };
};

/* Owner decision 4-Oct-2026 (OWNER_DECISIONS batch 25): a What Is Sold order is
   not limited by the norm. A piece whose design has no norm mapping is sent,
   and the send reads no norm, scope, mapping or commitment. */
test('a send goes through for a piece with no norm mapping: a What Is Sold order is not limited by the norm', async () => {
    const rows = [resolvedRow('TAG1'), resolvedRow('TAG2')];
    const reads = capacityReads({ mappedCodes: [{ vendorId: 7, code: 'VC-TAG1' }] });
    const insertedLines = [];
    const normReads = [];
    const events = [];
    const harness = createSendHarness({ rows });
    const client = await harness.dependencies.connect();
    client.query = async (sql, params = []) => {
        const text = String(sql);
        harness.commands.push(text.trim().split(/\s+/).slice(0, 2).join(' ').toUpperCase());
        if (/^(BEGIN|COMMIT|ROLLBACK|LOCK TABLE)\b/.test(text.trim())) return emptyResult;
        if (/^INSERT INTO audit\.stock_order_events/.test(text.trim())) {
            events.push({ event: params[0], after: JSON.parse(params[7]) });
            return emptyResult;
        }
        if (/inventory\.(order_capacity_scopes|order_commitments|vendor_product_norm_mappings|stock_norm_)/.test(text)
            && !/SELECT oi\.\*,c\.id AS commitment_id/.test(text)) normReads.push(text.trim().slice(0, 90));
        const capacity = reads(text, params);
        if (capacity) return capacity;
        if (/pg_advisory_xact_lock/.test(text)) return { rows: [{}], rowCount: 1 };
        if (text.includes("o.order_type = 'replacement'")) return emptyResult;
        if (/FROM core\.branches/.test(text)) return { rows: [{ id: 1 }], rowCount: 1 };
        if (/FROM vendors\.accounts/.test(text)) return { rows: [{ id: 7, vendor_name: 'Portal Vendor 7', is_active: true }], rowCount: 1 };
        if (text.includes('MAX((SUBSTRING(order_no')) return { rows: [{ c: 0 }], rowCount: 1 };
        if (/INSERT INTO vendors\.orders/.test(text)) {
            return { rows: [{ id: 501, order_no: params[0], vendor_id: 7, branch_id: 1, order_type: 'replacement', status: 'sent_to_vendor' }], rowCount: 1 };
        }
        if (/INSERT INTO vendors\.order_items/.test(text)) {
            const line = {
                id: 900 + insertedLines.length, order_id: params[0], product_id: null, source_line_key: params[1], quantity: params[2],
                snapshot_name: params[3], snapshot_vendor_tag_id: params[4], snapshot_master_category: params[5],
                snapshot_gross_weight: params[6], snapshot_net_weight: params[7], snapshot_diamond_carat: params[8],
            };
            insertedLines.push(line);
            return { rows: [line], rowCount: 1 };
        }
        if (/SELECT oi\.\*,c\.id AS commitment_id/.test(text)) {
            return { rows: insertedLines.map((line) => ({ ...line, commitment_id: null })), rowCount: insertedLines.length };
        }
        if (/^INSERT INTO vendors\.order_status_history/.test(text.trim())) return emptyResult;
        throw new Error(`Unexpected SQL: ${text}`);
    };
    harness.dependencies.createOrder = createAndSendReplacementOrderTx;

    const result = await sendWhatIsSoldToVendors({
        items: [sendItem('TAG1'), sendItem('TAG2')],
        vendorInstructions: 'Make the same designs',
    }, capacityActor, harness.dependencies);
    assert.equal(result.orders.length, 1);
    assert.deepEqual(insertedLines.map((line) => line.source_line_key),
        [buildReplacementLine(rows[0]).sourceLineKey, buildReplacementLine(rows[1]).sourceLineKey]);
    assert.deepEqual(normReads, [], 'the send reads no norm, scope, mapping or commitment');
    assert.deepEqual(events, [{ event: 'order_capacity_committed', after: { replacement: true, uncapped: true, branch_id: 1 } }],
        'the uncapped decision is audited; no commitment is written');
    assert.equal(harness.calls.rejections.length, 0);
    assert.ok(harness.commands.includes('COMMIT'));
    assert.equal(harness.calls.insert, 1, 'the pieces were marked ordered');
    assert.equal(harness.calls.notify, 1);
});

test('a scope-level send refusal names every piece of the scope; an order-level refusal names the whole order', () => {
    const rows = [resolvedRow('TAG1'), resolvedRow('TAG2'), resolvedRow('TAG3')];
    const [group] = groupReplacementRows(rows);
    const items = replacementSourceItems(group);
    const [first, second] = group.lines;

    const scopeRefusal = capacityFailure('NORM_CAP_EXCEEDED', 'Only 1 additional pcs can be ordered for this norm scope.', {
        scope_id: 10, norm: 10, stock: 8, commitments: 1, requested: 2, allowance: 1,
        lines: [{ line_id: 71, source_line_key: first.sourceLineKey }, { line_id: 72, source_line_key: second.sourceLineKey }],
    });
    attachReplacementFailureItems(scopeRefusal, items);
    assert.deepEqual(scopeRefusal.details.items.map((item) => item.tagId), ['TAG1', 'TAG2']);
    assert.equal(scopeRefusal.details.allowance, 1, 'capacity facts are kept beside the named pieces');

    const branchRefusal = capacityFailure('BRANCH_NOT_TRADING', 'This branch is registered but has not started trading.', { branch_id: 1 });
    attachReplacementFailureItems(branchRefusal, items);
    assert.deepEqual(branchRefusal.details.items.map((item) => item.tagId), ['TAG1', 'TAG2', 'TAG3']);
    const named = branchRefusal.details.items;
    attachReplacementFailureItems(branchRefusal, new Map());
    assert.equal(branchRefusal.details.items, named, 'attaching is idempotent');

    const uncoded = Object.assign(new Error('Portal vendor account not found.'), { status: 404 });
    assert.equal(attachReplacementFailureItems(uncoded, items).details, undefined, 'only coded capacity decisions are mapped');
});

test('capacity preview input requires the same Ready-row recipients as a send', () => {
    const request = normalizeCapacityPreviewRequest({ items: [sendItem('tag1', 'br1', 'INV-TAG1'), sendItem('TAG1')] }, fixedNow);
    assert.equal(request.items.length, 1);
    assert.equal(request.items[0].expectedPortalVendorId, 7);
    assert.throws(
        () => normalizeCapacityPreviewRequest({ items: [{ ...sendItem('TAG1'), expectedPortalVendorId: undefined }] }, fixedNow),
        (err) => err.status === 400 && err.code === 'INVALID_EXPECTED_PORTAL_VENDOR',
    );
    assert.throws(() => normalizeCapacityPreviewRequest({ items: [] }, fixedNow), (err) => err.code === 'INVALID_ITEMS');
});

const previewRun = async ({ rows, items, reads }) => {
    const statements = [];
    let released = 0;
    const client = {
        query: async (sql, params = []) => {
            const text = String(sql);
            statements.push({ text: text.trim(), params });
            if (/^(BEGIN|COMMIT|ROLLBACK)\b/.test(text.trim())) return emptyResult;
            const answer = reads(text, params);
            if (answer) return answer;
            throw new Error(`Unexpected SQL: ${text}`);
        },
        release: () => { released += 1; },
    };
    const result = await previewWhatIsSoldCapacity({ items }, capacityActor, {
        ensureSchema: async () => {},
        connect: async () => client,
        getSyncFreshness: async () => ({ ready: true }),
        findResolvedEligibleItems: async () => rows,
    });
    return { result, statements, released };
};

test('capacity preview reports norm figures as information, sums one scope across vendor groups and only reads inside a rolled-back snapshot', async () => {
    const blockedRow = { ...resolvedRow('TAG5', { ready: false }), block_reason_code: 'MISSING_VENDOR_PRODUCT_CODE', block_reason: 'Vendor Product Code is missing.' };
    const rows = [
        resolvedRow('TAG1', { vendorId: 7 }), resolvedRow('TAG2', { vendorId: 7 }),
        resolvedRow('TAG3', { vendorId: 8 }), resolvedRow('TAG4', { vendorId: 8 }),
        blockedRow,
    ];
    const items = [
        sendItem('TAG1'), sendItem('TAG2'),
        sendItem('TAG3', 'BR1', 'INV-TAG3', 8), sendItem('TAG4', 'BR1', 'INV-TAG4', 8),
        sendItem('TAG5'),
    ];
    const mappedCodes = [{ vendorId: 7, code: 'VC-TAG1' }, { vendorId: 7, code: 'VC-TAG2' }, { vendorId: 8, code: 'VC-TAG3' }];

    // Norm 10, stock 7, one incoming: allowance 2. Each vendor group fits alone; the batch needs 3.
    const { result, statements, released } = await previewRun({ rows, items, reads: capacityReads({ mappedCodes }) });
    const byTag = new Map(result.items.map((item) => [item.tagId, item]));
    /* Owner decision 4-Oct-2026: the norm never blocks a What Is Sold piece. Only TAG5's
       queue block (no Vendor Product Code) does. */
    assert.equal(result.ready, false);
    assert.equal(result.normLimit, false);
    assert.deepEqual(result.summary, { pieces: 5, ready: 4, blocked: 1 });

    const unmapped = byTag.get('TAG4');
    assert.deepEqual(
        { saleDate: unmapped.saleDate, branchCode: unmapped.branchCode, invoiceNo: unmapped.invoiceNo, tagId: unmapped.tagId },
        { saleDate: '2026-07-19', branchCode: 'BR1', invoiceNo: 'INV-TAG4', tagId: 'TAG4' },
    );
    assert.equal(unmapped.code, null);
    assert.equal(unmapped.ready, true, 'a piece with no norm mapping is still sent');
    assert.equal(unmapped.normCode, 'PRODUCT_MAPPING_MISSING');
    assert.match(unmapped.normMessage, /reviewed norm-product mapping/);
    for (const key of ['norm', 'stock', 'commitments', 'requested', 'allowance']) {
        assert.equal(unmapped[key], null, `an unmapped piece has no ${key}; it is never shown as zero`);
    }

    for (const tag of ['TAG1', 'TAG2', 'TAG3']) {
        const item = byTag.get(tag);
        assert.equal(item.ready, true, tag);
        assert.equal(item.code, null, tag);
        assert.equal(item.normCode, 'NORM_CAP_EXCEEDED', `${tag}: over the norm is information, never a block`);
        assert.equal(item.requested, 3, `${tag}: requested is the same-scope sum across both vendor groups`);
        assert.deepEqual([item.norm, item.stock, item.commitments, item.allowance, item.scopeId], [10, 7, 1, 2, 10]);
    }
    assert.equal(byTag.get('TAG5').ready, false);
    assert.equal(byTag.get('TAG5').code, 'MISSING_VENDOR_PRODUCT_CODE');
    assert.equal(byTag.get('TAG5').message, 'Vendor Product Code is missing.');
    assert.deepEqual(result.scopes.map(({ scopeId, requested, allowance, normCode }) => ({ scopeId, requested, allowance, normCode })),
        [{ scopeId: 10, requested: 3, allowance: 2, normCode: 'NORM_CAP_EXCEEDED' }]);

    /* Not READ ONLY: the preview may map a design code by name (owner
       decision 4-Oct-2026). TAG4's name has no norm product here, so nothing
       is written, and the transaction is rolled back regardless. */
    assert.equal(statements[0].text, 'BEGIN ISOLATION LEVEL REPEATABLE READ');
    assert.equal(statements.at(-1).text, 'ROLLBACK');
    assert.equal(statements.some(({ text }) => text === 'COMMIT'), false);
    assert.equal(released, 1);
    const writesOrLocks = statements.filter(({ text }) => /\b(INSERT|UPDATE|DELETE|FOR UPDATE|FOR SHARE|pg_advisory|LOCK TABLE)\b/i.test(text));
    assert.deepEqual(writesOrLocks, [], 'the preview neither writes nor takes the capacity gate or a lock');
    assert.equal(statements.some(({ params }) => params.length === 1 && Number(params[0]) === -1), false,
        'the unsaved preview lines are answered in memory, never read from vendors.order_items');

    // Norm 20: allowance 12. The same three pieces are within the allowance, still summed.
    const roomy = await previewRun({
        rows: rows.slice(0, 3),
        items: items.slice(0, 3),
        reads: capacityReads({ mappedCodes, norm: 20 }),
    });
    assert.equal(roomy.result.ready, true);
    assert.deepEqual(roomy.result.summary, { pieces: 3, ready: 3, blocked: 0 });
    for (const item of roomy.result.items) {
        assert.equal(item.code, null);
        assert.equal(item.normCode, null);
        assert.equal(item.requested, 3);
        assert.equal(item.allowance, 12);
    }
});

test('capacity preview reports the sync gate for the batch and still rolls back', async () => {
    let statements = [];
    const client = { query: async (sql) => { statements.push(String(sql).trim()); return emptyResult; }, release: () => {} };
    await assert.rejects(
        () => previewWhatIsSoldCapacity({ items: [sendItem('TAG1')] }, capacityActor, {
            ensureSchema: async () => {},
            connect: async () => client,
            getSyncFreshness: async () => ({ ready: false, missingMonths: [{ monthKey: '2026-07' }] }),
            findResolvedEligibleItems: async () => { throw new Error('eligibility must not be read before the sync gate'); },
        }),
        (err) => err.status === 409 && err.code === 'SYNC_NOT_READY',
    );
    assert.deepEqual(statements, ['BEGIN ISOLATION LEVEL REPEATABLE READ', 'ROLLBACK']);
});

/* Owner decision 4-Oct-2026: a design code with no norm mapping is mapped by
   name to the active PCS norm product of the piece's category. A preview
   maps inside its rolled-back transaction; only a send keeps the mapping. */
test('capacity preview maps a design code by name inside its rolled-back transaction', async () => {
    const rows = [resolvedRow('TAG1'), resolvedRow('TAG2')];
    const items = [sendItem('TAG1'), sendItem('TAG2')];
    const autoMapped = [];
    const reads = capacityReads({
        mappedCodes: [{ vendorId: 7, code: 'VC-TAG1' }], norm: 20, autoMapped,
        namedNormProducts: [{ id: 11, name: 'Bangle', main_category: 'PJWS' }, { id: 31, name: 'BANGLE', main_category: 'gold-plain' }],
    });
    const { result, statements, released } = await previewRun({ rows, items, reads });
    assert.equal(result.ready, true, JSON.stringify(result.items));
    assert.deepEqual(result.items.map((item) => [item.tagId, item.code, item.requested]), [['TAG1', null, 2], ['TAG2', null, 2]]);
    assert.deepEqual(autoMapped, [{ vendorId: 7, code: 'VC-TAG2' }], 'only the code with no mapping row is mapped, once');
    const insert = statements.find((statement) => /^INSERT INTO inventory\.vendor_product_norm_mappings/.test(statement.text));
    assert.deepEqual(insert.params, [7, 'VC-TAG2', 11, 'admin', capacityActor.sub, AUTO_MAPPING_REASON],
        'the norm product of the piece category (pjws), not the gold-plain one of the same name');
    assert.ok(statements.some((statement) => /^INSERT INTO audit\.stock_order_events/.test(statement.text)), 'the mapping is audited');
    assert.equal(statements[0].text, 'BEGIN ISOLATION LEVEL REPEATABLE READ');
    assert.equal(statements.at(-1).text, 'ROLLBACK', 'the preview rolls the mapping back');
    assert.equal(released, 1);
});

test('the name match leaves a code alone when it has a mapping row, and maps nothing for a name with no norm product', async () => {
    const autoMapped = [];
    const statements = [];
    const reads = capacityReads({ mappedCodes: [{ vendorId: 7, code: 'VC-TAG1' }], autoMapped, namedNormProducts: [] });
    const client = { query: async (sql, params = []) => { statements.push(String(sql).trim()); return reads(String(sql), params); } };
    const groups = groupReplacementRows([resolvedRow('TAG1'), resolvedRow('TAG2')]);
    assert.deepEqual(await autoMapReplacementCodesTx(client, groups, capacityActor), []);
    assert.deepEqual(autoMapped, []);
    assert.equal(statements.filter((statement) => /^INSERT/.test(statement)).length, 0);
    /* No reviewer to record: nothing is read or written. */
    statements.length = 0;
    assert.deepEqual(await autoMapReplacementCodesTx(client, groups, { account_type: 'admin' }), []);
    assert.deepEqual(statements, []);
});

/* The row enforceOrderCapacityTx reads for a staged replacement line: the
   vendors.order_items shape of a line never inserted (U174). */
const PREVIEW_LINE_ROW_KEYS = ['cancelled_pcs', 'commitment_id', 'commitment_scope_id', 'committed_pcs', 'id', 'order_id', 'product_id',
    'quantity', 'reflected_pcs', 'snapshot_diamond_carat', 'snapshot_gross_weight', 'snapshot_master_category', 'snapshot_name',
    'snapshot_net_weight', 'snapshot_primary_photo', 'snapshot_vendor_tag_id', 'source_line_key'];
const assertPreviewLineRows = (rows) => {
    assert.ok(Array.isArray(rows) && rows.length > 0, 'the staged lines reach the capacity check as options.lines');
    for (const row of rows) {
        assert.deepEqual(Object.keys(row).sort(), PREVIEW_LINE_ROW_KEYS);
        assert.equal(row.order_id, -1, 'a preview line belongs to no real order');
        assert.equal(row.id, null);
        assert.equal(row.commitment_id, null, 'a staged line holds no commitment');
        assert.match(row.source_line_key, /^[A-Z]$/);
        assert.equal(row.snapshot_vendor_tag_id, `VC-${row.source_line_key}`);
    }
};
/* What enforceOrderCapacityTx returns: one result per scope, naming its lines. */
const scopeResult = (scopeId, rows, extra = {}) => ({ scope_id: scopeId, norm: 10, stock: 0, commitments: 0, requested: rows.length,
    allowance: 10, over_norm: 0, ...extra,
    lines: rows.map((row) => ({ line_id: null, product_id: null, vendor_product_code: row.snapshot_vendor_tag_id,
        source_line_key: row.source_line_key, quantity: row.quantity, committed: false })) });

test('replacement capacity preview checks each group once, without the gate, and fails loudly if lines cannot be staged', async () => {
    const calls = [];
    const client = { query: async () => { throw new Error('the fake capacity check performs no other read'); } };
    const enforce = async (passedClient, options) => {
        calls.push(options);
        assert.equal(passedClient, client, 'the caller\'s snapshot client is passed unchanged; no staged-lines wrapper');
        assertPreviewLineRows(options.lines);
        return [scopeResult(10, options.lines)];
    };
    const line = (key) => ({ sourceLineKey: key, vendorProductCode: `VC-${key}`, productName: 'BANGLE', category: 'pjws', grossWeight: 12, netWeight: 10, diamondCarat: null, quantity: 1 });
    const preview = await previewReplacementOrderCapacityTx(client, {
        groups: [{ vendorId: 7, branchId: 1, lines: [line('A'), line('B')] }, { vendorId: 8, branchId: 1, lines: [line('C'), { ...line('D'), grossWeight: 0 }] }],
        actor: capacityActor,
    }, { enforce });
    assert.equal(calls.length, 2, 'one capacity check per group');
    for (const options of calls) {
        assert.equal(options.lock, false);
        assert.equal(options.newSubmission, true);
        assert.equal(options.commit, undefined);
        assert.equal(options.order.order_type, 'replacement');
        assert.equal(options.order.id, -1);
    }
    assert.deepEqual(calls.map((options) => options.lines.map((row) => row.source_line_key)), [['A', 'B'], ['C']],
        'the malformed line D is never staged');
    const byKey = new Map(preview.lines.map((entry) => [entry.sourceLineKey, entry]));
    assert.equal(byKey.get('A').requested, 3);
    assert.equal(byKey.get('C').ready, true);
    assert.equal(byKey.get('D').code, 'INVALID_REPLACEMENT_LINE', 'a malformed line is named without hiding the others');
    assert.equal(byKey.get('D').requested, null);
    assert.equal(preview.ready, false);

    await assert.rejects(
        () => previewReplacementOrderCapacityTx(client, { groups: [{ vendorId: 7, branchId: 1, lines: [line('A')] }], actor: capacityActor },
            { enforce: async () => { throw capacityFailure('ORDER_EMPTY', 'An empty order cannot be submitted.', { order_id: -1 }); } }),
        /could not stage its replacement lines/,
    );
    /* A piece no result covers was never checked: the preview fails loudly. */
    await assert.rejects(
        () => previewReplacementOrderCapacityTx(client, { groups: [{ vendorId: 7, branchId: 1, lines: [line('A'), line('B')] }], actor: capacityActor },
            { enforce: async (_client, options) => [scopeResult(10, options.lines.slice(0, 1))] }),
        /did not report replacement line "B"/,
    );
});

/* The norm never blocks a What Is Sold piece (owner decision 4-Oct-2026), but the
   send still refuses a showroom that is not trading or not in the roster: the
   preview must say so, or Send would be offered for a send that fails. */
test('a showroom refusal still blocks a replacement line in the preview; a norm refusal never does', async () => {
    const client = { query: async () => { throw new Error('the fake capacity check performs no other read'); } };
    const line = (key) => ({ sourceLineKey: key, vendorProductCode: `VC-${key}`, productName: 'BANGLE', category: 'pjws', grossWeight: 12, netWeight: 10, diamondCarat: null, quantity: 1 });
    for (const code of ['BRANCH_NOT_TRADING', 'BRANCH_UNMAPPED']) {
        const preview = await previewReplacementOrderCapacityTx(client, { groups: [{ vendorId: 7, branchId: 1, lines: [line('A')] }], actor: capacityActor },
            { enforce: async () => { throw capacityFailure(code, 'The showroom cannot order.', { branch_id: 1 }); } });
        assert.equal(preview.ready, false, code);
        assert.deepEqual([preview.lines[0].ready, preview.lines[0].code, preview.lines[0].message, preview.lines[0].normCode],
            [false, code, 'The showroom cannot order.', null], code);
    }
    const over = await previewReplacementOrderCapacityTx(client, { groups: [{ vendorId: 7, branchId: 1, lines: [line('A')] }], actor: capacityActor },
        { enforce: async () => { throw capacityFailure('NORM_ZERO', 'The norm is zero.', { scope_id: 10, norm: 0, stock: 3, commitments: 0, allowance: 0 }); } });
    assert.equal(over.ready, true);
    assert.deepEqual([over.lines[0].ready, over.lines[0].code, over.lines[0].normCode, over.lines[0].norm, over.lines[0].stock], [true, null, 'NORM_ZERO', 0, 3]);
});

test('replacement capacity preview maps a multi-scope group from one check, and falls back per piece only for a capacity refusal', async () => {
    const client = { query: async () => { throw new Error('the fake capacity check performs no other read'); } };
    const line = (key, quantity = 1) => ({ sourceLineKey: key, vendorProductCode: `VC-${key}`, productName: 'BANGLE', category: 'pjws', grossWeight: 12, netWeight: 10, diamondCarat: null, quantity });

    /* Two scopes in one group: one check, each piece recorded against its own scope. */
    const calls = [];
    const split = await previewReplacementOrderCapacityTx(client, {
        groups: [{ vendorId: 7, branchId: 1, lines: [line('A'), line('B', 2), line('C')] }], actor: capacityActor,
    }, { enforce: async (_client, options) => {
        calls.push(options.lines.map((row) => row.source_line_key));
        assertPreviewLineRows(options.lines);
        const rows = options.lines;
        return [scopeResult(10, rows.filter((row) => row.source_line_key !== 'B')), scopeResult(20, rows.filter((row) => row.source_line_key === 'B'), { norm: 5 })];
    } });
    assert.deepEqual(calls, [['A', 'B', 'C']], 'a multi-scope group is one check, not one per piece');
    const byKey = new Map(split.lines.map((entry) => [entry.sourceLineKey, entry]));
    assert.deepEqual(['A', 'B', 'C'].map((key) => byKey.get(key).scopeId), [10, 20, 10]);
    assert.equal(byKey.get('A').requested, 2, 'scope 10 sums A and C');
    assert.equal(byKey.get('B').requested, 2, 'scope 20 holds B alone');
    assert.equal(byKey.get('B').norm, 5);
    assert.equal(split.ready, true);

    /* A capacity refusal of the whole group: each piece is checked alone, so the
       refused piece never hides the others. */
    const perPiece = [];
    const refused = await previewReplacementOrderCapacityTx(client, {
        groups: [{ vendorId: 7, branchId: 1, lines: [line('A'), line('B'), line('C')] }], actor: capacityActor,
    }, { enforce: async (_client, options) => {
        const keys = options.lines.map((row) => row.source_line_key);
        perPiece.push(keys);
        if (keys.length > 1 || keys[0] === 'B') {
            throw capacityFailure('CAPACITY_SCOPE_NOT_REVIEWED', 'This branch and norm slab need a reviewed stock-source scope.', { source_line_key: 'B' });
        }
        return [scopeResult(keys[0] === 'A' ? 10 : 30, options.lines)];
    } });
    assert.deepEqual(perPiece, [['A', 'B', 'C'], ['A'], ['B'], ['C']]);
    const refusedByKey = new Map(refused.lines.map((entry) => [entry.sourceLineKey, entry]));
    /* Owner decision 4-Oct-2026: a capacity refusal is information, never a block. */
    assert.equal(refusedByKey.get('B').normCode, 'CAPACITY_SCOPE_NOT_REVIEWED');
    assert.equal(refusedByKey.get('B').code, null);
    assert.equal(refusedByKey.get('B').ready, true);
    assert.equal(refusedByKey.get('A').normCode, null, 'A keeps its own figures');
    assert.equal(refusedByKey.get('C').normCode, null, 'C keeps its own figures');
    assert.equal(refused.ready, true);
    assert.equal(refused.normLimit, false);

    /* Anything that is not a capacity decision is never swallowed by the fallback. */
    await assert.rejects(
        () => previewReplacementOrderCapacityTx(client, { groups: [{ vendorId: 7, branchId: 1, lines: [line('A')] }], actor: capacityActor },
            { enforce: async () => { throw new Error('database unavailable'); } }),
        /database unavailable/,
    );
});

test('What Is Sold branch joins resolve recorded sales and snapshots, never the active roster', () => {
    const filters = {
        from: '2026-07-19', to: '2026-07-19', category: null, branch: null,
        vendor: null, q: '', status: 'open', sortBy: 'vendor', page: 1, perPage: PAGINATION_PAGE_SIZE,
    };
    for (const text of [buildWhatIsSoldRowsQuery(filters).text, buildWhatIsSoldMetadataQuery(filters).text]) {
        const joins = text.match(/JOIN core\.branches\b/g) || [];
        const historical = text.match(/-- HISTORICAL:[^\n]*\n\s*LEFT JOIN core\.branches\b/g) || [];
        assert.ok(joins.length > 0);
        assert.equal(historical.length, joins.length, 'every core.branches join is classified HISTORICAL');
    }
});

test('capacity preview is a replenishment-only POST that forwards piece details', async () => {
    const routes = await readFile(new URL('../src/routes/sales.routes.js', import.meta.url), 'utf8');
    const controller = await readFile(new URL('../src/controllers/whatIsSold.controller.js', import.meta.url), 'utf8');
    assert.match(routes, /router\.post\('\/what-is-sold\/capacity-preview',\s*allowReplenishment,\s*whatIsSold\.capacityPreview\)/);
    assert.match(controller, /export const capacityPreview[\s\S]*previewWhatIsSoldCapacity\(req\.body, req\.user\)/);
    assert.match(controller, /if \(err\?\.details\) body\.details = err\.details;/);
});
