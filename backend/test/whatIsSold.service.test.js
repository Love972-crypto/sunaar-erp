import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
    buildReplacementLine,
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
    normalizeSendToVendorRequest,
    normalizeVendorMappingRequest,
    normalizeWhatIsSoldFilters,
    sendWhatIsSoldToVendors,
} from '../src/services/whatIsSold.service.js';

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
    assert.equal(filters.perPage, 15);
    assert.equal(normalizeWhatIsSoldFilters({ perPage: 500 }, fixedNow).perPage, 15);
    assert.equal(normalizeWhatIsSoldFilters({ perPage: 10 }, fixedNow).perPage, 15);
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
    assert.equal(isPortalOrderReopenable('rejected_by_vendor'), true);
    assert.equal(isPortalOrderReopenable('cancelled_by_manager'), true);
    assert.equal(isPortalOrderReopenable('sent_to_vendor'), false);
    assert.equal(isPortalOrderReopenable('confirmed_by_vendor'), false);
    assert.equal(isPortalOrderReopenable('completed'), false);
});

test('list query resolves explicit vendor mapping, live portal status, and open queue state', () => {
    const query = buildWhatIsSoldRowsQuery({
        from: '2026-07-19', to: '2026-07-19', category: null, branch: null,
        vendor: null, q: '', status: 'open', sortBy: 'vendor', page: 1, perPage: 15,
    });
    assert.match(query.text, /vendors\.source_vendor_mappings/);
    assert.match(query.text, /LEFT JOIN vendors\.orders portal_order/);
    assert.match(query.text, /AS suggested_portal_vendor_id/);
    assert.match(query.text, /AS suggested_portal_vendor_name/);
    assert.match(query.text, /Confirm and save the suggested portal vendor mapping before sending/);
    assert.doesNotMatch(query.text, /THEN 'exact_name'/);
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

test('an exact active portal account is only a mapping suggestion, never a send recipient', () => {
    const row = mapWhatIsSoldRow({
        source_sale_date: '2026-07-19', branch_code: 'BR1', invoice_no: 'INV1', tag_id: 'TAG1',
        workflow_status: 'pending', queue_status: 'blocked', ready_to_send: false,
        block_reason_code: 'VENDOR_NOT_MAPPED',
        portal_vendor_id: null, portal_vendor_name: null, mapping_source: null,
        suggested_portal_vendor_id: 17, suggested_portal_vendor_name: 'Exact Vendor Account',
        current_eligible: true,
    });
    assert.equal(row.portalVendorId, null);
    assert.equal(row.portalVendorName, '');
    assert.equal(row.mappingSource, null);
    assert.equal(row.suggestedPortalVendorId, 17);
    assert.equal(row.suggestedPortalVendorName, 'Exact Vendor Account');
    assert.equal(row.readyToSend, false);
    assert.equal(row.blockReasonCode, 'VENDOR_NOT_MAPPED');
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
            ready: 1, blocked: 0, sent: 1, confirmed: 0, rejected: 0,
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
    assert.deepEqual(workbook.SheetNames, ['Summary', 'Sold Pieces', 'By Showroom', 'By Vendor']);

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
    const calls = { create: [], insert: 0, insertRequest: null, notify: 0 };
    return {
        commands,
        calls,
        dependencies: {
            ensureSchema: async () => {},
            connect: async () => client,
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
    assert.match(harness.commands[1], /INVENTORY\.NORM_ORDER_ADMISSION/);
    assert.equal(harness.commands[2], 'LOCK TABLE');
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
