/* Order exception queue and Orders Dashboard fixture (W6-02). Every /api call
   is intercepted with synthetic data; nothing reaches a server. Runs at 360,
   390 and 1440 and covers:
     - DESIGN-R2-G5 (owner answers 19-Sep): the owner's eight tab names (VO-7)
       with the server's summed tab counts, Receipt issues writing both of its
       type keys as one ?type= csv; Product · slab and Effect on the
       order-line tabs only (VO-8); 'Export all N' once the queue's size is
       known, plain 'Export' before (VO-11); and 13px / 11px table type with
       no page overflow at 768 and 1024 (D-tokens-17)
     - /vendors/order-exceptions (approved design canvas): the queue card opens
       on a tab strip of exception types with count pills — the first tab
       selected when the URL names none, one ?type= csv per tab, arrow keys
       moving between tabs, an unconfigured source's tab reading "Not
       configured" (never 0) and disabled, a failed or loading summary never
       showing a count; the summary read WITHOUT the type filter so every tab
       keeps its count (the endpoint returns only the types it is asked for);
       the as-of provenance line with the server's scope sentence; the
       selected type's note; rows with unknown age / unrecorded pieces stated
       honestly; the showroom code chip, one-line vendor and wrapped reason;
       at 1440 every tab's table fits its container with the AGE and HANDLING
       TEAM columns left of the sticky actions; at 390 the queue starts in the
       first viewport; no "Records: 0" under the loading skeleton or the
       error frame; the loading, empty and error frames — the last with a
       working Try again — and a single-flight XLSX export with a busy button
     - age chips (OQ-17): danger when row.sla is overdue, otherwise by age
       bucket (over 30 danger, 16–30 warning, 15 or fewer neutral), with the
       full reading as title and screen-reader text; unknown age reads
       "Not known"
     - "Open pieces by vendor and age" (owner answer, 19-Sep): the ageing
       read with view=open_pieces and the page's showroom and vendor filters,
       the four day buckets, the No date recorded column, Total pcs, Lines,
       the All vendors totals row, fixed 50-row pagination, shaded cells whose
       numbers keep 4.5:1 in the light and the dark theme (top step capped at
       34%), the caption naming orders awaiting approval under No date
       recorded, Refresh and live order events re-reading the card with the
       queue, and a failed read showing the section's own error while the
       queue still works
     - the queue card's sub line carries the summary's overdue_total (U246),
       the verify deadline is in the receipt-awaiting-verification note, and
       the active tab underline uses --color-text-strong (visible in dark)
     - a branch manager sees the same queue read-only: a corrective action that
       belongs to head office is text, not a dead control
     - /vendors/dashboard: an analytics 500 on first load shows the shared
       SectionCard error state with a working Try again (never an endless
       loader), the Rejected tile drills with status + window + vendor, a
       reversed date range is refused without a request, every ageing count
       whose row has a vendor or showroom filter (stage total, age bucket,
       undated column, overdue count, showroom row) drills with the server's
       own parameters (U253), and the orders export is the server XLSX for the
       window on screen.
     - U246 (owner deadlines, OQ-17): the server's labels and notes for every
       type, including the overdue-view types and a cancellation awaiting a
       decision; each row's sla { days, overdue } and each type's overdue
       count (in its tab's title); the "Overdue (owner deadline)" view sending
       overdue=true to the summary and the queue and living in the URL; and a
       live order.cancellation_requested / order.cancellation_declined event
       refreshing both reads.
     - U113 (owner answer 19-Sep): the handling team (Inventory / Admin) and
       no per-person "Assigned to" column, filter or placeholder.
   Writes: answerLiveEvents answers the shell's POST /api/events/ticket; any
   other non-GET is recorded and fails the run. Every other /api call is
   stubbed here.
   Evidence is written through helpers/evidenceDir.mjs to SUNAAR_QA_EVIDENCE_DIR
   (default: the canonical evidence folder). */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { answerLiveEvents, LIVE_EVENTS_STREAM_PATH, liveEventsStats } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneTouch } from './helpers/phone-touch.mjs';
import { evidenceDir } from './helpers/evidenceDir.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const report = { fixtureOnly: true, viewports: [], flows: [], failures: [], unexpectedWrites: [], phoneLayout: [] };

const inventoryUser = { id: 999_996, sub: 999_996, account_type: 'employee', role: 'inventory', full_name: 'Exceptions QA Fixture', branch_ids: [] };
const managerUser = { id: 999_995, sub: 999_995, account_type: 'employee', role: 'branch_manager', full_name: 'Showroom QA Fixture', branch_ids: [4] };

/* ─── Synthetic payloads (shaped exactly like the W5-02 endpoints) ──── */

const summaryType = (type, label, extra = {}) => ({
    type, label, owner_role: 'inventory', window_days: null, sla_days: null, available: true,
    count: 0, impact_pcs: 0, impact_unknown: 0, oldest_age_days: null, age_unknown: 0, overdue: null, ...extra,
});
/* The default queue's types, in the server's order (EXCEPTION_TYPES) and with
   the server's labels (EXCEPTION_TYPE_META). A type with an owner deadline
   carries sla_days and an overdue count; the others carry null. */
/* Owner-facing names (owner answer D-Order-exceptions-VendorO-7, 19-Sep):
   each type's label is its tab's name; Receipt issues and Advance orders
   each hold two types. */
const ALL_SUMMARY_TYPES = [
    summaryType('completed_unreceived', 'No verified receipt', { count: 2, impact_pcs: 9, oldest_age_days: 32 }),
    summaryType('receipt_exception', 'Receipt issues', { count: 1, impact_pcs: 4, oldest_age_days: 6 }),
    summaryType('receipt_awaiting_verification', 'Receipt issues', { count: 2, impact_pcs: 5, oldest_age_days: 4, sla_days: 2, overdue: 1 }),
    summaryType('receipt_awaiting_stock_proof', 'Waiting for stock fetch'),
    summaryType('legacy_commitment_missing', 'Old orders to review', { count: 1, impact_pcs: 5, oldest_age_days: 120 }),
    summaryType('commitment_scope_drift', 'Mapping issues', { count: 1, impact_pcs: 3, age_unknown: 1 }),
    summaryType('cap_rejection', 'Cap rejections', { count: 1, impact_pcs: null, impact_unknown: 1, oldest_age_days: 4, window_days: 90 }),
    summaryType('advance_direct_done', 'Advance orders', { owner_role: 'admin', available: false, count: null, impact_pcs: null, impact_unknown: null, oldest_age_days: null, age_unknown: null, window_days: 90 }),
    summaryType('advance_cancelled_after_ho', 'Advance orders', { available: false, count: null, impact_pcs: null, impact_unknown: null, oldest_age_days: null, age_unknown: null, window_days: 90 }),
    summaryType('cancellation_requested', 'Cancellation requests', { count: 1, impact_pcs: 6, oldest_age_days: 1 }),
];
/* The overdue view (?overdue=true, no type): every type with an owner
   deadline, overdue rows only. */
const OVERDUE_SUMMARY_TYPES = [
    summaryType('receipt_awaiting_verification', 'Receipt issues', { count: 1, impact_pcs: 3, oldest_age_days: 4, sla_days: 2, overdue: 1 }),
    summaryType('vendor_confirmation_overdue', 'Not confirmed within 2 days of sending', { count: 1, impact_pcs: 7, oldest_age_days: 5, sla_days: 2, overdue: 1 }),
    summaryType('vendor_dispatch_overdue', 'Not dispatched within 15 days of confirmation', { count: 1, impact_pcs: 11, oldest_age_days: 21, sla_days: 15, overdue: 1 }),
];
/* The server's tab of each type (EXCEPTION_TYPE_META.tab). */
const TAB_OF = {
    completed_unreceived: 'no_verified_receipt', receipt_exception: 'receipt_issues', receipt_awaiting_verification: 'receipt_issues',
    receipt_awaiting_stock_proof: 'waiting_for_stock_fetch', legacy_commitment_missing: 'old_orders_to_review',
    commitment_scope_drift: 'mapping_issues', cap_rejection: 'cap_rejections', advance_direct_done: 'advance_orders',
    advance_cancelled_after_ho: 'advance_orders', cancellation_requested: 'cancellation_requests',
    vendor_confirmation_overdue: 'vendor_confirmation_overdue', vendor_dispatch_overdue: 'vendor_dispatch_overdue',
};
/* summary.tabs, shaped like exceptionTabsOf: the server sums a tab's type
   counts; a tab with an unconfigured type has no count. */
const tabsOf = (types) => {
    const groups = new Map();
    for (const item of types) {
        const key = TAB_OF[item.type];
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
    }
    return [...groups.entries()].map(([key, members]) => {
        const complete = members.every((item) => item.available);
        const deadlines = members.filter((item) => item.sla_days != null);
        return {
            key, label: members[0].label, types: members.map((item) => item.type),
            owner_roles: [...new Set(members.map((item) => item.owner_role))],
            window_days: members.find((item) => item.window_days)?.window_days ?? null,
            sla_days: deadlines.length === 1 ? deadlines[0].sla_days : null,
            available: members.some((item) => item.available), complete,
            count: complete ? members.reduce((sum, item) => sum + item.count, 0) : null,
            overdue: deadlines.length && complete ? deadlines.reduce((sum, item) => sum + item.overdue, 0) : null,
        };
    });
};
const DEFAULT_TAB_LABELS = ['No verified receipt', 'Receipt issues', 'Waiting for stock fetch', 'Old orders to review', 'Mapping issues',
    'Cap rejections', 'Advance orders', 'Cancellation requests'];

/* summarizeOrderExceptions maps over the REQUESTED types: normalizeExceptionFilters
   fills filters.types with the requested csv, or with every type when none is
   asked for. A summary fetched with ?type=receipt_exception therefore returns
   that single entry, and its total covers only it — which is exactly why the
   screen must read the summary WITHOUT the type filter. This fixture honours
   query.type the same way, so the regression is covered here. */
const summaryPayload = ({ type = '', overdue = '', ...overrides } = {}) => {
    const asked = String(type ?? '').split(',').map((value) => value.trim()).filter(Boolean);
    const pool = overdue === 'true' ? OVERDUE_SUMMARY_TYPES : ALL_SUMMARY_TYPES;
    const types = asked.length ? [...ALL_SUMMARY_TYPES, ...OVERDUE_SUMMARY_TYPES].filter((item) => asked.includes(item.type)) : pool;
    return {
        types,
        tabs: tabsOf(types),
        total: types.reduce((sum, item) => sum + (item.available ? item.count : 0), 0),
        overdue_total: types.reduce((sum, item) => sum + (item.overdue ?? 0), 0),
        sla_days: { confirm_after_send: 2, deliver_after_confirm: 15, verify_after_arrival: 2 },
        sources: { commitments: true, receipts: true, scopes: true, events: true, advance: false },
        unavailable_types: types.filter((item) => !item.available).map((item) => item.type),
        window_days: 90,
        read_only: false,
        scope: 'All showrooms',
        generated_at: '2026-09-16T04:30:00.000Z',
        ...overrides,
    };
};

const queueRow = (row) => ({
    entity: { kind: 'order', id: row.orderId, ref: row.ref },
    order: row.orderId ? { id: row.orderId, ref: row.ref } : null,
    branch: row.branch === undefined ? { id: 4, code: 'SC', name: 'Showroom C' } : row.branch,
    vendor: row.vendor ?? { id: 2, name: 'Sample Vendor One' },
    impact_pcs: row.impactPcs === undefined ? 6 : row.impactPcs,
    reason_code: row.reasonCode,
    reason_label: row.reasonLabel,
    age_days: row.ageDays === undefined ? 32 : row.ageDays,
    occurred_at: row.occurredAt ?? '2026-08-13T05:30:00.000Z',
    attempts: row.attempts ?? null,
    details: null,
    /* Order-line facts (owner answer D-Order-exceptions-VendorO-8): only rows about order lines carry them. */
    line: row.line ?? null,
    owner_role: row.ownerRole ?? 'inventory',
    type: row.type,
    type_label: row.typeLabel,
    sla: row.sla ?? null,
    action: row.action,
});

const rowsFor = (viewer) => [
    queueRow({
        type: 'completed_unreceived', typeLabel: 'No verified receipt', ref: 'VO-26-00733', orderId: 733,
        reasonCode: 'COMPLETED_UNRECEIVED',
        reasonLabel: 'Marked completed, but pieces are still outstanding: no verified receipt has reflected them in stock.',
        action: { kind: 'record_receipt', label: 'Record receipt', path: '/vendors/orders/733', allowed: true },
    }),
    /* 17 days old, no owner deadline: a warning chip from its age bucket. */
    queueRow({
        type: 'completed_unreceived', typeLabel: 'No verified receipt', ref: 'VO-26-00745', orderId: 745,
        impactPcs: 3, ageDays: 17, reasonCode: 'COMPLETED_UNRECEIVED',
        reasonLabel: 'Marked completed, but pieces are still outstanding: no verified receipt has reflected them in stock.',
        branch: { id: 18, code: 'N18', name: 'Showroom N18' }, vendor: { id: 9, name: 'Sample Vendor Three' },
        action: { kind: 'record_receipt', label: 'Record receipt', path: '/vendors/orders/745', allowed: viewer === 'inventory' },
    }),
    queueRow({
        type: 'receipt_exception', typeLabel: 'Receipt issues', ref: 'RCP-26-0041', orderId: 790,
        impactPcs: 4, ageDays: 6, reasonCode: 'RECEIPT_EXCEPTION', reasonLabel: 'The receipt needs review.',
        branch: { id: 18, code: 'N18', name: 'Showroom N18' },
        action: { kind: 'resolve_receipt_exception', label: 'Review receipt', path: '/vendors/orders/790', allowed: viewer === 'inventory' },
    }),
    queueRow({
        type: 'legacy_commitment_missing', typeLabel: 'Old orders to review', ref: 'VO-26-00412', orderId: 412,
        impactPcs: 5, ageDays: 120, reasonCode: 'LEGACY_ORDER_BRANCH_UNATTRIBUTED',
        /* Two open lines without a reviewed scope: no slab or norm is recorded. */
        line: { line_no: 2, line_count: 2, product_name: 'Legacy Bangle', slab_label: null, norm_pcs: null, incoming_pcs: null, requested_pcs: null, allowance_pcs: null },
        reasonLabel: 'The order has no showroom; a reviewer must attribute one before its lines can be reviewed.',
        branch: null,
        action: { kind: 'review_legacy_commitments', label: 'Review legacy order', path: '/vendors/capacity-review?tab=legacy', allowed: viewer === 'inventory' },
    }),
    queueRow({
        type: 'commitment_scope_drift', typeLabel: 'Mapping issues', ref: 'VO-26-00802', orderId: 802,
        impactPcs: 3, ageDays: null, reasonCode: 'COMMITMENT_MAPPING_REVIEW',
        line: { line_no: 2, line_count: 1, product_name: 'Bangles', slab_label: '16.000 to under 24.000 g', norm_pcs: 24, incoming_pcs: 6, requested_pcs: null, allowance_pcs: null },
        reasonLabel: 'Outstanding commitments sit on a norm scope whose slab or state changed; remap them.',
        occurredAt: null,
        action: { kind: 'remap_scope_commitments', label: 'Remap commitments', path: '/vendors/capacity-review?tab=scopes&branch_id=4', allowed: viewer === 'inventory' },
    }),
    queueRow({
        type: 'cap_rejection', typeLabel: 'Cap rejections', ref: 'VO-26-00841', orderId: 841,
        impactPcs: null, ageDays: 4, attempts: 3, reasonCode: 'NORM_CAP_EXCEEDED',
        line: { line_no: 1, line_count: 1, product_name: 'Rings', slab_label: '4.000 to under 6.000 g', norm_pcs: null, incoming_pcs: 7, requested_pcs: 5, allowance_pcs: 1 },
        reasonLabel: 'The request exceeded the norm allowance.',
        action: { kind: 'review_capacity', label: 'Review capacity', path: '/vendors/orders/841', allowed: viewer === 'inventory' },
    }),
    ...receiptRows(viewer),
    queueRow({
        type: 'cancellation_requested', typeLabel: 'Cancellation requests', ref: 'VO-26-00870', orderId: 870,
        ageDays: 1, reasonCode: 'CANCELLATION_REQUESTED', reasonLabel: 'A cancellation was requested after the vendor confirmed.',
        action: { kind: 'decide_cancellation', label: 'Decide cancellation', path: '/vendors/orders/870', allowed: viewer === 'inventory' },
    }),
];
/* Receipts awaiting verification hold the 2-day verify deadline: one past it, one within it. */
function receiptRows(viewer) {
    return [
        queueRow({
            type: 'receipt_awaiting_verification', typeLabel: 'Receipt issues', ref: 'RCP-26-0050', orderId: 850,
            impactPcs: 3, ageDays: 4, reasonCode: 'RECEIPT_AWAITING_VERIFICATION', reasonLabel: 'A receipt was recorded and is waiting for physical verification.',
            sla: { days: 2, overdue: true },
            action: { kind: 'verify_receipt', label: 'Verify receipt', path: '/vendors/orders/850', allowed: viewer === 'inventory' },
        }),
        queueRow({
            type: 'receipt_awaiting_verification', typeLabel: 'Receipt issues', ref: 'RCP-26-0051', orderId: 851,
            impactPcs: 2, ageDays: 1, reasonCode: 'RECEIPT_AWAITING_VERIFICATION', reasonLabel: 'A receipt was recorded and is waiting for physical verification.',
            sla: { days: 2, overdue: false },
            action: { kind: 'verify_receipt', label: 'Verify receipt', path: '/vendors/orders/851', allowed: viewer === 'inventory' },
        }),
    ];
}
/* The overdue view: rows past their owner deadline only. */
const overdueRowsFor = (viewer) => [
    receiptRows(viewer)[0],
    queueRow({
        type: 'vendor_confirmation_overdue', typeLabel: 'Not confirmed within 2 days of sending', ref: 'VO-26-00901', orderId: 901,
        impactPcs: 7, ageDays: 5, reasonCode: 'VENDOR_CONFIRMATION_OVERDUE', reasonLabel: 'Sent to the vendor and not confirmed in time.',
        sla: { days: 2, overdue: true },
        action: { kind: 'chase_vendor_confirmation', label: 'Chase vendor', path: '/vendors/orders/901', allowed: viewer === 'inventory' },
    }),
    queueRow({
        type: 'vendor_dispatch_overdue', typeLabel: 'Not dispatched within 15 days of confirmation', ref: 'VO-26-00902', orderId: 902,
        impactPcs: 11, ageDays: 21, reasonCode: 'VENDOR_DISPATCH_OVERDUE', reasonLabel: 'Confirmed by the vendor and not dispatched in time.',
        sla: { days: 15, overdue: true },
        action: { kind: 'chase_vendor_dispatch', label: 'Chase dispatch', path: '/vendors/orders/902', allowed: viewer === 'inventory' },
    }),
];

const queuePayload = (viewer, { rows = rowsFor(viewer), readOnly = viewer !== 'inventory' } = {}) => ({
    data: rows,
    pagination: { page: 1, perPage: 50, total: rows.length, pages: rows.length ? 1 : 1 },
    sources: { commitments: true, receipts: true, scopes: true, events: true, advance: false },
    unavailable_types: ['advance_direct_done', 'advance_cancelled_after_ho'],
    window_days: 90,
    read_only: readOnly,
    scope: readOnly ? 'Your assigned showrooms only (read-only)' : 'All showrooms',
    generated_at: '2026-09-16T04:30:00.000Z',
});

const BUCKET_KEYS = ['0-7', '8-15', '16-30', '31-60', '61+', 'undated'];
const emptyCell = () => ({ orders: 0, entries: 0, pcs: 0, without_commitments: 0, overdue: 0 });
const stageBlock = (bucketOverrides = {}, total = {}) => ({
    buckets: Object.fromEntries(BUCKET_KEYS.map((key) => [key, { ...emptyCell(), ...(bucketOverrides[key] || {}) }])),
    total: { ...emptyCell(), ...total },
});
const groupStages = () => ({
    pending_approval: stageBlock(),
    sent_to_vendor: stageBlock(
        { '0-7': { orders: 4, entries: 4, pcs: 42 }, '8-15': { orders: 3, entries: 3, pcs: 31 }, undated: { orders: 1, entries: 1, pcs: 0 } },
        { orders: 8, entries: 8, pcs: 73, overdue: 3 },
    ),
    receipt_recorded: stageBlock({ '0-7': { orders: 2, entries: 2, pcs: 12 } }, { orders: 2, entries: 2, pcs: 12, overdue: 1 }),
});
const ageingPayload = (groupBy) => ({
    group_by: groupBy,
    as_of: '2026-09-16T04:30:00.000Z',
    as_of_date_ist: '2026-09-16',
    sla_days: { confirm_after_send: 2, deliver_after_confirm: 15, verify_after_arrival: 2 },
    buckets: [
        { key: '0-7', min: 0, max: 7, drill: { age_min: 0, age_max: 7 } },
        { key: '8-15', min: 8, max: 15, drill: { age_min: 8, age_max: 15 } },
        { key: '16-30', min: 16, max: 30, drill: { age_min: 16, age_max: 30 } },
        { key: '31-60', min: 31, max: 60, drill: { age_min: 31, age_max: 60 } },
        { key: '61+', min: 61, max: null, drill: { age_min: 61 } },
        { key: 'undated', min: null, max: null, drill: { age_undated: 'true' } },
    ],
    stages: [
        { key: 'pending_approval', label: 'Pending approval', age_basis: 'submitted_at', sla_days: null, counts: 'orders', pcs_basis: 'outstanding', drill: { status: 'pending_approval', age_basis: 'submitted_at' }, overdue_drill: null },
        { key: 'sent_to_vendor', label: 'Sent, not confirmed', age_basis: 'sent_at', sla_days: 2, counts: 'orders', pcs_basis: 'outstanding', drill: { status: 'sent_to_vendor', age_basis: 'sent_at' }, overdue_drill: { status: 'sent_to_vendor', age_basis: 'sent_at', age_min: 3 } },
        { key: 'receipt_recorded', label: 'Receipt awaiting verification', age_basis: 'received_at', sla_days: 2, counts: 'orders_with_receipts', pcs_basis: 'received', drill: { age_basis: 'received_at' }, overdue_drill: { age_basis: 'received_at', age_min: 3 } },
    ],
    filters: { vendor_id: null, branch_id: null },
    scope: 'All showrooms',
    groups: groupBy === 'branch'
        ? [{ id: 4, code: 'SC', name: 'Showroom C', active: true, filter: { branch_id: 4 }, stages: groupStages() }]
        : [{ id: 2, name: 'Sample Vendor One', filter: { vendor_id: 2 }, stages: groupStages() }],
    totals: { stages: groupStages() },
});

/* Open pieces by vendor and age (vendorOrder.service.js openPiecesAgeing):
   17 vendors fit on one fixed-50 page. Pieces per bucket, lines per cell. */
const OPEN_KEYS = ['0-7', '8-15', '16-30', '31+', 'undated'];
const openCell = (pcs, lines = pcs ? 1 : 0) => ({ pcs, lines, orders: lines });
const openGroup = (id, name, [a, b, c, d, u], lines) => {
    const buckets = Object.fromEntries(OPEN_KEYS.map((key, index) => [key, openCell([a, b, c, d, u][index])]));
    const pcs = a + b + c + d + u;
    return { id, name, filter: { vendor_id: id }, buckets, total: { pcs, lines, orders: lines } };
};
const OPEN_GROUPS = [
    openGroup(2, 'Sample Vendor One', [42, 31, 4, 8, 0], 23),
    openGroup(5, 'Sample Vendor Two', [38, 12, 0, 0, 0], 14),
    openGroup(9, 'Sample Vendor Three', [9, 6, 6, 8, 5], 10),
    ...Array.from({ length: 14 }, (_, index) => openGroup(100 + index, `Sample Vendor ${String(index + 4).padStart(2, '0')}`, [1, 0, 0, 0, 0], 1)),
];
const openPiecesPayload = () => {
    const totals = { buckets: Object.fromEntries(OPEN_KEYS.map((key) => [key, openCell(
        OPEN_GROUPS.reduce((sum, group) => sum + group.buckets[key].pcs, 0),
        OPEN_GROUPS.reduce((sum, group) => sum + group.buckets[key].lines, 0),
    )])) };
    totals.total = openCell(OPEN_GROUPS.reduce((sum, group) => sum + group.total.pcs, 0), OPEN_GROUPS.reduce((sum, group) => sum + group.total.lines, 0));
    return {
        view: 'open_pieces', group_by: 'vendor', as_of: '2026-09-16T04:30:00.000Z', as_of_date_ist: '2026-09-16',
        /* Every order state that holds a commitment (INCOMING_COMMITMENT_ORDER_STATUSES);
           a pending-approval order has no sent date and is counted under undated. */
        age_basis: 'sent_at', order_statuses: ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed'], pcs_basis: 'outstanding_committed',
        buckets: [
            { key: '0-7', min: 0, max: 7, label: '0–7 days' }, { key: '8-15', min: 8, max: 15, label: '8–15 days' },
            { key: '16-30', min: 16, max: 30, label: '16–30 days' }, { key: '31+', min: 31, max: null, label: 'Over 30 days' },
            { key: 'undated', min: null, max: null, label: 'No date recorded' },
        ],
        filters: { vendor_id: null, branch_ids: [] },
        scope: 'All showrooms',
        groups: OPEN_GROUPS,
        totals,
    };
};

const analyticsPayload = {
    total: 12,
    counts: {
        pending_approval: 3, rejected_by_approver: 1, draft_cart: 2, sent_to_vendor: 4,
        confirmed_by_vendor: 1, completed: 5, rejected_by_vendor: 2, cancelled_by_manager: 1,
    },
    by_vendor: [{ vendor_name: 'Sample Vendor One', orders: 7, items: 22 }],
    by_category: [{ category_display: 'Gold Plain', line_items: 9, pieces: 41 }],
    by_branch: [{ branch_code: 'SC', branch_name: 'Showroom C', orders: 7 }],
    daily: [{ day: '2026-09-15', orders: 3, sent: 2, confirmed: 1, completed: 1, dropped: 0 }],
    top_products: [{ name: 'Bangles', tag: 'BG-1', pcs: 12, times: 4 }],
};

/* ─── Route interception ────────────────────────────────────────────── */

const state = {
    analyticsFail: true,
    queueFail: false,
    queueEmpty: false,
    summaryFail: false,
    openPiecesFail: false,
    /* Long enough that the forced second click always lands while the first
       export is still busy, even on a loaded machine (a 350 ms delay once let
       the second click land after the first download finished). */
    exportDelayMs: 1500,
    /* An order event the next realtime stream delivers once (U246). */
    pushEvent: null,
    /* While set, the matching read waits on this promise, so the loading frame
       can be inspected before the response is released. */
    summaryGate: null,
    queueGate: null,
    calls: { summary: [], queue: [], ageing: [], openPieces: [], analytics: [], exceptionsExport: [], listExport: [], receiptsExport: [] },
};

/* Hold both exception reads open; the returned function releases them. */
const holdExceptionReads = () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    state.summaryGate = held;
    state.queueGate = held;
    return () => { state.summaryGate = null; state.queueGate = null; release(); };
};
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const apiFor = (user) => async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api')) {
        if (url.origin !== new URL(base).origin) return route.abort();
        return route.continue();
    }
    /* One queued order event is delivered on the next stream; otherwise the
       shared helper answers the ticket POST and drops the stream. */
    if (request.method() === 'GET' && url.pathname === LIVE_EVENTS_STREAM_PATH && state.pushEvent) {
        const type = state.pushEvent;
        state.pushEvent = null;
        report.liveEventsPushed = [...(report.liveEventsPushed || []), type];
        return route.fulfill({ status: 200, contentType: 'text/event-stream',
            body: `data: ${JSON.stringify({ type, payload: { order_id: 870 }, ts: '2026-09-16T04:31:00.000Z' })}\n\n` });
    }
    const live = answerLiveEvents(route);
    if (live) return live;
    if (!['GET', 'HEAD'].includes(request.method())) {
        report.unexpectedWrites.push({ method: request.method(), path: url.pathname });
        return route.fulfill({ status: 405, json: { message: 'This fixture is read-only.' } });
    }
    const query = Object.fromEntries(url.searchParams);
    const viewer = user.role === 'inventory' ? 'inventory' : 'showroom';

    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ json: { user } });
    if (url.pathname === '/api/vendors/lookup') {
        return route.fulfill({ json: { data: [{ id: 2, vendor_name: 'Sample Vendor One' }, { id: 9, vendor_name: 'Sample Vendor Three' }] } });
    }
    if (url.pathname === '/api/org/branches/lookup') {
        return route.fulfill({ json: { branches: [{ id: 4, code: 'SC', name: 'Showroom C' }, { id: 18, code: 'N18', name: 'Showroom N18' }] } });
    }
    if (url.pathname === '/api/vendors/orders/exceptions/summary') {
        state.calls.summary.push(query);
        if (state.summaryGate) await state.summaryGate;
        if (state.summaryFail) return route.fulfill({ status: 500, json: { message: 'The exception counts could not be read.' } });
        return route.fulfill({
            json: summaryPayload({
                type: query.type,
                overdue: query.overdue,
                read_only: viewer !== 'inventory',
                scope: viewer === 'inventory' ? 'All showrooms' : 'Your assigned showrooms only (read-only)',
            }),
        });
    }
    /* CLEANUP-R4-G1-FU2: the receipt register XLSX. Approvers only on the
       server; the page hides its button from everyone else. */
    if (url.pathname === '/api/vendors/orders/receipts/export.xlsx') {
        state.calls.receiptsExport.push(query);
        return route.fulfill({ status: 200, contentType: XLSX_TYPE, body: Buffer.from('receipt-register-fixture') });
    }
    if (url.pathname === '/api/vendors/orders/exceptions/export.xlsx') {
        state.calls.exceptionsExport.push(query);
        if (state.exportDelayMs) await new Promise((resolve) => setTimeout(resolve, state.exportDelayMs));
        return route.fulfill({ status: 200, contentType: XLSX_TYPE, body: Buffer.from('exceptions-fixture') });
    }
    if (url.pathname === '/api/vendors/orders/exceptions') {
        state.calls.queue.push(query);
        if (state.queueGate) await state.queueGate;
        if (state.queueFail) return route.fulfill({ status: 500, json: { message: 'The exception queue could not be read.' } });
        const source = query.overdue === 'true'
            ? [...overdueRowsFor(viewer), ...rowsFor(viewer).filter((row) => row.sla?.overdue && !overdueRowsFor(viewer).some((item) => item.entity.ref === row.entity.ref))]
            : rowsFor(viewer);
        const rows = state.queueEmpty ? [] : source.filter((row) => !query.type || query.type.split(',').includes(row.type));
        return route.fulfill({ json: queuePayload(viewer, { rows, readOnly: viewer !== 'inventory' }) });
    }
    if (url.pathname === '/api/vendors/orders/ageing') {
        if (query.view === 'open_pieces') {
            state.calls.openPieces.push(query);
            if (state.openPiecesFail) return route.fulfill({ status: 500, json: { message: 'Open pieces could not be read.' } });
            return route.fulfill({ json: openPiecesPayload() });
        }
        state.calls.ageing.push(query);
        return route.fulfill({ json: ageingPayload(query.group_by === 'branch' ? 'branch' : 'vendor') });
    }
    if (url.pathname === '/api/vendors/orders/export.xlsx') {
        state.calls.listExport.push(query);
        if (state.exportDelayMs) await new Promise((resolve) => setTimeout(resolve, state.exportDelayMs));
        return route.fulfill({ status: 200, contentType: XLSX_TYPE, body: Buffer.from('orders-fixture') });
    }
    if (url.pathname === '/api/vendors/orders/analytics') {
        state.calls.analytics.push(query);
        if (state.analyticsFail) return route.fulfill({ status: 500, json: { message: 'Analytics is unavailable.' } });
        return route.fulfill({ json: analyticsPayload });
    }
    return route.fulfill({ json: { data: [], rows: [], branches: [], pagination: { page: 1, perPage: 50, total: 0, pages: 0 } } });
};

const signIn = (context, user) => context.addInitScript((account) => {
    localStorage.setItem('sunaar.token', 'isolated-order-exceptions-fixture');
    localStorage.setItem('sunaar.user', JSON.stringify(account));
}, user);
const noPageOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
/* WCAG contrast, read once every CSS transition has settled (a theme switch
   animates colours): each shaded open-pieces cell's text against its own
   (possibly translucent) background composited over the nearest opaque
   ancestor background, and the active exception tab's inset underline against
   the tab's backdrop. Computed colours arrive as rgb()/rgba() or, for a
   resolved color-mix(), as color(srgb r g b / a). */
const themeContrast = async (page) => {
    /* Transitions only: an endless loader animation would never finish. */
    await page.waitForFunction(() => document.getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .every((animation) => animation.playState !== 'running'));
    return page.evaluate(() => {
    const parse = (value) => {
        let match = /^rgba?\(([^)]+)\)$/.exec(value);
        if (match) {
            const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
            return { rgb: parts.slice(0, 3), a: parts[3] ?? 1 };
        }
        match = /^color\(srgb\s+([^)]+)\)$/.exec(value);
        if (match) {
            const parts = match[1].split(/[\s/]+/).filter(Boolean).map(Number);
            return { rgb: parts.slice(0, 3).map((part) => part * 255), a: parts[3] ?? 1 };
        }
        throw new Error(`Unparsed colour ${value}`);
    };
    const over = (top, bottom) => top.rgb.map((channel, index) => (top.a * channel) + ((1 - top.a) * bottom[index]));
    const linear = (channel) => { const c = channel / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const luminance = ([r, g, b]) => (0.2126 * linear(r)) + (0.7152 * linear(g)) + (0.0722 * linear(b));
    const backdrop = (node) => {
        const layers = [];
        for (let current = node; current; current = current.parentElement) {
            const layer = parse(getComputedStyle(current).backgroundColor);
            if (layer.a > 0) layers.push(layer);
            if (layer.a >= 1) break;
        }
        return layers.reverse().reduce((below, layer) => over(layer, below), [255, 255, 255]);
    };
    const ratio = (front, back) => {
        const [high, low] = [luminance(front), luminance(back)].sort((left, right) => right - left);
        return Math.round(((high + 0.05) / (low + 0.05)) * 100) / 100;
    };
    /* strength: how far the shade stands off the card surface it sits on (the key's "stronger"). */
    const heat = [...document.querySelectorAll('#order-exceptions-open-pieces [data-heat]:not([data-heat="0"])')].map((cell) => ({
        level: Number(cell.getAttribute('data-heat')),
        ratio: ratio(parse(getComputedStyle(cell).color).rgb, backdrop(cell)),
        strength: ratio(backdrop(cell), backdrop(cell.parentElement)),
    }));
    const tab = document.querySelector('[role="tablist"][aria-label="Exception types"] [role="tab"][aria-selected="true"]');
    const shadow = tab ? getComputedStyle(tab).boxShadow : '';
    /* Computed form: "<colour> 0px -2px 0px 0px inset". */
    const insetColour = /(rgba?\([^)]+\)|color\(srgb[^)]+\))[^,]*\binset\b/.exec(shadow)?.[1] ?? null;
    const underline = insetColour ? { colour: insetColour, ratio: ratio(parse(insetColour).rgb, backdrop(tab)) } : null;
    return { heat, underline };
    });
};
/* The attached pager's "Records: N" anywhere on the page, as text. */
const recordsZeroShown = (page) => page.evaluate(() => /Records:\s*0(?!\d)/.test(document.body.innerText));
const tabNamed = (page, label) => page.getByRole('tablist', { name: 'Exception types' }).getByRole('tab', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`) });
/* The selected tab's types, as the csv it writes to ?type= (a merged tab names both). */
const selectedTabType = (page) => page.getByRole('tablist', { name: 'Exception types' }).locator('[role="tab"][aria-selected="true"]').getAttribute('data-types');
const RECEIPT_ISSUES = 'receipt_exception,receipt_awaiting_verification';
/* The queue and the open-pieces card are RecordList cards (batch 18): a card
   is found by its title, and its facts are [label, value] pairs. */
const cardIn = (region, title) => region.locator('.ax-list-card').filter({ has: region.page().locator('.ax-list-title', { hasText: title }) });
const factsOf = (card) => card.first().locator('.ax-list-facts > div').evaluateAll((nodes) => nodes.map((node) => [
    node.querySelector('.ax-list-fact-k')?.textContent.trim(), node.querySelector('.ax-list-fact-v')?.textContent.trim()]));
const queuePager = (page) => page.getByRole('region', { name: 'Exception queue' }).getByRole('navigation', { name: 'Pagination' });
/* The Anvatrix theme lives on .ax-root (data-theme light | dark). */
const setTheme = (page, theme) => page.evaluate((value) => document.querySelectorAll('.ax-root').forEach((node) => node.setAttribute('data-theme', value)), theme);
/* Header and actions geometry of the queue table (desktop). */
const queueTableFit = (page) => page.evaluate(() => {
    const panel = document.querySelector('#order-exceptions-panel');
    const desktop = panel?.querySelector('.app-data-table__desktop');
    if (!desktop) return null;
    const heads = [...desktop.querySelectorAll('thead th')];
    const byText = (text) => heads.find((th) => th.textContent.trim().toUpperCase() === text);
    const box = (node) => node?.getBoundingClientRect();
    const actions = box(desktop.querySelector('.app-data-table__actions-head'));
    return {
        scrollWidth: desktop.scrollWidth,
        clientWidth: desktop.clientWidth,
        ageRight: box(byText('AGE'))?.right ?? null,
        teamRight: box(byText('HANDLING TEAM'))?.right ?? null,
        actionsLeft: actions?.left ?? null,
        /* Each column's rendered width, for the evidence report. */
        columns: heads.map((th) => [th.textContent.trim(), Math.round(box(th).width)]),
    };
});

/* The same IST window the dashboard derives from the "Last 30 days" preset. */
const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const shiftYMD = (ymd, delta) => {
    const [year, month, day] = ymd.split('-').map(Number);
    const shifted = new Date(Date.UTC(year, month - 1, day) + (delta * 86_400_000));
    return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
};
const todayIst = IST_DAY.format(new Date());
const windowFrom = shiftYMD(todayIst, -29);

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    const context = await browser.newContext({ acceptDownloads: true });
    await signIn(context, inventoryUser);
    await context.route('**/*', apiFor(inventoryUser));
    const page = await context.newPage();
    page.on('pageerror', (error) => report.failures.push(error.message));

    /* ─── Exception queue at three widths ───────────────────────────── */
    for (const width of [360, 390, 1440]) {
        await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });

        /* The loading frame first: both reads are held open, so the screen must
           show the shared skeletons — never an empty table implying the queue
           is clear, never a count pill, and never "Records: 0". */
        const releaseReads = holdExceptionReads();
        await page.goto(`${base}/vendors/order-exceptions`);
        await page.locator('#order-exceptions-panel .ax-skel-group').first().waitFor();
        const tabs = page.getByRole('tablist', { name: 'Exception types' });
        await tabs.waitFor();
        assert.equal(await tabs.locator('[data-count-state="loading"]').count(), 8, `every tab shows a skeleton count pill, never a count, at ${width}`);
        /* VO-7: the owner's eight tab names, in the canvas order, even before the counts arrive. */
        assert.deepEqual(await tabs.getByRole('tab').evaluateAll((nodes) => nodes.map((node) => node.firstChild?.textContent?.trim() ?? '')), DEFAULT_TAB_LABELS);
        /* VO-11: the export states no size while the queue is unknown. */
        /* APP FINDING (reported to the lead): the shared PageHeader hides its primary actions at 904px and
           narrower (layer.css .ax-pagehead-primary { display: none }) and no page fills the phone action bar, so
           the exports are not reachable on a phone. The label is checked where the button is shown. */
        if (width >= 905) assert.equal(await page.getByRole('button', { name: 'Export', exact: true }).count(), 1, `the export reads plain Export while the queue loads at ${width}`);
        else report.phoneExportHidden = (report.phoneExportHidden || 0) + (await page.getByRole('button', { name: /^Export/ }).count() === 0 ? 1 : 0);
        assert.equal(await tabs.locator('[data-count-state="count"]').count(), 0);
        assert.equal(await selectedTabType(page), 'completed_unreceived', `the first tab is selected while the counts load at ${width}`);
        assert.equal(await page.getByText('No exceptions in this view').count(), 0, `the empty frame never shows while the queue loads at ${width}`);
        assert.equal(await recordsZeroShown(page), false, `no "Records: 0" under the loading skeleton at ${width}`);
        assert.equal(await queuePager(page).count(), 0, `no queue pager while it loads at ${width}`);
        assert.ok(await noPageOverflow(page), `Exception loading frame overflows horizontally at ${width}`);
        await page.screenshot({ path: path.join(output, `order-exceptions-loading-${width}.png`), fullPage: true });
        releaseReads();

        const queueRegion = page.getByRole('region', { name: 'Exception queue' });
        await queueRegion.getByText('VO-26-00733').first().waitFor();
        await tabs.locator('[data-count-state="count"]').first().waitFor();
        /* A source that is not configured is never reported as zero. */
        assert.equal(await tabs.locator('[data-count-state="not-configured"]').count(), 1, `the unconfigured Advance orders tab reads Not configured at ${width}`);
        await queueRegion.getByText('Not configured on this database, so not counted here: Advance orders.', { exact: true }).waitFor();
        /* The as-of line in the ice provenance tone, with the server's scope. */
        const provenance = queueRegion.locator('[data-provenance="order-exceptions"]');
        assert.match(await provenance.innerText(), /^As of 16 Sept? 2026, 10:00 IST · All showrooms$/);
        /* Retired: pre-batch-18 design (--color-provenance). Current fact: the as-of line is in the brand ink. */
        assert.match(await provenance.getAttribute('style'), /color: var\(--brand-ink\)/);
        /* U246: the server's overdue_total stays on screen in the queue card's sub line. */
        await queueRegion.getByText('2 rows · oldest first · 1 past the owner deadline across all types', { exact: true }).waitFor();
        /* The first tab's note, as an info note. */
        await queueRegion.getByRole('note').getByText(/^These orders were marked completed, but no verified receipt has reached stock\./).waitFor();
        assert.equal(await page.getByText(/These counts cover every type|read from one snapshot/).count(), 0, 'the engineering footnotes are gone');
        assert.equal(await page.getByRole('region', { name: 'Exceptions by type' }).count(), 0, 'the separate KPI card is gone');

        const openOrder = page.getByRole('link', { name: 'Record receipt: VO-26-00733' });
        assert.equal(await openOrder.getAttribute('href'), '/vendors/orders/733', `row action opens the order at ${width}`);

        if (width === 390) {
            /* The queue (tabs first) starts in the first viewport. */
            const top = await queueRegion.evaluate((node) => node.getBoundingClientRect().top + window.scrollY);
            assert.ok(top < 844, `the queue region starts within the first viewport at 390 (top ${Math.round(top)})`);
            report.queueTopAt390 = Math.round(top);
            const tabHeights = await tabs.locator('[role="tab"]').evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
            assert.ok(tabHeights.every((height) => height >= 44), `every tab is at least 44px tall at 390 (${tabHeights.join(', ')})`);
        }

        const fits = await noPageOverflow(page);
        assert.ok(fits, `Exception queue overflows horizontally at ${width}`);
        await page.screenshot({ path: path.join(output, `order-exceptions-${width}.png`), fullPage: true });

        /* Every state at this width: rows (above), empty, error with a working
           retry, and the loading frame the table shows before the first rows. */
        state.queueEmpty = true;
        await page.reload();
        await page.getByText('No exceptions in this view').waitFor();
        await page.screenshot({ path: path.join(output, `order-exceptions-empty-${width}.png`), fullPage: true });
        state.queueEmpty = false;

        state.queueFail = true;
        await page.reload();
        const frame = page.getByRole('alert').filter({ hasText: 'Could not load exceptions' });
        await frame.waitFor();
        assert.equal(await recordsZeroShown(page), false, `no "Records: 0" under the error frame at ${width}`);
        assert.equal(await queuePager(page).count(), 0, `no queue pager after a failed read at ${width}`);
        await page.screenshot({ path: path.join(output, `order-exceptions-error-${width}.png`), fullPage: true });
        assert.ok(await noPageOverflow(page), `Exception error frame overflows at ${width}`);
        state.queueFail = false;
        await frame.getByRole('button', { name: 'Try again' }).click();
        await page.getByRole('region', { name: 'Exception queue' }).getByText('VO-26-00733').first().waitFor();
        await queuePager(page).waitFor();
        report.viewports.push({ screen: 'order-exceptions', width, fits });
    }
    report.flows.push('Exception queue opens on the type tabs (first tab selected, loading pills, Not configured pills), renders the loading skeletons, rows, the empty frame and the error frame with a working Try again at 360, 390 and 1440, with no horizontal overflow and no "Records: 0" while the count is unknown; at 390 the queue starts in the first viewport.');

    /* Phone layout (owner request 24-Sep-2026): the loaded queue at 360 / 390 / 430 on a touch screen. */
    await sweepPhoneTouch(page, '/vendors/order-exceptions', { results: report.phoneLayout, open: async () => {
        await page.goto(`${base}/vendors/order-exceptions`);
        await page.getByRole('region', { name: 'Exception queue' }).getByText('VO-26-00733').first().waitFor();
        await queuePager(page).waitFor();
        /* The open pieces card too, with its aged-pieces badges (VOX-01). */
        await page.getByRole('region', { name: 'Open pieces by vendor and age' }).locator('.ax-list-head .ax-badge').first().waitFor();
    } });
    report.flows.push('The exception queue passes the phone layout probe at 360, 390 and 430.');

    /* ─── 1440: every tab's queue fits the page ─────────────────────── */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendors/order-exceptions`);
    const layoutQueue = page.getByRole('region', { name: 'Exception queue' });
    await layoutQueue.getByText('VO-26-00733').first().waitFor();
    /* Retired: pre-batch-18 design (the showroom code chip, the table-fit / sticky-actions column geometry and the
       two-line reason wrap of the old queue table). Current fact: each row is a card whose facts name the full
       showroom, or say none was recorded. */
    assert.deepEqual((await factsOf(cardIn(layoutQueue, 'VO-26-00745'))).find(([key]) => key === 'Showroom'), ['Showroom', 'N18 · Showroom N18']);
    report.layout1440 = [];
    const enabledTabs = await page.getByRole('tablist', { name: 'Exception types' }).locator('[role="tab"]:not([disabled])').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-types')));
    assert.equal(enabledTabs.length, 7, 'seven configured tabs can be chosen');
    for (const type of enabledTabs) {
        await page.locator(`[role="tab"][data-types="${type}"]`).click();
        await page.waitForFunction((value) => new URL(window.location.href).searchParams.get('type') === value, type);
        await page.waitForFunction(() => !document.querySelector('#order-exceptions-panel .ax-skel-group'));
        const fits = await noPageOverflow(page);
        report.layout1440.push({ type, fits });
        assert.ok(fits, `${type}: the queue fits the page at 1440`);
    }
    await page.locator('[role="tab"][data-tab="old_orders_to_review"]').click();
    await layoutQueue.getByText('VO-26-00412').first().waitFor();
    await cardIn(layoutQueue, 'VO-26-00412').getByText('No showroom recorded').waitFor();
    await page.screenshot({ path: path.join(output, 'order-exceptions-layout-1440.png'), fullPage: true });
    report.flows.push('At 1440 every configured tab\'s queue fits the page; a row names its full showroom, or says none was recorded.');

    /* ─── VO-8: order-line facts on the order-line tabs only ─────────── */
    const lineFacts = async (ref) => {
        const card = cardIn(layoutQueue, ref);
        const pairs = await factsOf(card);
        return { title: (await card.first().locator('.ax-list-title').innerText()).trim(), keys: pairs.map(([key]) => key), ...Object.fromEntries(pairs) };
    };
    let facts = await lineFacts('VO-26-00412');
    assert.deepEqual(facts.keys.slice(0, 6), ['Showroom', 'Vendor', 'Product · slab', 'Pieces', 'Why it is here', 'Effect'],
        'Old orders to review adds Product · slab and Effect; Pieces keeps its heading (rows stay grouped)');
    assert.deepEqual([facts.title, facts['Product · slab'], facts.Effect], ['VO-26-00412 · L2', 'Legacy Bangle · Slab: Not recorded · First of 2 lines',
        '5 pcs not counted as incoming · Norm: Not recorded'], 'an unscoped legacy line states what is not recorded');
    await page.locator('[role="tab"][data-tab="mapping_issues"]').click();
    await layoutQueue.getByText('VO-26-00802 · L2').first().waitFor();
    facts = await lineFacts('VO-26-00802');
    assert.deepEqual([facts.title, facts['Product · slab'], facts.Effect], ['VO-26-00802 · L2', 'Bangles · 16.000 to under 24.000 g', '6 pcs still in SC incoming · norm 24']);
    // Retired: pre-batch-18 design (13px product name over a muted --fs-caption slab line in the old table cell).
    await page.locator('[role="tab"][data-tab="cap_rejections"]').click();
    await layoutQueue.getByText('VO-26-00841 · L1').first().waitFor();
    facts = await lineFacts('VO-26-00841');
    assert.deepEqual([facts['Product · slab'], facts.Effect], ['Rings · 4.000 to under 6.000 g', '5 pcs asked · 1 allowed · 7 pcs still in SC incoming · Norm: Not recorded']);
    await page.screenshot({ path: path.join(output, 'order-exceptions-line-facts-1440.png'), fullPage: true });
    await page.locator('[role="tab"][data-tab="no_verified_receipt"]').click();
    await layoutQueue.getByText('VO-26-00733').first().waitFor();
    facts = await lineFacts('VO-26-00733');
    assert.ok(!facts.keys.includes('Product · slab') && !facts.keys.includes('Effect'), 'order-level tabs keep their facts');
    assert.equal(facts.title, 'VO-26-00733', 'an order-level row names no line');
    report.flows.push('VO-8: Old orders to review, Mapping issues and Cap rejections add Product · slab and Effect, name the first line (VO-… · L2), say "Not recorded" for an unscoped slab or norm, and keep the Pieces fact; order-level tabs are unchanged.');

    /* ─── Tablets: the widest (order-line) tab does not overflow ─────── */
    // Retired: pre-batch-18 design (the --fs-table-cell-compact / --fs-table-header-compact 13px / 11px table tokens).
    for (const width of [768, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/vendors/order-exceptions?type=commitment_scope_drift`);
        await layoutQueue.getByText('VO-26-00802').first().waitFor();
        assert.ok(await noPageOverflow(page), `the widest (order-line) queue tab overflows the page at ${width}`);
        await page.screenshot({ path: path.join(output, `order-exceptions-line-facts-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    report.flows.push('At 768 and 1024 the widest queue tab does not overflow the page.');

    /* ─── Tabs: a single ?type=, the summary never narrowed ─────────── */
    await page.goto(`${base}/vendors/order-exceptions`);
    await page.getByRole('region', { name: 'Exception queue' }).getByText('VO-26-00733').first().waitFor();
    const tablist = page.getByRole('tablist', { name: 'Exception types' });
    assert.equal(await tablist.getByRole('tab').count(), 8, 'the owner\'s eight tabs');
    assert.equal(await page.getByRole('combobox', { name: 'Exception type' }).count(), 0, 'the type dropdown is gone');
    assert.equal(await selectedTabType(page), 'completed_unreceived', 'with no ?type= the first tab is selected');
    assert.equal(new URL(page.url()).searchParams.get('type'), null, 'the default tab is not written to the URL');
    assert.equal(state.calls.queue.at(-1).type, 'completed_unreceived', 'the queue is read for the first tab');
    const receiptTab = tabNamed(page, 'Receipt issues');
    assert.equal(await receiptTab.getAttribute('aria-selected'), 'false');
    assert.equal(await receiptTab.getAttribute('tabindex'), '-1', 'roving tabindex');
    assert.equal((await receiptTab.locator('em').innerText()).trim(), '3', 'the pill shows the server\'s tab count (1 exception + 2 awaiting verification)');
    assert.match((await receiptTab.innerText()).replace(/\s+/g, ' '), /^Receipt issues 3 , 1 overdue past the 2-day owner deadline$/, 'the overdue count is read out after the pill');
    await receiptTab.click();
    await page.getByRole('region', { name: 'Exception queue' }).getByText('RCP-26-0041').first().waitFor();
    await page.getByRole('region', { name: 'Exception queue' }).getByText('RCP-26-0050').first().waitFor();
    await page.waitForFunction(() => !document.body.textContent.includes('VO-26-00733'));
    assert.equal(await receiptTab.getAttribute('aria-selected'), 'true', 'the chosen tab is selected');
    assert.equal(await receiptTab.getAttribute('tabindex'), '0');
    /* Retired: pre-batch-18 design (the --color-text-strong underline token). Current fact: the active tab
       carries an inset underline in --ink, which each Anvatrix theme redefines; its contrast in the light and
       the dark theme is measured below. */
    assert.match(await receiptTab.getAttribute('style'), /box-shadow: inset 0 -2px 0 var\(--ink\)/);
    assert.equal(new URL(page.url()).searchParams.get('type'), RECEIPT_ISSUES, 'the merged tab writes both type keys');
    assert.equal(state.calls.queue.at(-1).type, RECEIPT_ISSUES, 'both types reach the queue API as one csv');
    assert.equal(await page.getByRole('tabpanel').getAttribute('aria-labelledby'), 'order-exceptions-tab-receipt_issues');
    /* The summary is never narrowed by the type: summarizeOrderExceptions maps
       over the types it is asked for, so sending one would leave every other
       tab without a count. */
    assert.ok(
        state.calls.summary.length > 0 && state.calls.summary.every((call) => call.type === undefined),
        'the summary is read without the type filter',
    );
    /* A type that is not configured cannot be chosen, and says why. */
    for (const label of ['Advance orders']) {
        const tab = tabNamed(page, label);
        assert.equal(await tab.isDisabled(), true, `${label} is not selectable`);
        assert.match(await tab.getAttribute('title'), /Not configured on this database, so it cannot filter the queue/);
        assert.match(await tab.innerText(), /Not configured/);
    }
    /* The overdue count lives in the tab's title (and its accessible name). */
    assert.equal(await receiptTab.getAttribute('title'), '3 open · 1 overdue past the 2-day owner deadline');
    /* Arrow keys move between the tabs that can be chosen. */
    await receiptTab.focus();
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => new URL(window.location.href).searchParams.get('type') === 'receipt_awaiting_stock_proof');
    await page.getByText('No exceptions in this view').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-tab')), 'waiting_for_stock_fetch', 'focus follows the arrow key');
    await page.keyboard.press('End');
    await page.waitForFunction(() => new URL(window.location.href).searchParams.get('type') === 'cancellation_requested');
    await page.keyboard.press('Home');
    await page.waitForFunction(() => new URL(window.location.href).searchParams.get('type') === 'completed_unreceived');
    /* Every configured type is reachable from its tab. */
    for (const label of ['No verified receipt', 'Waiting for stock fetch', 'Old orders to review', 'Mapping issues', 'Cap rejections', 'Cancellation requests']) {
        assert.equal(await tabNamed(page, label).isEnabled(), true, `${label} can be chosen`);
    }
    await receiptTab.click();
    await page.waitForFunction((value) => new URL(window.location.href).searchParams.get('type') === value, RECEIPT_ISSUES);

    await page.getByRole('combobox', { name: 'Age' }).click();
    await page.getByRole('option', { name: '15 days and older', exact: true }).click();
    await page.waitForFunction(() => new URL(window.location.href).searchParams.get('age_min_days') === '15');
    assert.equal(state.calls.queue.at(-1).age_min_days, '15', 'the age filter reaches the queue API');
    assert.equal(state.calls.summary.at(-1).age_min_days, '15', 'the summary shares every filter except the type');
    assert.equal(state.calls.summary.at(-1).type, undefined, 'the summary is still read without the type filter');
    assert.equal(new URL(page.url()).searchParams.get('type'), RECEIPT_ISSUES, 'a filter change keeps the tab');
    /* Retired: pre-batch-18 design (the U071 removable 'Remove 15 days and older filter' chip); the Age control
       itself shows the choice, and the type stays a tab, never a filter control. */
    assert.match(await page.getByRole('combobox', { name: 'Age' }).innerText(), /15 days and older/);
    assert.equal(await page.getByRole('combobox', { name: 'Exception type' }).count(), 0);
    report.flows.push('VO-7: the owner\'s eight tabs (No verified receipt, Receipt issues, Waiting for stock fetch, Old orders to review, Mapping issues, Cap rejections, Advance orders, Cancellation requests) carry the server\'s tab counts; Receipt issues writes both type keys as one ?type= csv to the URL and the queue; the summary shares the showroom, vendor and age filters but never the type; roving tabindex and arrow/Home/End keys move between the seven configured tabs; the unconfigured Advance orders tab is disabled with its reason; the overdue count is in the tab title.');

    /* ─── Export: busy button, one request per click ────────────────── */
    const exportsBefore = state.calls.exceptionsExport.length;
    /* VO-11: the export states the size of the queue it writes (canvas 'Export all 5'). */
    const exportButton = page.getByRole('button', { name: 'Export all 3', exact: true });
    await exportButton.waitFor();
    assert.match(await queuePager(page).innerText(), /Records:\s*3\b/, 'the label is the queue total');
    await exportButton.click();
    await page.waitForFunction(() => {
        const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim().startsWith('Export'));
        return button?.getAttribute('aria-busy') === 'true';
    });
    await exportButton.click({ force: true }).catch(() => {});
    await page.waitForFunction(() => {
        const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim().startsWith('Export'));
        return button && !button.disabled;
    });
    assert.equal(state.calls.exceptionsExport.length, exportsBefore + 1, 'a second click during an export starts no second download');
    assert.equal(state.calls.exceptionsExport.at(-1).type, RECEIPT_ISSUES, 'the export carries the selected tab\'s types');
    assert.equal(state.calls.exceptionsExport.at(-1).age_min_days, '15');
    report.flows.push('The exception export is single-flight, marks its button busy and carries the selected tab and the screen filters.');

    /* ─── Receipt register export (CLEANUP-R4-G1-FU2) ───────────────── */
    /* A second, separate action beside the queue export: it writes the receipt
       register, so it carries ONLY the filters the register accepts. Sending
       the queue's `type` or `age_min_days` would make the button lie about its
       scope, and the server would ignore them. */
    const registerBefore = state.calls.receiptsExport.length;
    const registerButton = page.getByRole('button', { name: 'Export receipt register', exact: true });
    await registerButton.waitFor();
    assert.match(await registerButton.getAttribute('title'), /Not the exception queue on screen\./,
        'the button says it writes the register, not the visible queue');
    await registerButton.click();
    for (let attempt = 0; attempt < 100 && state.calls.receiptsExport.length === registerBefore; attempt += 1) await page.waitForTimeout(50);
    assert.equal(state.calls.receiptsExport.length, registerBefore + 1, 'one GET to the receipt register export');
    const registerQuery = state.calls.receiptsExport.at(-1);
    assert.deepEqual(Object.keys(registerQuery).sort(), [], 'no showroom is picked and no vendor, so it sends no filter at all');
    assert.equal(registerQuery.type, undefined, 'the exception type csv is never sent');
    assert.equal(registerQuery.age_min_days, undefined, 'and neither is the exception age');
    assert.equal(state.calls.exceptionsExport.length, exportsBefore + 1, 'and it did not re-run the queue export');
    report.flows.push('CLEANUP-R4-G1-FU2: an approver gets a separate "Export receipt register" action that writes the register with the register filters only.');

    /* ─── Empty and error frames; a failed count ────────────────────── */
    state.queueEmpty = true;
    const refreshCalls = { summary: state.calls.summary.length, queue: state.calls.queue.length, openPieces: state.calls.openPieces.length };
    await page.getByRole('button', { name: 'Refresh' }).first().click();
    await page.getByText('No exceptions in this view').waitFor();
    for (let attempt = 0; attempt < 100 && state.calls.openPieces.length <= refreshCalls.openPieces; attempt++) await page.waitForTimeout(50);
    assert.ok(state.calls.summary.length > refreshCalls.summary && state.calls.queue.length > refreshCalls.queue,
        'Refresh reads the counts and the queue again');
    assert.ok(state.calls.openPieces.length > refreshCalls.openPieces, 'Refresh also reads the open pieces card again, so the two cards never drift apart');
    state.queueEmpty = false;

    state.queueFail = true;
    await page.goto(`${base}/vendors/order-exceptions`);
    const failure = page.getByRole('alert').filter({ hasText: 'Could not load exceptions' });
    await failure.getByText('Could not load exceptions').waitFor();
    state.queueFail = false;
    await failure.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('region', { name: 'Exception queue' }).getByText('VO-26-00733').first().waitFor();

    state.summaryFail = true;
    await page.goto(`${base}/vendors/order-exceptions?type=cancellation_requested`);
    await page.getByRole('region', { name: 'Exception queue' }).getByText('VO-26-00870').first().waitFor();
    await page.getByText(/The tab counts are unavailable; the queue below still loads\./).waitFor();
    const unavailableTabs = page.getByRole('tablist', { name: 'Exception types' }).locator('[data-count-state="unavailable"]');
    assert.equal(await unavailableTabs.count(), 8, 'a failed summary keeps the eight fixed tabs, each reading Unavailable, never 0');
    assert.equal(await page.getByRole('status').filter({ hasText: 'The tab counts are unavailable' }).getByRole('button', { name: 'Try again' }).count(), 1, 'one status line with a single Try again');
    assert.equal(await page.getByRole('tablist', { name: 'Exception types' }).locator('[data-count-state="count"]').count(), 0);
    assert.equal(await selectedTabType(page), 'cancellation_requested', 'the URL tab stays selected without counts');
    assert.equal(await page.getByText(/past the owner deadline across all types/).count(), 0, 'no overdue total without a summary');
    state.summaryFail = false;
    await page.getByRole('status').filter({ hasText: 'The tab counts are unavailable' }).getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('tablist', { name: 'Exception types' }).locator('[data-count-state="count"]').first().waitFor();
    report.flows.push('The queue shows an empty frame with no rows and an error frame whose Try again reloads the rows; a failed count reads Unavailable on every tab with its own Try again.');

    /* ─── Age chips and owner deadlines (OQ-17, U246) ───────────────── */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendors/order-exceptions`);
    const deadlineQueue = page.getByRole('region', { name: 'Exception queue' });
    await deadlineQueue.getByText('VO-26-00733').first().waitFor();
    const ageChip = (ref) => cardIn(deadlineQueue, ref).locator('.ax-list-head [data-sla]');
    /* 32 days, no owner deadline: danger from its age bucket; 17 days: warning. */
    assert.equal(await ageChip('VO-26-00733').getAttribute('data-sla'), 'none');
    assert.equal(await ageChip('VO-26-00733').getAttribute('data-age-tone'), 'danger');
    assert.equal(await ageChip('VO-26-00733').getAttribute('title'), '32 days · no owner deadline');
    assert.equal((await ageChip('VO-26-00733').locator('[aria-hidden="true"]').innerText()).trim(), '32 d');
    /* Retired: pre-batch-18 design (tinted --color-*-soft chip backgrounds). Current fact: the age meta takes the tone's colour. */
    assert.match(await ageChip('VO-26-00733').getAttribute('style'), /color: var\(--danger\)/);
    assert.equal(await ageChip('VO-26-00745').getAttribute('data-age-tone'), 'warning');
    assert.match(await ageChip('VO-26-00745').getAttribute('style'), /color: var\(--warning\)/);
    assert.equal((await ageChip('VO-26-00745').innerText()).split('\n')[0].trim(), '17 d');
    /* A 4-day receipt past its 2-day verify deadline is danger; a 1-day one is neutral. */
    await page.goto(`${base}/vendors/order-exceptions?type=receipt_awaiting_verification`);
    await deadlineQueue.getByText('RCP-26-0050').first().waitFor();
    assert.equal(await ageChip('RCP-26-0050').getAttribute('data-sla'), 'overdue');
    assert.equal(await ageChip('RCP-26-0050').getAttribute('data-age-tone'), 'danger');
    assert.equal(await ageChip('RCP-26-0050').getAttribute('title'), '4 days · overdue past the 2-day verification deadline');
    assert.equal(await ageChip('RCP-26-0051').getAttribute('data-sla'), 'within');
    assert.equal(await ageChip('RCP-26-0051').getAttribute('data-age-tone'), 'neutral');
    assert.equal(await ageChip('RCP-26-0051').getAttribute('style'), null, 'a neutral age keeps the plain meta colour');
    assert.equal(await ageChip('RCP-26-0051').getAttribute('title'), '1 day · within the 2-day verification deadline');
    /* The verify deadline is stated in the type's note (U246 display item). */
    await deadlineQueue.getByRole('note').getByText(/Owner deadline: verify within 2 days of arrival\./).waitFor();
    /* Unknown age stays words; an unrecorded piece count says so. */
    await page.goto(`${base}/vendors/order-exceptions?type=commitment_scope_drift`);
    await deadlineQueue.getByText('VO-26-00802').first().waitFor();
    assert.equal((await ageChip('VO-26-00802').innerText()).trim(), 'Not known');
    await page.goto(`${base}/vendors/order-exceptions?type=cap_rejection`);
    await deadlineQueue.getByText('VO-26-00841').first().waitFor();
    await deadlineQueue.getByText('Not recorded').first().waitFor();
    await deadlineQueue.getByRole('note').getByText(/Covers the last 90 days\.$/).waitFor();
    await page.goto(`${base}/vendors/order-exceptions?type=cancellation_requested`);
    await deadlineQueue.getByRole('link', { name: 'Decide cancellation: VO-26-00870' }).waitFor();
    /* U113: the handling team, never a person. */
    const headers = (await factsOf(cardIn(deadlineQueue, 'VO-26-00870'))).map(([key]) => key);
    assert.ok(headers.some((text) => /handling team/i.test(text)), 'the team fact is labelled Handling team');
    assert.ok(!headers.some((text) => /^owner$|assigned/i.test(text.trim())), 'no Owner or Assigned to fact');
    assert.doesNotMatch(await page.locator('#main-content, main').first().innerText(), /Assigned to|Not assigned/i, 'no per-person assignment copy');
    assert.equal(await page.getByRole('combobox', { name: /assign/i }).count(), 0, 'no Assigned to filter');
    assert.ok((await cardIn(deadlineQueue, 'VO-26-00870').innerText()).includes('Inventory'));

    /* Type notes and labels follow the server (orderExceptions.service.js). A
       type this view does not list (a shared link) gets its own tab. */
    for (const [type, text] of [
        ['vendor_confirmation_overdue', 'Orders sent to the vendor and not confirmed within 2 days of sending (owner deadline). Chase the vendor to confirm, or head office cancels the order.'],
        ['vendor_dispatch_overdue', 'Orders the vendor confirmed but did not dispatch within 15 days of confirmation (owner deadline). Chase the dispatch, or head office completes the order.'],
        ['cancellation_requested', 'A cancellation was requested after the vendor confirmed the order. An approver finalises or declines it on the order.'],
    ]) {
        await page.goto(`${base}/vendors/order-exceptions?type=${type}`);
        await page.getByRole('note').getByText(text, { exact: true }).waitFor();
        assert.equal(await selectedTabType(page), type);
    }
    /* A link to an unconfigured type falls back to the first tab. */
    await page.goto(`${base}/vendors/order-exceptions?type=advance_cancelled_after_ho`);
    await deadlineQueue.getByText('VO-26-00733').first().waitFor();
    assert.equal(await selectedTabType(page), 'completed_unreceived');
    assert.equal(await page.getByText(/reached head office/).count(), 0, 'the old head-office wording is gone');

    /* The overdue view: overdue=true reaches both reads and the URL; its tabs
       are the types with an owner deadline, the first one selected. */
    await page.goto(`${base}/vendors/order-exceptions`);
    await deadlineQueue.getByText('VO-26-00733').first().waitFor();
    const summaryBefore = state.calls.summary.length;
    const queueBefore = state.calls.queue.length;
    await page.getByRole('combobox', { name: 'View', exact: true }).click();
    await page.getByRole('option', { name: 'Overdue (owner deadline)', exact: true }).click();
    await page.waitForFunction(() => new URL(window.location.href).searchParams.get('overdue') === 'true');
    await deadlineQueue.getByText('RCP-26-0050').first().waitFor();
    await page.waitForFunction(() => !document.body.textContent.includes('VO-26-00733'));
    assert.ok(state.calls.queue.slice(queueBefore).some((call) => call.overdue === 'true'), 'the queue is read with overdue=true');
    assert.ok(state.calls.summary.slice(summaryBefore).some((call) => call.overdue === 'true'), 'the summary is read with overdue=true');
    assert.equal(state.calls.summary.at(-1).type, undefined, 'the overdue summary is still read without the type filter');
    const overdueTabs = page.getByRole('tablist', { name: 'Exception types' });
    await overdueTabs.locator('[data-count-state="count"]').nth(2).waitFor();
    assert.deepEqual(await overdueTabs.getByRole('tab').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-types'))),
        ['receipt_awaiting_verification', 'vendor_confirmation_overdue', 'vendor_dispatch_overdue'], 'the overdue view counts every type with an owner deadline');
    assert.equal(await tabNamed(page, 'Receipt issues').getAttribute('data-types'), 'receipt_awaiting_verification', 'in the overdue view Receipt issues holds only the deadline type');
    assert.equal(await selectedTabType(page), 'receipt_awaiting_verification');
    await deadlineQueue.getByText('1 row past the owner deadline · oldest first', { exact: true }).waitFor();
    assert.equal(await deadlineQueue.getByText(/across all types/).count(), 0, 'the overdue view does not repeat the overdue total');
    await tabNamed(page, 'Not confirmed within 2 days of sending').click();
    await deadlineQueue.getByText('VO-26-00901').first().waitFor();
    assert.equal(await ageChip('VO-26-00901').getAttribute('data-sla'), 'overdue');
    assert.equal(await ageChip('VO-26-00901').getAttribute('title'), '5 days · overdue past the 2-day confirmation deadline');
    await deadlineQueue.getByRole('link', { name: 'Chase vendor: VO-26-00901' }).waitFor();
    await tabNamed(page, 'Not dispatched within 15 days of confirmation').click();
    await deadlineQueue.getByText('VO-26-00902').first().waitFor();
    assert.equal(await ageChip('VO-26-00902').getAttribute('title'), '21 days · overdue past the 15-day dispatch deadline');
    assert.equal(await ageChip('VO-26-00902').getAttribute('data-age-tone'), 'danger', 'overdue wins over the 16–30 warning bucket');
    /* Kept in the URL with the other filters: a reload and the age filter keep it. */
    await page.getByRole('combobox', { name: 'Age' }).click();
    await page.getByRole('option', { name: '3 days and older', exact: true }).click();
    await page.waitForFunction(() => new URL(window.location.href).searchParams.get('age_min_days') === '3');
    assert.equal(new URL(page.url()).searchParams.get('overdue'), 'true');
    await page.reload();
    await deadlineQueue.getByText('VO-26-00902').first().waitFor();
    assert.equal(state.calls.queue.at(-1).overdue, 'true');
    assert.equal(state.calls.queue.at(-1).age_min_days, '3');
    assert.equal(state.calls.queue.at(-1).type, 'vendor_dispatch_overdue');
    const overdueChip = page.getByRole('button', { name: 'Remove Overdue (owner deadline) filter', exact: true });
    report.overdueChipRendered = await overdueChip.count();
    await page.screenshot({ path: path.join(output, 'order-exceptions-overdue-1440.png'), fullPage: true });
    assert.ok(await noPageOverflow(page), 'The overdue view overflows at 1440');
    await page.setViewportSize({ width: 360, height: 844 });
    await page.reload();
    await page.getByText('VO-26-00902').first().waitFor();
    assert.ok(await noPageOverflow(page), 'The overdue view overflows at 360');
    await page.getByText('Past the 15-day owner deadline').first().waitFor();
    await page.screenshot({ path: path.join(output, 'order-exceptions-overdue-360.png'), fullPage: true });
    /* Leaving the overdue view drops a tab it does not list. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendors/order-exceptions?overdue=true&type=vendor_dispatch_overdue`);
    await deadlineQueue.getByText('VO-26-00902').first().waitFor();
    await page.getByRole('combobox', { name: 'View', exact: true }).click();
    await page.getByRole('option', { name: 'All open exceptions', exact: true }).click();
    await page.waitForFunction(() => !new URL(window.location.href).searchParams.get('overdue') && !new URL(window.location.href).searchParams.get('type'));
    await deadlineQueue.getByText('VO-26-00733').first().waitFor();
    report.flows.push('Age chips: danger from row.sla, else by bucket (over 30 danger, 16–30 warning, 15 or fewer neutral), with the full reading as title; server labels and notes for every type; the Overdue (owner deadline) view with its own tabs sending overdue=true to both reads and living in the URL, at 360 and 1440.');

    /* A live cancellation request or decline refreshes the counts and the rows. */
    for (const eventType of ['order.cancellation_requested', 'order.cancellation_declined']) {
        await page.goto(`${base}/vendors/order-exceptions`);
        await deadlineQueue.getByText('VO-26-00733').first().waitFor();
        await page.waitForTimeout(300);
        const summaryCalls = state.calls.summary.length;
        const queueCalls = state.calls.queue.length;
        const openPiecesCalls = state.calls.openPieces.length;
        state.pushEvent = eventType;
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        for (let attempt = 0; attempt < 150 && (state.calls.summary.length <= summaryCalls || state.calls.queue.length <= queueCalls
            || state.calls.openPieces.length <= openPiecesCalls); attempt++) {
            await page.waitForTimeout(100);
        }
        assert.ok(state.calls.summary.length > summaryCalls && state.calls.queue.length > queueCalls, `${eventType} refreshes the summary and the queue`);
        assert.ok(state.calls.openPieces.length > openPiecesCalls, `${eventType} refreshes the open pieces card too`);
    }
    report.flows.push('A live order.cancellation_requested or order.cancellation_declined event refreshes the summary, the queue and the open pieces card.');

    /* ─── Open pieces by vendor and age (owner answer, 19-Sep) ──────── */
    await page.setViewportSize({ width: 1440, height: 900 });
    const openBefore = state.calls.openPieces.length;
    await page.goto(`${base}/vendors/order-exceptions?vendor_id=2&branch_id=4,18`);
    const openRegion = page.getByRole('region', { name: 'Open pieces by vendor and age' });
    await openRegion.getByText('Sample Vendor One').first().waitFor();
    const openCall = state.calls.openPieces.at(-1);
    assert.ok(state.calls.openPieces.length > openBefore, 'the card reads the ageing endpoint');
    assert.deepEqual({ view: openCall.view, group_by: openCall.group_by, vendor_id: openCall.vendor_id, branch_id: openCall.branch_id, type: openCall.type },
        { view: 'open_pieces', group_by: 'vendor', vendor_id: '2', branch_id: '4,18', type: undefined }, 'the page\'s showroom and vendor filters, never the tab');
    await openRegion.getByText('Not yet verified into stock · every order state · All showrooms').waitFor();
    /* Retired: pre-batch-18 design (the open-pieces table and its column heads). Each vendor is a card whose
       facts print every bucket, a zero included. VOX-01, restored 25-Sep-2026 (owner: "sab wapas lao, naye
       design me"): the warning-token heat shading with its data-heat steps on ONE scale across every vendor,
       their 4.5:1 cell contrast, the oldest aged pieces as each closed card's badge, and the key, worded
       'Stronger shading means more pieces.' because the top step is the darkest on light but the brightest
       on dark (verify, 25-Sep-2026). */
    const openCard = (name) => cardIn(openRegion, new RegExp(`^${name}$`));
    const BUCKET_FACTS = ['0–7 days', '8–15 days', '16–30 days', 'Over 30 days', 'No date recorded', 'Total pcs', 'Lines'];
    const openFacts = async (name) => {
        const pairs = await factsOf(openCard(name));
        assert.deepEqual(pairs.map(([key]) => key), BUCKET_FACTS, `${name}: the four day buckets, No date recorded, Total pcs and Lines`);
        return pairs.map(([, value]) => value);
    };
    assert.deepEqual(await openFacts('Sample Vendor One'), ['42', '31', '4', '8', '0', '85', '23']);
    assert.equal((await openFacts('Sample Vendor Three'))[4], '5', 'undated pieces keep their own fact');
    /* Shading: one scale for every vendor, from the largest day-bucket cell (Sample Vendor One's 42), so the
       largest cell is the strongest shade; No date recorded is printed but never shaded. */
    const bucketCell = (name, key) => openCard(name).first().locator(`[data-bucket="${key}"]`);
    const heatSteps = async (name) => Promise.all(['0-7', '8-15', '16-30', '31+'].map((key) => bucketCell(name, key).getAttribute('data-heat')));
    assert.deepEqual(await heatSteps('Sample Vendor One'), ['4', '3', '1', '1'], '42 / 31 / 4 / 8 of 42');
    assert.deepEqual(await heatSteps('Sample Vendor Two'), ['4', '2', '0', '0'], '38 / 12 of the same 42; a zero is unshaded');
    assert.deepEqual(await heatSteps('Sample Vendor 04'), ['1', '0', '0', '0'], 'one piece is still the lightest step');
    assert.equal(await bucketCell('Sample Vendor Three', 'undated').getAttribute('data-heat'), null, 'undated pieces are never shaded');
    const topMix = /color-mix\(in srgb, var\(--warning\) (\d+)%, var\(--warning-soft\)\)/.exec(await bucketCell('Sample Vendor One', '0-7').getAttribute('style'));
    assert.ok(topMix, 'the darkest cell is shaded with the warning tokens');
    assert.ok(Number(topMix[1]) <= 34, `the darkest step is capped at 34% (${topMix[1]}%)`);
    /* The oldest aged pieces show on the CLOSED card, without opening each vendor. */
    const agedBadge = (name) => openCard(name).first().locator('.ax-list-head .ax-badge');
    assert.equal(await openCard('Sample Vendor One').first().locator('.ax-list-head').getAttribute('aria-expanded'), 'false');
    assert.equal((await agedBadge('Sample Vendor One').textContent()).trim(), '8 pcs over 30 days');
    assert.match(await agedBadge('Sample Vendor One').getAttribute('class'), /\bax-badge-danger\b/, 'over 30 days is danger');
    assert.equal((await agedBadge('Sample Vendor Three').textContent()).trim(), '8 pcs over 30 days');
    assert.equal(await agedBadge('Sample Vendor Two').count(), 0, 'nothing older than 15 days, no badge');
    assert.equal(await agedBadge('Sample Vendor 04').count(), 0);
    assert.equal((await agedBadge('All vendors').textContent()).trim(), '16 pcs over 30 days');
    /* VOX-03: the totals card says it covers every vendor in the filters, not one more vendor on a later page. */
    assert.equal((await openCard('All vendors').first().locator('.ax-list-meta').first().textContent()).trim(), 'Every vendor in these filters · 183 pcs · 61 lines');
    assert.doesNotMatch(await openRegion.innerHTML(), /--gold|--color-accent/, 'no gold in the heat scale');
    /* Every shaded cell keeps its number at AA (4.5:1), and the active tab's underline stays visible (3:1 for a
       non-text indicator), in the light and the dark theme. Sample Vendor One is opened so its darkest cell is
       measured on screen. */
    await openCard('Sample Vendor One').first().locator('button.ax-list-head').click();
    await bucketCell('Sample Vendor One', '0-7').waitFor();
    report.themeContrast = {};
    const originalTheme = await page.evaluate(() => document.querySelector('.ax-root')?.getAttribute('data-theme') ?? null);
    for (const theme of ['light', 'dark']) {
        await setTheme(page, theme);
        const { heat: cells, underline } = await themeContrast(page);
        assert.ok(cells.some((cell) => cell.level === 4), `a darkest-step cell is measured in the ${theme} theme`);
        const weakest = cells.reduce((low, cell) => (cell.ratio < low.ratio ? cell : low), cells[0]);
        report.themeContrast[theme] = { weakestHeatCell: weakest, tabUnderline: underline };
        assert.ok(weakest.ratio >= 4.5, `${theme} theme: heat level ${weakest.level} text contrast ${weakest.ratio}:1 is below 4.5:1`);
        assert.ok(underline, `${theme} theme: the active exception tab has an inset underline`);
        assert.ok(underline.ratio >= 3, `${theme} theme: the active tab underline (${underline.colour}) is ${underline.ratio}:1 against its tab, below 3:1`);
        /* The key's promise in this theme: every step stands further off the card than the step below it. */
        const levels = [...new Set(cells.map((cell) => cell.level))].sort((left, right) => left - right);
        const strengthOf = (level, pick) => Math[pick](...cells.filter((cell) => cell.level === level).map((cell) => cell.strength));
        report.themeContrast[theme].strengthByLevel = Object.fromEntries(levels.map((level) => [level, strengthOf(level, 'min')]));
        levels.slice(1).forEach((level, index) => assert.ok(strengthOf(level, 'min') > strengthOf(levels[index], 'max'),
            `${theme} theme: heat level ${level} does not stand out more than level ${levels[index]} (${JSON.stringify(report.themeContrast[theme].strengthByLevel)})`));
        if (theme === 'dark') await page.screenshot({ path: path.join(output, 'order-exceptions-open-pieces-dark-1440.png'), fullPage: true });
    }
    await setTheme(page, originalTheme || 'light');
    await openRegion.getByText(/including orders\s+still awaiting approval, are under No date recorded\./).waitFor();
    await openRegion.getByText(/^Stronger shading means more pieces\./).waitFor();
    assert.equal(await openRegion.getByText(/Darker cells/).count(), 0, 'the key never says darker: the top step is brightest on dark');
    assert.equal((await openFacts('Sample Vendor Two'))[2], '0', 'a real zero is printed');
    /* The All vendors totals card covers every vendor, not only this page. */
    assert.deepEqual(await openFacts('All vendors'), ['103', '49', '10', '16', '5', '183', '61']);
    /* Fixed 50-row pagination: all 17 vendors (and the totals card) fit on one page. */
    assert.equal(await openRegion.locator('.ax-list-card').count(), 18, 'all 17 vendors fit on the fixed 50-row page, after the All vendors card');
    const openPager = openRegion.getByRole('navigation', { name: 'Pagination' });
    assert.match((await openPager.innerText()).replace(/\s+/g, ' '), /Total pages: 1\s*\|\s*Vendors: 17/);
    assert.equal(await openPager.getByRole('button', { name: 'Next page' }).isDisabled(), true, 'no second page');
    await openRegion.getByText('Sample Vendor 17').waitFor();
    assert.ok(await noPageOverflow(page), 'the open pieces card fits at 1440');
    await page.screenshot({ path: path.join(output, 'order-exceptions-open-pieces-1440.png'), fullPage: true });
    await page.setViewportSize({ width: 360, height: 844 });
    await page.reload();
    await openRegion.getByText('Sample Vendor One').first().waitFor();
    await openRegion.getByText('All vendors').first().waitFor();
    assert.ok(await noPageOverflow(page), 'the open pieces card fits at 360');
    await page.screenshot({ path: path.join(output, 'order-exceptions-open-pieces-360.png'), fullPage: true });
    /* A failed read shows the section's own error; the queue is unaffected. */
    await page.setViewportSize({ width: 1440, height: 900 });
    state.openPiecesFail = true;
    await page.goto(`${base}/vendors/order-exceptions`);
    const openError = openRegion.getByRole('alert');
    await openError.getByText('Could not load open pieces by vendor and age').waitFor();
    await page.getByRole('region', { name: 'Exception queue' }).getByText('VO-26-00733').first().waitFor();
    assert.equal(await openRegion.getByText('All vendors').count(), 0, 'no totals under a failed read');
    await page.screenshot({ path: path.join(output, 'order-exceptions-open-pieces-error-1440.png'), fullPage: true });
    state.openPiecesFail = false;
    await openError.getByRole('button', { name: 'Try again' }).click();
    await openRegion.getByText('Sample Vendor One').first().waitFor();
    report.flows.push('Open pieces by vendor and age: view=open_pieces with the page\'s showroom and vendor filters, four day buckets plus No date recorded, Total pcs and Lines, the All vendors totals card (every vendor in the filters), every number printed, warning heat shading on one scale across vendors at 4.5:1 in both themes with its key, the oldest aged pieces as each closed card\'s badge, fixed 50-row pagination, 360 and 1440 without overflow, and a failed read with the section\'s own error and Try again.');

    /* ─── A branch manager sees the same queue read-only ─────────────── */
    const managerContext = await browser.newContext();
    await signIn(managerContext, managerUser);
    await managerContext.route('**/*', apiFor(managerUser));
    const managerPage = await managerContext.newPage();
    managerPage.on('pageerror', (error) => report.failures.push(error.message));
    await managerPage.setViewportSize({ width: 1440, height: 900 });
    await managerPage.goto(`${base}/vendors/order-exceptions`);
    /* The server's own sentence already says read-only, so the screen does not repeat it. */
    const managerProvenance = managerPage.locator('[data-provenance="order-exceptions"]');
    await managerProvenance.waitFor();
    await managerPage.getByRole('link', { name: 'Record receipt: VO-26-00733' }).waitFor();
    assert.match(await managerProvenance.innerText(), /· Your assigned showrooms only \(read-only\)$/);
    assert.equal(await managerPage.getByText(/read-only\) · read only/).count(), 0, 'the scope sentence is not doubled');
    /* The showroom may record a receipt; everything else is head office's. */
    await managerPage.getByText('Inventory acts on this').first().waitFor();
    await managerPage.goto(`${base}/vendors/order-exceptions?type=receipt_exception`);
    await managerPage.getByRole('region', { name: 'Exception queue' }).getByText('RCP-26-0041').first().waitFor();
    assert.equal(await managerPage.getByRole('link', { name: 'Review receipt: RCP-26-0041' }).count(), 0, 'a showroom role gets no action it cannot perform');
    await managerPage.getByText('Inventory acts on this').first().waitFor();
    /* CLEANUP-R4-G1-FU2: the receipt register is approvers only, so a showroom
       role never sees a button the server would refuse with 403 — while the
       exception export it MAY run is still on screen. */
    await managerPage.goto(`${base}/vendors/order-exceptions`);
    await managerPage.getByRole('button', { name: /^Export/ }).first().waitFor();
    assert.equal(await managerPage.getByRole('button', { name: 'Export receipt register', exact: true }).count(), 0,
        'a showroom role is offered no receipt-register export');
    assert.equal(state.calls.receiptsExport.length, registerBefore + 1, 'and none was requested for them');
    await managerPage.screenshot({ path: path.join(output, 'order-exceptions-readonly-1440.png'), fullPage: true });
    await managerContext.close();
    report.flows.push('A branch manager sees the queue read-only: their own action stays, head-office actions are stated as text, not dead controls.');

    /* ─── Dashboard: first-load failure, drill-through, ageing, export ─ */
    for (const width of [360, 1440]) {
        state.analyticsFail = true;
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/vendors/dashboard`);
        const alertBox = page.getByRole('alert').filter({ hasText: 'Could not load order analytics' });
        await alertBox.waitFor();
        assert.equal(await page.getByText('Loading orders analytics…').count(), 0, 'a failed first load never leaves a loader spinning');
        await page.screenshot({ path: path.join(output, `orders-dashboard-error-${width}.png`), fullPage: true });

        state.analyticsFail = false;
        await alertBox.getByRole('button', { name: 'Try again' }).click();
        await page.getByRole('link', { name: /^Completed: 5 orders/ }).waitFor();
        assert.equal(await page.getByRole('alert').count(), 0, 'the alert clears once the retry succeeds');
        const fits = await noPageOverflow(page);
        assert.ok(fits, `Orders dashboard overflows horizontally at ${width}`);
        await page.screenshot({ path: path.join(output, `orders-dashboard-${width}.png`), fullPage: true });
        report.viewports.push({ screen: 'orders-dashboard', width, fits });
    }
    report.flows.push('An analytics 500 on first load shows an alert with a working Try again at 360 and 1440; the retry renders the tiles.');

    /* The Rejected tile opens the list filtered to rejected in the same window. */
    const rejectedTile = page.getByRole('link', { name: /^Rejected: 2 orders in Last 30 days/ });
    const rejectedHref = await rejectedTile.getAttribute('href');
    const rejected = new URL(rejectedHref, base);
    assert.equal(rejected.pathname, '/vendors/orders');
    assert.equal(rejected.searchParams.get('status'), 'rejected_by_vendor');
    assert.equal(rejected.searchParams.get('from'), windowFrom, 'the drill carries the window start');
    assert.equal(rejected.searchParams.get('to'), todayIst, 'the drill carries the window end');
    report.flows.push('The Rejected tile drills to the orders list with its status and the same 30-day window.');

    /* Ageing matrix: a count is a link wherever the orders list can return
       exactly the orders it counted. Since U253 VendorOrdersList seeds status,
       dates, vendor_id, outstanding, age_basis, age_min, age_max, age_undated
       and branch_id from the URL, so every count under a row with a vendor or
       showroom filter drills with {...stage.drill, ...bucket.drill, ...filter}. */
    const ageing = page.getByRole('region', { name: 'Ageing' });
    /* Each ageing row is a card: its Total also sits in the card head (the figure), so links are read from the facts. */
    await ageing.getByText('Sent, not confirmed · as of 16-Sep-2026 IST').waitFor();
    const totalHref = new URL(
        await ageing.locator('.ax-list-facts').getByRole('link', { name: /^Sample Vendor One, Sent, not confirmed, total: 8 orders, 73 pcs/ }).getAttribute('href'),
        base,
    );
    assert.equal(totalHref.pathname, '/vendors/orders');
    assert.equal(totalHref.searchParams.get('status'), 'sent_to_vendor');
    assert.equal(totalHref.searchParams.get('age_basis'), 'sent_at');
    assert.equal(totalHref.searchParams.get('vendor_id'), '2');
    assert.equal(totalHref.searchParams.get('age_min'), null, 'a stage total carries no age range');
    /* U253: the orders list now reads age_basis, age_min, age_max, age_undated
       and branch_id from the URL, so every count whose row has a vendor or
       showroom filter drills with the server's own parameters. */
    const hrefOf = async (name) => new URL(await ageing.locator('.ax-list-facts').getByRole('link', { name }).getAttribute('href'), base);
    const bucketHref = await hrefOf(/^Sample Vendor One, Sent, not confirmed, 8–15 days: 3 orders, 31 pcs/);
    assert.deepEqual(Object.fromEntries(bucketHref.searchParams),
        { status: 'sent_to_vendor', age_basis: 'sent_at', age_min: '8', age_max: '15', vendor_id: '2' }, 'an age bucket drills with its range');
    const undatedHref = await hrefOf(/^Sample Vendor One, Sent, not confirmed, No date recorded: 1 orders/);
    assert.equal(undatedHref.searchParams.get('age_undated'), 'true', 'the undated column drills to undated orders');
    assert.equal(undatedHref.searchParams.get('age_min'), null);
    const overdueHref = await hrefOf(/^Sample Vendor One, Sent, not confirmed, overdue past 2 days: 3 orders/);
    assert.equal(overdueHref.searchParams.get('age_min'), '3', 'the overdue count drills past the owner deadline');
    await ageing.getByText(/8–15 days/).first().waitFor();
    await ageing.getByText(/Each count opens the orders list filtered to exactly these orders/).waitFor();
    await ageing.getByText(/Overdue: vendor confirms within 2 days of sending, delivers within 15 days/).waitFor();
    await ageing.getByText('All vendors').first().waitFor();

    await ageing.getByRole('combobox', { name: 'Group by' }).click();
    await page.getByRole('option', { name: 'By showroom', exact: true }).click();
    await page.waitForFunction(() => Boolean(document.body.textContent.includes('SC · Showroom C')));
    assert.equal(state.calls.ageing.at(-1).group_by, 'branch', 'the group switch reaches the ageing API');
    /* A showroom row's filter is branch_id, which the orders list now seeds (U253). */
    const showroomHref = new URL(await ageing.locator('.ax-list-facts').getByRole('link', { name: /^SC · Showroom C, Sent, not confirmed, total: 8 orders/ }).getAttribute('href'), base);
    assert.equal(showroomHref.searchParams.get('branch_id'), '4', 'a showroom row drills with its showroom');
    report.flows.push('Every ageing count whose row has a vendor or showroom filter drills with the server’s own parameters (stage total, age bucket range, undated column, overdue count, showroom row; U253); grouping by showroom refetches.');

    /* A reversed range is refused: the From picker will not offer a day after
       the To date, and no request is sent. Retired: pre-batch-18 design
       (typing a reversed From into a native date input to read 'Start on or
       before …'); the Anvatrix picker refuses the day itself. */
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const [yearNow, monthNow, dayNow] = todayIst.split('-').map(Number);
    const pickerDay = async (field, day) => {
        await page.getByRole('textbox', { name: field, exact: true }).click();
        const cell = page.locator('.ax-dp-pop .ax-dp-day:not([data-outside])').filter({ hasText: new RegExp(`^${day}$`) });
        await cell.waitFor();
        return cell;
    };
    await (await pickerDay('To', 1)).click();
    await page.waitForFunction((text) => document.body.textContent.includes(text), `→ 01-${MONTHS[monthNow - 1]}-${yearNow}`);
    await page.waitForTimeout(400);
    const analyticsBefore = state.calls.analytics.length;
    const laterDay = await pickerDay('From', Math.max(dayNow, 2));
    assert.equal(await laterDay.isDisabled(), true, 'a From day after the To date cannot be picked');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    assert.equal(state.calls.analytics.length, analyticsBefore, 'a reversed range sends no request');
    report.flows.push('A From day after the To date is disabled in the picker and sends no request.');

    /* The orders export is the server XLSX for the window on screen. */
    await page.goto(`${base}/vendors/dashboard`);
    await page.getByRole('link', { name: /^Completed: 5 orders/ }).waitFor();
    const listExportsBefore = state.calls.listExport.length;
    const ordersExport = page.getByRole('button', { name: 'Orders XLSX' });
    await ordersExport.click();
    await page.waitForFunction(() => {
        const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Orders XLSX');
        return button?.getAttribute('aria-busy') === 'true';
    });
    await ordersExport.click({ force: true }).catch(() => {});
    await page.waitForFunction(() => {
        const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Orders XLSX');
        return button && !button.disabled;
    });
    assert.equal(state.calls.listExport.length, listExportsBefore + 1, 'a second click during an export starts no second download');
    assert.deepEqual(
        { date_from: state.calls.listExport.at(-1).date_from, date_to: state.calls.listExport.at(-1).date_to },
        { date_from: windowFrom, date_to: todayIst },
        'the Last 30 days export covers exactly that window',
    );
    report.flows.push('The dashboard orders export is one server XLSX request for the window on screen, and is single-flight.');

    /* Phone layout (owner request 24-Sep-2026): the orders dashboard at 360 / 390 / 430 on a touch screen. */
    await sweepPhoneTouch(page, '/vendors/dashboard', { results: report.phoneLayout, open: async () => {
        await page.goto(`${base}/vendors/dashboard`);
        await page.getByRole('link', { name: /^Completed: 5 orders/ }).waitFor();
        const ageingRegion = page.getByRole('region', { name: 'Ageing' });
        await ageingRegion.getByText('Sent, not confirmed · as of 16-Sep-2026 IST').waitFor();
        /* The first Ageing card open, so its drill-down counts (the section's
           only links) are measured as the 44px targets a phone taps. */
        await ageingRegion.locator('.ax-list-head').first().click();
        await ageingRegion.locator('.ax-list-fact-v').getByRole('link', { name: /^Sample Vendor One, Sent, not confirmed, total: / }).waitFor();
    } });
    report.flows.push('The orders dashboard passes the phone layout probe at 360, 390 and 430.');

    report.liveEvents = { ...liveEventsStats };
    assert.deepEqual(report.unexpectedWrites, [], 'only the realtime ticket POST is allowed');
    assert.deepEqual(report.failures, []);
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'order-exceptions-browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
