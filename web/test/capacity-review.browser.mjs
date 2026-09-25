/* Capacity Review screen fixture (W4-03). Every /api call is intercepted with
   synthetic data; nothing reaches a server. Runs at 360 and 1440:
     - readiness shows the exact blocking reason and not-trading showrooms
     - each queue tab shows its total
     - mapping review drawer: Escape on a dirty form prompts through FormDrawer,
       Keep editing preserves the draft, Save posts the reviewed mapping
     - Cancel on a dirty form, then Discard, closes without posting
     - legacy orders (W8-01, owner decision OQ-07): the no-showroom completed
       order is reviewable and is attributed in the same review; a
       not-yet-trading showroom's order cannot be reconciled; an attributed
       order previews, then applies with the unchanged fingerprint; a
       completed order needs an explicit disposition and an attributed
       showroom before any request; outside capacity is refused for a line
       whose category has a pieces norm, naming the fix; the evidence date is
       required when any line is represented in stock; apply posts the
       previewed fingerprint; a completed order's older commitment is marked
       represented and its pieces released; a dirty drawer prompts through
       FormDrawer's discard dialog
     - stock basis (OQ-09, U173): every scope row names what its stock counts
       (all on-hand tags, or an eligibility filter) at every width; the scope
       drawer says the review keeps it, and the review body never carries
       stock_basis
     - stock proof (OQ-08, U175): an interim-completeness showroom reads
       Interim completeness, never certified
     - scope review posts the canonical measurement column and category; a
       scope holding commitments whose starting stock cannot be proven saves
       only after the loss is acknowledged
     - scope remap: preview, acknowledge a lost starting stock (which previews
       again), then apply with the acknowledged preview's fingerprint
     - a branch-scoped role is sent to /unauthorized and never loads readiness
   Read-only rule: the only writes allowed are the mocked review endpoints and
   the realtime ticket POST (helpers/liveEvents.mjs); any other write is
   recorded, refused and fails the run. Evidence goes through
   helpers/evidenceDir.mjs (SUNAAR_QA_EVIDENCE_DIR; default: the canonical
   evidence folder). */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { sweepPhoneLayout } from './helpers/mobile-probe.mjs';
import { DIALOG_CHECKS, settleAnimations } from './helpers/phone-touch.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'capacity-review-failure.png');
const report = { fixtureOnly: true, viewports: [], flows: [], failures: [], unexpectedWrites: [], phoneLayout: [] };

const inventoryUser = { id: 999998, sub: 999998, account_type: 'employee', role: 'inventory', full_name: 'Capacity QA Fixture', branch_ids: [] };
const managerUser = { id: 999997, sub: 999997, account_type: 'employee', role: 'branch_manager', full_name: 'Showroom QA Fixture', branch_ids: [4] };

const unverified = {
    code: 'STOCK_COVERAGE_UNVERIFIED',
    message: 'Stock source completeness is not certified by the source owner for today.',
    action: 'The stock source owner must publish a complete sunaar.stock.v1 manifest for this showroom. This app cannot certify stock itself.',
    details: { proof_state: 'missing' },
};
const branchReadiness = (extra) => ({
    reviewed_scopes: 0, active_scopes: 0, review_required_scopes: 0, fresh_complete_scopes: 0, missing_norm_scopes: 0, unreviewed_norm_slabs: 0,
    legacy_unreconciled_orders: 0, outstanding_commitment_pcs: 0, commitments_complete: false, ordering_enabled: false, warnings: [], ...extra,
});
const readiness = {
    read_only: true, generated_at: '2026-09-15T04:00:00.000Z', snapshot_date: '2026-09-15', certification: 'sunaar.stock.v1',
    ordering_enabled: false, active_mappings: 7, unattributed_legacy_orders: 1,
    branches: [
        branchReadiness({ branch_id: 18, code: 'N18', name: 'Showroom N18', active_since: '2026-08-15',
            proof: { state: 'missing', complete: false, pieces: null, as_of: null, valid_until: null }, unreviewed_norm_slabs: 1,
            blocking: [unverified, { code: 'CAPACITY_SCOPE_NOT_REVIEWED', message: 'This showroom has no active reviewed stock scope.', action: 'Review the showroom’s norm slabs in the Scopes tab.', details: {} }] }),
        branchReadiness({ branch_id: 4, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01',
            proof: { state: 'unverified', complete: false, pieces: 70, as_of: null, valid_until: null }, reviewed_scopes: 2, active_scopes: 1, review_required_scopes: 1,
            legacy_unreconciled_orders: 1, outstanding_commitment_pcs: 5,
            blocking: [{ ...unverified, details: { proof_state: 'unverified' } }],
            warnings: [{ code: 'SCOPE_REVIEW_REQUIRED', message: 'Some scopes need review after a norm slab change.', action: 'Review or remap them in the Scopes tab.', details: { scopes: 1 } }] }),
        // OQ-08: today's fetch returned CHK's rows without a manifest; ordering still waits for a reviewed scope.
        branchReadiness({ branch_id: 21, code: 'CHK', name: 'Interim Showroom', active_since: '2021-04-01',
            proof: { state: 'interim', complete: true, certification: 'interim', pieces: 12, as_of: '2026-09-15T03:30:00.000Z', valid_until: '2026-09-15T18:29:59.000Z' },
            unreviewed_norm_slabs: 1,
            blocking: [{ code: 'CAPACITY_SCOPE_NOT_REVIEWED', message: 'This showroom has no active reviewed stock scope.', action: 'Review the showroom’s norm slabs in the Scopes tab.', details: {} }] }),
    ],
    not_trading_branches: [{ branch_id: 30, code: 'NEWB', name: 'Registered Showroom', active_since: null, state: 'not_trading' }],
};
const productsQueue = {
    type: 'products',
    reason_counts: { MAPPING_RETIRED: 1, NO_MAPPING: 1, CATEGORY_MISMATCH: 0, NORM_PRODUCT_INELIGIBLE: 0, MEASUREMENT_MISSING: 0, NO_SLAB_MATCH: 0, SLAB_AMBIGUOUS: 0 },
    data: [
        { vendor_product_id: 3, vendor_id: 2, vendor_name: 'Sample Vendor One', name: 'Edited Ring', vendor_tag_id: 'RG-4471', master_category: 'gold-plain',
            measurement_basis: 'net_weight_g', measurement: 6, reason: 'MAPPING_RETIRED',
            mapping: { id: 9, is_active: false, norm_product_id: 6, norm_product_name: 'Rings', norm_category: 'gold-plain' },
            suggested_norm_products: [
                { id: 6, name: 'Rings', main_category: 'gold-plain', slab_resolution: { slab_id: 11, min_weight: 5, max_weight: 10, is_top: true } },
                { id: 26, name: 'Chains', main_category: 'gold-plain', slab_resolution: { code: 'SLAB_AMBIGUOUS', slab_ids: [27, 28] } },
                { id: 36, name: 'Light Rings', main_category: 'gold-plain', slab_resolution: { slab_id: 41, min_weight: 4, max_weight: 8, is_top: false } },
            ] },
        { vendor_product_id: 30, vendor_id: 2, vendor_name: 'Sample Vendor Two', name: 'Unmapped Ring', vendor_tag_id: 'SV-208', master_category: 'gold-plain',
            measurement_basis: 'net_weight_g', measurement: 7, reason: 'NO_MAPPING', mapping: null,
            suggested_norm_products: [{ id: 6, name: 'Rings', main_category: 'gold-plain', slab_resolution: { slab_id: 11, min_weight: 5, max_weight: 10 } }] },
    ],
    pagination: { page: 1, perPage: 15, total: 2, pages: 1 },
};
const ringSlab = (id, min, max, isTop) => ({ id, product_id: 6, product_name: 'Rings', main_category: 'gold-plain', min_weight: min, max_weight: max, is_top: isTop });
/* Scope rows carry the reviewed stock basis (OQ-09, orderCapacity.service.js
   listCapacityReviewQueue): TEST's 0-5 g slab counts eligible tags only,
   TEST's 5-10 g slab all on-hand tags, and N18's slab has no scope yet. */
const scopeOf = (extra) => ({ state: 'review_required', stock_state: 'unavailable', norm_product_id: 6, upper_inclusive: false, measurement_basis: 'net_weight_g',
    stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW', stock_category_value: 'gold-plain', reviewed_at: '2026-09-01T05:00:00.000Z',
    stock_basis: 'on_hand_all_tags', stock_eligibility_column: null, stock_eligible_values: null, ...extra });
const scopesQueue = {
    type: 'scopes', branch_id: null,
    reason_counts: { SCOPE_SLAB_CHANGED: 0, SCOPE_REVIEW_REQUIRED: 2, SCOPE_INACTIVE_WITH_OBLIGATIONS: 0, NORM_PRODUCT_INELIGIBLE: 0, NORM_MISSING: 0, SCOPE_NOT_REVIEWED: 1 },
    data: [
        { key: '4:7', reason: 'SCOPE_REVIEW_REQUIRED', branch: { id: 4, code: 'TEST', name: 'Fixture Showroom' }, slab: ringSlab(7, 0, 5, false),
            canonical_category: 'gold-plain', measurement_basis: 'net_weight_g', expected_measurement_column: 'NW', norm_pcs: 100,
            scope: scopeOf({ id: 8, min_weight: 0, max_weight: 10, stock_basis: 'eligible_tags', stock_eligibility_column: 'MFG_Type', stock_eligible_values: ['CAST', 'HANDMADE'] }),
            outstanding_pcs: 6, remap_targets: [{ scope_id: 12, norm_slab_id: 11, product_name: 'Rings', min_weight: 5, max_weight: 10, upper_inclusive: true }] },
        { key: '4:11', reason: 'SCOPE_REVIEW_REQUIRED', branch: { id: 4, code: 'TEST', name: 'Fixture Showroom' }, slab: ringSlab(11, 5, 10, true),
            canonical_category: 'gold-plain', measurement_basis: 'net_weight_g', expected_measurement_column: 'NW', norm_pcs: 40,
            scope: scopeOf({ id: 12, min_weight: 5, max_weight: 10, upper_inclusive: true }), outstanding_pcs: 0, remap_targets: [] },
        { key: '18:11', reason: 'SCOPE_NOT_REVIEWED', branch: { id: 18, code: 'N18', name: 'Showroom N18' }, slab: ringSlab(11, 5, 10, true),
            canonical_category: 'gold-plain', measurement_basis: 'net_weight_g', expected_measurement_column: 'NW', norm_pcs: 20, scope: null, outstanding_pcs: null, remap_targets: [] },
    ],
    pagination: { page: 1, perPage: 15, total: 3, pages: 1 },
};
const ELIGIBLE_BASIS = 'Eligible tags only: MFG_Type = CAST or HANDMADE';
const ALL_TAGS_BASIS = 'All on-hand tags';
/* Legacy rows in the current server shape (orderCapacity.service.js
   listCapacityReviewQueue, W8-01 / OQ-07). VO-26-00077 is a completed order
   recorded with no showroom: it is reviewable, and the review attributes it. */
const legacyQueue = {
    type: 'legacy', branch_id: null, unattributed_orders: 1,
    // U200 (b): closed showrooms, offered only for a history-only attribution.
    closed_branches: [{ id: 5, code: 'SHUT', name: 'Closed Showroom', closed: true, history_only: true }],
    data: [
        { order_id: 77, order_no: 'VO-26-00077', status: 'completed', order_type: 'catalog', branch: null, vendor: { id: 9, name: 'Sample Vendor Three' },
            created_at: '2026-01-02T06:00:00.000Z', submitted_at: null, completed_at: '2026-01-20T06:00:00.000Z', line_count: 3, unreconciled_lines: 3, unreconciled_pcs: 25,
            disposed_lines: 0, retirable_lines: 0, retirable_pcs: 0, code: 'LEGACY_ORDER_BRANCH_UNATTRIBUTED', needs_attribution: true, represented_allowed: true,
            reviewable: true, review_blocked_code: null },
        { order_id: 99, order_no: 'VO-26-00099', status: 'sent_to_vendor', order_type: 'catalog', branch: { id: 4, code: 'TEST', name: 'Fixture Showroom', attributed: false },
            vendor: { id: 2, name: 'Sample Vendor One' }, created_at: '2026-09-01T06:00:00.000Z', submitted_at: '2026-09-01T06:30:00.000Z', completed_at: null,
            line_count: 2, unreconciled_lines: 2, unreconciled_pcs: 5, disposed_lines: 0, retirable_lines: 0, retirable_pcs: 0, code: 'LEGACY_COMMITMENTS_UNRECONCILED',
            needs_attribution: false, represented_allowed: false, reviewable: true, review_blocked_code: null },
        { order_id: 131, order_no: 'VO-26-00131', status: 'sent_to_vendor', order_type: 'catalog', branch: { id: 31, code: 'FUTR', name: 'Future Showroom', attributed: false },
            vendor: { id: 2, name: 'Sample Vendor One' }, created_at: '2026-09-02T06:00:00.000Z', submitted_at: '2026-09-02T06:30:00.000Z', completed_at: null,
            line_count: 1, unreconciled_lines: 1, unreconciled_pcs: 1, disposed_lines: 0, retirable_lines: 0, retirable_pcs: 0, code: 'LEGACY_COMMITMENTS_UNRECONCILED',
            needs_attribution: false, represented_allowed: false, reviewable: false, review_blocked_code: 'BRANCH_NOT_TRADING' },
        // BUGB-06: completed, every line committed during the cutover review, 6 pcs no receipt can release.
        { order_id: 140, order_no: 'VO-26-00140', status: 'completed', order_type: 'catalog', branch: { id: 4, code: 'TEST', name: 'Fixture Showroom', attributed: true },
            vendor: { id: 2, name: 'Sample Vendor One' }, created_at: '2026-08-20T06:00:00.000Z', submitted_at: '2026-08-20T06:30:00.000Z', completed_at: '2026-09-10T06:00:00.000Z',
            line_count: 1, unreconciled_lines: 0, unreconciled_pcs: 0, disposed_lines: 0, retirable_lines: 1, retirable_pcs: 6, code: 'LEGACY_COMMITMENTS_OUTSTANDING',
            needs_attribution: false, represented_allowed: true, reviewable: true, review_blocked_code: null },
    ],
    pagination: { page: 1, perPage: 15, total: 4, pages: 1 },
};
/* The legacy review service's per-line contract. Order 77: a ring with a
   reviewed scope, an unmapped Others line (Others has no pieces norm) and an
   unmapped PJWS line (PJWS has one). Order 99: two open ring lines. Order 140:
   one older commitment with 6 pcs outstanding. An open order's lines default
   to commit (the drawer does not send it); a completed order has no default. */
const LEGACY_ORDERS = {
    77: { completed: true, lines: [
        { id: 771, name: 'Fixture Ring', pcs: 20, scopeId: 12, resolution: null, allowed: ['commit', 'represented_before_cutover'], outside: 'LEGACY_LINE_HAS_PIECES_NORM' },
        { id: 772, name: 'Old Others item', pcs: 3, scopeId: null, resolution: 'PRODUCT_MAPPING_MISSING', allowed: ['represented_before_cutover', 'not_capacity_relevant'], outside: null },
        { id: 773, name: 'Old PJWS item', pcs: 2, scopeId: null, resolution: 'PRODUCT_MAPPING_MISSING', allowed: ['represented_before_cutover'], outside: 'LEGACY_LINE_HAS_PIECES_NORM' },
    ] },
    99: { completed: false, lines: [
        { id: 991, name: 'Open Ring A', pcs: 3, scopeId: 12, resolution: null, allowed: ['commit'], outside: 'LEGACY_LINE_HAS_PIECES_NORM' },
        { id: 992, name: 'Open Ring B', pcs: 2, scopeId: 12, resolution: null, allowed: ['commit'], outside: 'LEGACY_LINE_HAS_PIECES_NORM' },
    ] },
    140: { completed: true, lines: [
        { id: 1401, name: 'Delivered ring', pcs: 6, scopeId: 12, resolution: null, allowed: ['commit', 'represented_before_cutover'], outside: 'LEGACY_LINE_HAS_PIECES_NORM', held: true },
    ] },
};
const legacyReviewOf = (orderId, body) => {
    const order = LEGACY_ORDERS[orderId];
    const chosen = (id) => (body.lines || []).find((line) => line.order_line_id === id)?.disposition || body.disposition || (order.completed ? null : 'commit');
    const lines = order.lines.map((spec) => {
        const disposition = chosen(spec.id);
        const code = disposition == null ? 'LEGACY_DISPOSITION_REQUIRED' : spec.allowed.includes(disposition) ? null
            : disposition === 'commit' ? spec.resolution : disposition === 'not_capacity_relevant' ? spec.outside : 'LEGACY_REPRESENTED_REQUIRES_COMPLETED';
        if (spec.held) {
            const retire = !code && disposition === 'represented_before_cutover';
            return { order_line_id: spec.id, name: spec.name, pcs: spec.pcs, disposition, allowed_dispositions: spec.allowed, code, resolution_code: null,
                scope_id: 12, committed_pcs: 6, reflected_pcs: retire ? 6 : 0, holds_commitment: true, commitment_id: 900, cancelled_pcs: 0, outstanding_pcs: 6,
                records: code ? null : (retire ? 'retired_commitment' : 'existing_commitment') };
        }
        const commitment = !code && disposition !== 'not_capacity_relevant' && spec.scopeId != null;
        return { order_line_id: spec.id, name: spec.name, pcs: spec.pcs, disposition, allowed_dispositions: spec.allowed, code, resolution_code: spec.resolution,
            scope_id: spec.scopeId, committed_pcs: commitment ? spec.pcs : null, reflected_pcs: commitment ? (disposition === 'represented_before_cutover' ? spec.pcs : 0) : null,
            holds_commitment: false, commitment_id: null, cancelled_pcs: null, outstanding_pcs: null, records: code ? null : (commitment ? 'commitment' : 'audit_event') };
    });
    /* U200 (b): attributing to the closed showroom is history only — the
       server's closedShowroomLegacyPlan strips 'commit' from every line and
       blocks any line that still asks for it with LEGACY_BRANCH_CLOSED_HISTORY_ONLY
       (backend/src/services/orderCapacity.service.js:1225, 1247-1251). */
    const closed = Number(body.attributed_branch_id) === 5;
    const planned = closed ? lines.map((line) => {
        const allowed = line.allowed_dispositions.filter((value) => value !== 'commit');
        if (line.disposition === 'commit') {
            return { ...line, allowed_dispositions: allowed, code: line.code || 'LEGACY_BRANCH_CLOSED_HISTORY_ONLY', records: null,
                committed_pcs: null, reflected_pcs: null };
        }
        return { ...line, allowed_dispositions: allowed,
            ...(line.records === 'commitment' ? { records: 'audit_event', committed_pcs: null, reflected_pcs: null } : {}) };
    }) : lines;
    const { reason: _reason, apply: _apply, expected_fingerprint: _fingerprint, ...decision } = body;
    const fingerprint = createHash('sha256').update(JSON.stringify({ orderId, decision })).digest('hex');
    const blocked = planned.filter((entry) => entry.code).map(({ order_line_id: id, disposition, code, resolution_code: resolution }) => ({ order_line_id: id, disposition, code, resolution_code: resolution }));
    return { order_id: orderId, status: order.completed ? 'completed' : 'sent_to_vendor',
        branch: closed ? { id: 5, code: 'SHUT', attributed: true, closed: true, history_only: true } : { id: 4, code: 'TEST', attributed: orderId === 77 },
        attributed_branch_id: body.attributed_branch_id ?? null,
        evidence_date: planned.some((entry) => entry.disposition === 'represented_before_cutover') ? body.evidence_date : null, ready: !blocked.length, blocked,
        summary: {}, reconciled_lines: 0, fingerprint, lines: planned };
};
const remapLine = (id, lineId, pcs, measurement, moves, mode) => ({ commitment_id: id, order_id: 99, order_no: 'VO-26-00099', order_line_id: lineId, remaining_pcs: pcs, measurement, moves,
    from_scope_id: 8, from_norm_slab_id: 7, to_scope_id: moves ? 12 : 8, to_norm_slab_id: moves ? 11 : 7,
    to_slab: moves ? { min_weight: 5, max_weight: 10, is_top: true } : { min_weight: 0, max_weight: 5, is_top: false }, baseline_mode: mode });
const remapPreview = (acknowledged) => ({
    dry_run: true, scope_id: 8, branch_id: 4, source_norm_slab_id: 7, target_norm_slab_id: null, outstanding_pcs: 5, staying_pcs: 1,
    targets: [{ scope_id: 12, norm_slab_id: 11, min_weight: 5, max_weight: 10, is_top: true, moving_pcs: 5, outstanding_before: 4, outstanding_after: 9 }],
    target_scope_id: 12, target_outstanding_before: 4, target_outstanding_after: 9,
    baseline_loss: { commitments: 2, pcs: 5 }, requires_acknowledgement: true, acknowledge_baseline_loss: acknowledged,
    fingerprint: acknowledged ? 'fp-remap-acknowledged' : 'fp-remap-1',
    commitments: [remapLine(101, 991, 3, 6, true, 'unavailable'), remapLine(102, 992, 2, 7.5, true, 'unavailable'), remapLine(103, 993, 1, 3, false, 'unavailable_before')],
});

const calls = { mapping: [], scope: [], legacy: [], remap: [], readiness: 0, queue: [] };
const apiFor = (user) => async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api')) {
        if (url.origin !== new URL(base).origin) return route.abort();
        return route.continue();
    }
    /* The realtime ticket POST (and its stream) is the one write every page
       makes; it is answered before the no-mutation rule below. */
    const live = answerLiveEvents(route); if (live) return live;
    const post = request.method() === 'POST';
    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ json: { user } });
    if (url.pathname === '/api/vendors/orders/capacity/readiness') { calls.readiness += 1; return route.fulfill({ json: readiness }); }
    if (url.pathname === '/api/vendors/orders/capacity/review-queue') {
        calls.queue.push(Object.fromEntries(url.searchParams));
        return route.fulfill({ json: { products: productsQueue, scopes: scopesQueue, legacy: legacyQueue }[url.searchParams.get('type')] });
    }
    if (url.pathname === '/api/stock/columns') return route.fulfill({ json: { columns: ['Product', 'NW', 'Carat', 'TagId'] } });
    if (post && url.pathname === '/api/vendors/orders/capacity/mappings/review') {
        calls.mapping.push(request.postDataJSON());
        return route.fulfill({ json: { data: { id: 55, vendor_id: 2, vendor_product_id: 3, norm_product_id: 6, slab_resolution: { slab_id: 11 } } } });
    }
    if (post && url.pathname === '/api/vendors/orders/capacity/scopes/review') {
        const body = request.postDataJSON();
        calls.scope.push(body);
        if (body.norm_slab_id === 7 && body.acknowledge_baseline_loss !== true) {
            return route.fulfill({ status: 409, json: { code: 'SCOPE_REVIEW_BASELINE_WOULD_BE_LOST',
                message: 'Starting stock for 1 commitment (1 pcs) cannot be proven for the new slab interval. Acknowledge this to review the scope anyway; their receipts will then need independent evidence.',
                details: { scope_id: 8, commitment_ids: [103], pcs: 1 } } });
        }
        return route.fulfill({ json: { data: { id: 21, republish: { republished: false, code: 'STOCK_PROOF_INCOMPLETE' } } } });
    }
    if (post && url.pathname === '/api/vendors/orders/capacity/scopes/8/remap') {
        const body = request.postDataJSON();
        calls.remap.push(body);
        if (body.apply === true) {
            if (body.expected_fingerprint !== 'fp-remap-acknowledged' || body.acknowledge_baseline_loss !== true) {
                return route.fulfill({ status: 409, json: { code: 'REMAP_PREVIEW_CHANGED', message: 'The commitments or scopes changed since the preview. Preview the remap again.', details: {} } });
            }
            return route.fulfill({ json: { ...remapPreview(true), dry_run: false, moved: 2 } });
        }
        return route.fulfill({ json: remapPreview(body.acknowledge_baseline_loss === true) });
    }
    const review = url.pathname.match(/^\/api\/vendors\/orders\/(77|99|140)\/commitments\/review$/);
    if (post && review) {
        const orderId = Number(review[1]);
        const body = request.postDataJSON();
        calls.legacy.push({ orderId, body });
        const result = legacyReviewOf(orderId, body);
        if (body.apply === true) {
            if (!result.ready) return route.fulfill({ status: 409, json: { code: 'LEGACY_DISPOSITION_BLOCKED', message: 'Some lines cannot take the chosen disposition.', details: { lines: result.blocked } } });
            if (body.expected_fingerprint !== result.fingerprint) return route.fulfill({ status: 409, json: { code: 'LEGACY_PREVIEW_CHANGED', message: 'Run the legacy review preview again; the source or mapping changed.', details: {} } });
            return route.fulfill({ json: { dry_run: false, ...result } });
        }
        return route.fulfill({ json: { dry_run: true, ...result } });
    }
    /* No-mutation rule: any other write is recorded, refused and fails the run. */
    if (!['GET', 'HEAD'].includes(request.method())) {
        report.unexpectedWrites.push(`${request.method()} ${url.pathname}`);
        return route.fulfill({ status: 405, json: { message: 'Synthetic fixture refuses unexpected writes' } });
    }
    return route.fulfill({ json: { data: [], rows: [], resources: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 } } });
};
const choose = async (page, scope, name, option) => {
    await press(scope.getByRole('combobox', { name, exact: true }));
    await page.getByRole('option', { name: option, exact: true }).click();
};
const applyEnabled = (page) => page.waitForFunction(() => {
    const button = [...document.querySelectorAll('[role="dialog"] button')].find((node) => node.textContent.trim() === 'Apply reconciliation');
    return button && !button.disabled;
});
const signIn = async (context, user) => context.addInitScript((account) => {
    localStorage.setItem('sunaar.token', 'isolated-capacity-review-fixture');
    localStorage.setItem('sunaar.user', JSON.stringify(account));
}, user);
const noPageOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
/* Anvatrix record cards keep each row's actions in a collapsed body: open the
   row (its disclosure head) before pressing one of its actions. */
const reveal = async (button) => {
    const card = button.locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " ax-list-card ")][1]');
    if (await card.count() && await card.getAttribute('data-open') !== 'true') {
        await card.locator('xpath=./button[contains(@class, "ax-list-head")]').click();
    }
    return button;
};
const press = async (button) => (await reveal(button)).click();
/* The evidence date is an anvatrix DateField (a read-only field opening a
   month calendar), not a native date input: step to the month, pick the day. */
const EVIDENCE_DATE_LABEL = 'Stock evidence date (required)';
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pickDate = async (page, scope, label, ymd) => {
    const [year, month, day] = ymd.split('-').map(Number);
    await scope.getByRole('textbox', { name: label, exact: true }).click();
    const head = page.locator('.ax-dp-switch').last();
    await head.waitFor();
    for (let step = 0; step < 36; step += 1) {
        const [name, shownYear] = (await head.innerText()).trim().split(/\s+/);
        const shown = Number(shownYear) * 12 + MONTHS_SHORT.indexOf(name), wanted = year * 12 + month - 1;
        if (shown === wanted) break;
        await page.getByRole('button', { name: shown > wanted ? 'Previous month' : 'Next month', exact: true }).last().click();
    }
    await page.locator('.ax-dp-day:not([data-outside])').filter({ hasText: new RegExp(`^${day}$`) }).last().click();
};
/* Escape on an open option list closes that list only; the dirty drawer
   under it must stay open without asking to discard. A breach is recorded
   (asserted at the end) and the draft is kept so the rest still runs. */
const pickerFindings = [];
const escapePicker = async (page, where) => {
    await page.keyboard.press('Escape');
    const discard = page.getByRole('alertdialog');
    if (await discard.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
        pickerFindings.push(`${where}: Escape on the open option list also asked to discard the drawer`);
        await discard.getByRole('button', { name: 'Keep editing', exact: true }).click();
        await discard.waitFor({ state: 'hidden' });
    }
    if (await page.getByRole('listbox').count()) {
        pickerFindings.push(`${where}: Escape left the option list open`);
        await page.keyboard.press('Escape');
    }
};
/* A queue row is a record card named by its title (order no, "TEST · Rings");
   the old per-row aria-labels ("VO-26-00077: attribute…") are scoped to it. */
const cardOf = (scope, title, hasText) => {
    let found = scope.locator('.ax-list-card').filter({ has: scope.page().locator('.ax-list-title', { hasText: title }) });
    if (hasText) found = found.filter({ has: scope.page().locator('.ax-list-meta', { hasText }) });
    return found;
};
const fitsDrawer = (drawer) => drawer.evaluate((element) => element.scrollWidth <= element.clientWidth);
/* Phone layout (owner request 24-Sep-2026): on the phone run (a touch
   context) the state on screen is resized through 360 / 390 / 430 and held to
   the owner's alignment rules, then put back at the run's own width. A page
   state (not a drawer) is then loaded afresh at that width - `ready` names
   what it waits for - so the flow carries on from a page that was never
   resized under it. */
const phoneSweep = async (page, width, label, { ready, ...options } = {}) => {
    if (width >= 768) return;
    await sweepPhoneLayout(page, label, { results: report.phoneLayout, open: () => settleAnimations(page), ...options });
    await page.setViewportSize({ width, height: 900 });
    if (ready) {
        await page.reload();
        await ready();
    }
    await settleAnimations(page);
};

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    /* One context per width: the phone run is a touch device (the anvatrix
       layer sizes controls to 44px for a coarse pointer, as on a real phone). */
    const openPage = async (width) => {
        const phone = width < 768;
        const context = await browser.newContext({ hasTouch: phone, isMobile: phone, viewport: { width, height: 900 } });
        await signIn(context, inventoryUser);
        await context.route('**/*', apiFor(inventoryUser));
        const opened = await context.newPage();
        // A cold Vite transforms every module on the first load.
        opened.setDefaultNavigationTimeout(90000);
        opened.on('pageerror', (error) => report.failures.push(error.message));
        // window.confirm and friends are forbidden: FormDrawer / ConfirmDialog only.
        opened.on('dialog', (dialog) => { report.failures.push(`native dialog: ${dialog.type()}`); dialog.dismiss(); });
        return opened;
    };
    let page;

    for (const width of [360, 1440]) {
        if (page) await page.context().close();
        page = await openPage(width);
        await page.goto(`${base}/vendors/capacity-review`);
        const readinessRegion = page.getByRole('region', { name: 'Ordering readiness' });
        await readinessRegion.getByText('Stock source completeness is not certified by the source owner for today.').first().waitFor();
        await readinessRegion.getByText(/Ordering is blocked in every trading showroom/).waitFor();
        await readinessRegion.getByText('Not counted, not yet trading: NEWB (no opening date).').waitFor();
        // OQ-08: an interim-completeness proof is labelled as such, never "Certified today".
        await readinessRegion.getByText('Interim completeness', { exact: true }).first().waitFor();
        assert.equal(await readinessRegion.getByText('Certified today', { exact: true }).count(), 0, `interim proof never reads certified at ${width}`);
        const queue = page.getByRole('region', { name: 'Review queue' });
        const productsTab = queue.getByRole('tab', { name: 'Products' });
        await productsTab.waitFor();
        assert.equal(await productsTab.getAttribute('aria-selected'), 'true');
        // Each tab names its own total, as in the approved design.
        await queue.getByRole('tab', { name: 'Products 2', exact: true }).waitFor();
        await queue.getByRole('tab', { name: 'Scopes 3', exact: true }).waitFor();
        await queue.getByRole('tab', { name: 'Legacy orders 4', exact: true }).waitFor();
        await queue.getByText('Mapping retired after a product change').first().waitFor();
        const pageFits = await noPageOverflow(page);
        assert.ok(pageFits, `Page overflows horizontally at ${width}`);
        await page.screenshot({ path: path.join(output, `capacity-review-${width}.png`), fullPage: true });
        await phoneSweep(page, width, 'capacity review, products', { ready: () => queue.getByText('Mapping retired after a product change').first().waitFor() });

        // Mapping review: a dirty Escape prompts through FormDrawer and Keep editing keeps the draft.
        const mappingCount = calls.mapping.length;
        await press(queue.getByRole('button', { name: 'Review mapping' }).first());
        const drawer = page.getByRole('dialog', { name: 'Review Norm Mapping' });
        await drawer.getByRole('combobox', { name: 'Norm product' }).click();
        // A top slab owns its maximum; any other slab reads "under" its maximum.
        await page.getByRole('option', { name: 'Light Rings · falls in 4.000 to under 8.000 g' }).waitFor();
        await page.getByRole('option', { name: 'Chains · more than one slab' }).waitFor();
        await page.getByRole('option', { name: 'Rings · falls in 5.000 to 10.000 g' }).click();
        await drawer.getByLabel('Review reason').fill('Product edit reviewed for the 5 g slab');
        assert.ok(await fitsDrawer(drawer), `Drawer overflows at ${width}`);
        const save = drawer.getByRole('button', { name: 'Save mapping' });
        const saveBox = await save.boundingBox();
        if (width < 768) assert.ok(saveBox.height >= 44, `Save mapping touch target at ${width}`);
        await page.screenshot({ path: path.join(output, `capacity-review-mapping-${width}.png`), fullPage: true });
        await phoneSweep(page, width, 'mapping review drawer', { checks: DIALOG_CHECKS });
        await page.keyboard.press('Escape');
        const discard = page.getByRole('alertdialog', { name: 'Discard mapping review?' });
        await discard.getByRole('button', { name: 'Keep editing' }).click();
        await discard.waitFor({ state: 'hidden' });
        assert.equal(await drawer.getByLabel('Review reason').inputValue(), 'Product edit reviewed for the 5 g slab', 'Keep editing preserves the draft');
        await save.click();
        await drawer.waitFor({ state: 'hidden' });
        assert.equal(calls.mapping.length, mappingCount + 1);
        assert.deepEqual(calls.mapping.at(-1), { vendor_id: 2, vendor_product_id: 3, norm_product_id: 6, reason: 'Product edit reviewed for the 5 g slab' });

        // Cancel on a dirty form, then Discard, closes without posting.
        await press(queue.getByRole('button', { name: 'Review mapping' }).first());
        await drawer.getByLabel('Review reason').fill('Draft that will be discarded');
        await drawer.getByRole('button', { name: 'Cancel' }).click();
        await page.getByRole('alertdialog', { name: 'Discard mapping review?' }).getByRole('button', { name: 'Discard' }).click();
        await drawer.waitFor({ state: 'hidden' });
        assert.equal(calls.mapping.length, mappingCount + 1, 'a discarded draft posts nothing');

        // Legacy orders: the no-showroom completed order is attributed in the review; a not-trading showroom's order stays disabled.
        await queue.getByRole('tab', { name: 'Legacy orders' }).click();
        await queue.getByText('No showroom on this order').first().waitFor();
        const attribute = cardOf(queue, /^VO-26-00077$/).getByRole('button', { name: 'Attribute showroom', exact: true });
        assert.equal(await attribute.isDisabled(), false, 'the no-showroom order is attributed in the review, not blocked');
        assert.equal(await cardOf(queue, /^VO-26-00077$/).locator('.ax-list-actions button:disabled').count(), 0, 'the no-showroom order has no disabled action');
        assert.equal(await cardOf(queue, /^VO-26-00131$/).locator('.ax-list-actions').getByRole('button').isDisabled(), true, 'a not-trading showroom order cannot be reconciled');
        await queue.getByText('This showroom has not started trading, so its order cannot be reconciled yet.').first().waitFor();
        await queue.getByText(/1 orders have no showroom/).waitFor();
        await queue.getByText('Attribute the showroom it was placed for, then choose each line’s disposition.').first().waitFor();
        await queue.getByText('Completed, still counted as incoming').first().waitFor();
        await queue.getByText('No receipt can release these older commitments. Mark the pieces represented in stock once you confirm them.').first().waitFor();
        await queue.getByText('0 of 1 lines · 0 pcs · 1 committed lines still incoming (6 pcs)').first().waitFor();
        assert.ok(await noPageOverflow(page), `Legacy tab overflows at ${width}`);
        await page.screenshot({ path: path.join(output, `capacity-review-legacy-${width}.png`), fullPage: true });
        await phoneSweep(page, width, 'capacity review, legacy orders', { ready: () => queue.getByText('No showroom on this order').first().waitFor() });

        // An open order: commit is the default and is not sent; preview, then apply with the previewed fingerprint.
        // Rows run 77, 99, 131, 140: VO-26-00099's action is the first Preview reconciliation button.
        await press(cardOf(queue, /^VO-26-00099$/).getByRole('button', { name: 'Preview reconciliation' }));
        const legacyDrawer = page.getByRole('dialog', { name: 'Reconcile Legacy Order' });
        const applyLegacy = legacyDrawer.getByRole('button', { name: 'Apply reconciliation' });
        assert.equal(await applyLegacy.isDisabled(), true, 'apply needs a preview first');
        await legacyDrawer.getByLabel('Reconciliation reason').fill('Legacy order reviewed against the vendor invoice');
        await legacyDrawer.getByRole('button', { name: 'Preview reconciliation' }).click();
        await legacyDrawer.getByText(/2 lines will hold/).waitFor();
        assert.ok(await fitsDrawer(legacyDrawer), `Legacy drawer overflows at ${width}`);
        await applyEnabled(page);
        await applyLegacy.click();
        await legacyDrawer.waitFor({ state: 'hidden' });
        const [previewCall, applyCall] = calls.legacy.slice(-2);
        const openDecision = { reason: 'Legacy order reviewed against the vendor invoice' };
        assert.deepEqual(previewCall, { orderId: 99, body: openDecision });
        assert.deepEqual(applyCall, { orderId: 99, body: { ...openDecision, apply: true, expected_fingerprint: legacyReviewOf(99, openDecision).fingerprint } });

        // A completed order: attribution and an explicit disposition come first; nothing is sent without them.
        const before = calls.legacy.length;
        await press(attribute);
        await legacyDrawer.getByText('Not recorded on the order').waitFor();
        await legacyDrawer.getByText('A completed order has no default. Choose what its lines are; change single lines in the preview.').waitFor();
        await legacyDrawer.getByLabel('Reconciliation reason').fill('January invoice; pieces counted in TEST stock');
        await legacyDrawer.getByRole('button', { name: 'Preview reconciliation' }).click();
        await legacyDrawer.getByText('Choose the showroom this order was placed for.').waitFor();
        // U200 (b): a closed showroom is offered for attribution, labelled history only.
        await legacyDrawer.getByRole('combobox', { name: 'Attribute to showroom', exact: true }).click();
        await page.getByRole('option', { name: 'SHUT · Closed showroom · history only', exact: true }).waitFor();
        await escapePicker(page, `legacy attribution picker at ${width}`);
        await choose(page, legacyDrawer, 'Attribute to showroom', 'TEST · Fixture Showroom');
        await legacyDrawer.getByRole('button', { name: 'Preview reconciliation' }).click();
        await legacyDrawer.getByText('Choose a disposition. A completed order has none by default.').first().waitFor();
        assert.equal(calls.legacy.length, before, 'no request without a showroom and a disposition');

        // CLEANUP-R1-G2-FU4: attributed to the closed showroom with the default
        // 'Commit as incoming', every line is blocked. The reviewer reads a
        // sentence, never the machine code the server sends.
        await choose(page, legacyDrawer, 'Attribute to showroom', 'SHUT · Closed showroom · history only');
        await choose(page, legacyDrawer, 'Disposition', 'Commit as incoming');
        await legacyDrawer.getByRole('button', { name: 'Preview reconciliation' }).click();
        await legacyDrawer.getByText('SHUT has closed. The order is attributed to it for history only: no line can be committed and nothing counts against any capacity scope.').waitFor();
        await legacyDrawer.getByText('This showroom has closed: the order is kept for history only, so no line can be committed. Choose represented in stock or outside capacity', { exact: true }).first().waitFor();
        assert.equal(await page.getByText('LEGACY_BRANCH_CLOSED_HISTORY_ONLY').count(), 0, 'the raw machine code never reaches the reviewer');
        assert.equal(await applyLegacy.isDisabled(), true, 'a history-only order with commit lines cannot be applied');
        await choose(page, legacyDrawer, 'Attribute to showroom', 'TEST · Fixture Showroom');

        // Outside capacity for every line: only the Others line can take it; the PJWS line names what to fix first.
        await choose(page, legacyDrawer, 'Disposition', 'Outside capacity (no pieces norm)');
        await legacyDrawer.getByRole('button', { name: 'Preview reconciliation' }).click();
        await legacyDrawer.getByText('2 lines cannot take their disposition. Choose another one for each marked line, then preview again.').waitFor();
        await legacyDrawer.getByText('Its category has a pieces norm, so it counts toward capacity. Fix first: no reviewed norm mapping.').waitFor();
        await legacyDrawer.getByText('Its category has a pieces norm, so it counts toward capacity', { exact: true }).waitFor();
        assert.equal(await applyLegacy.isDisabled(), true, 'a blocked plan cannot be applied');
        assert.deepEqual(calls.legacy.at(-1), { orderId: 77, body: { reason: 'January invoice; pieces counted in TEST stock', attributed_branch_id: 4, disposition: 'not_capacity_relevant' } });
        await page.screenshot({ path: path.join(output, `capacity-review-legacy-outside-blocked-${width}.png`), fullPage: true });

        // Represented for every line except the Others line; the evidence date is required.
        await choose(page, legacyDrawer, 'Disposition', 'Represented in stock before cutover');
        await legacyDrawer.getByText('Your choices changed after this preview. Preview again before applying.').waitFor();
        await legacyDrawer.getByText('Required when any line is represented in stock: the day you confirmed these pieces in showroom stock. Recorded with the reason.').waitFor();
        assert.equal(await applyLegacy.isDisabled(), true, 'a changed choice needs a new preview');
        await choose(page, legacyDrawer, 'Disposition for line 772', 'Outside capacity');
        const beforeDate = calls.legacy.length;
        await legacyDrawer.getByRole('button', { name: 'Preview reconciliation' }).click();
        await legacyDrawer.getByText('Required: give the date these pieces were confirmed in showroom stock.').waitFor();
        assert.equal(calls.legacy.length, beforeDate, 'no request without the evidence date');
        await pickDate(page, legacyDrawer, EVIDENCE_DATE_LABEL, '2026-01-25');
        await legacyDrawer.getByRole('button', { name: 'Preview reconciliation' }).click();
        await legacyDrawer.getByText(/2 lines are represented in stock \(22 pcs\) and hold no allowance\. 1 lines are outside capacity \(3 pcs\)\./).waitFor();
        await applyEnabled(page);
        const decision = { reason: 'January invoice; pieces counted in TEST stock', attributed_branch_id: 4, disposition: 'represented_before_cutover',
            lines: [{ order_line_id: 772, disposition: 'not_capacity_relevant' }], evidence_date: '2026-01-25' };
        assert.deepEqual(calls.legacy.at(-1), { orderId: 77, body: decision });
        assert.ok(await fitsDrawer(legacyDrawer), `Legacy attribution drawer overflows at ${width}`);
        await applyLegacy.click();
        await legacyDrawer.waitFor({ state: 'hidden' });
        assert.deepEqual(calls.legacy.at(-1), { orderId: 77, body: { ...decision, apply: true, expected_fingerprint: legacyReviewOf(77, decision).fingerprint } });

        // BUGB-06: a completed order's older commitment is marked represented; its pieces are released.
        // VO-26-00140 is the last row, so its action is the last Preview reconciliation button (a table row or a phone card).
        await press(cardOf(queue, /^VO-26-00140$/).getByRole('button', { name: 'Preview reconciliation' }));
        await legacyDrawer.getByText('1 committed lines · 6 pcs no receipt can release').waitFor();
        await legacyDrawer.getByLabel('Reconciliation reason').fill('Delivered pieces counted in TEST stock');
        await choose(page, legacyDrawer, 'Disposition', 'Represented in stock before cutover');
        await pickDate(page, legacyDrawer, EVIDENCE_DATE_LABEL, '2026-09-12');
        await legacyDrawer.getByRole('button', { name: 'Preview reconciliation' }).click();
        await legacyDrawer.getByText('6 pcs released; kept with 0 pcs outstanding').waitFor();
        await legacyDrawer.getByText('6 of 6 pcs still incoming').waitFor();
        await legacyDrawer.getByText(/1 lines are represented in stock \(6 pcs\) and hold no allowance\./).waitFor();
        await applyEnabled(page);
        assert.ok(await fitsDrawer(legacyDrawer), `Retirement drawer overflows at ${width}`);
        await page.screenshot({ path: path.join(output, `capacity-review-legacy-retire-${width}.png`), fullPage: true });
        await phoneSweep(page, width, 'legacy reconciliation drawer', { checks: DIALOG_CHECKS });
        const retire = { reason: 'Delivered pieces counted in TEST stock', disposition: 'represented_before_cutover', evidence_date: '2026-09-12' };
        assert.deepEqual(calls.legacy.at(-1), { orderId: 140, body: retire });
        await applyLegacy.click();
        await legacyDrawer.waitFor({ state: 'hidden' });
        assert.deepEqual(calls.legacy.at(-1), { orderId: 140, body: { ...retire, apply: true, expected_fingerprint: legacyReviewOf(140, retire).fingerprint } });

        // A dirty drawer asks through FormDrawer before closing (never window.confirm), and posts nothing.
        const beforeDiscard = calls.legacy.length;
        await press(attribute);
        await choose(page, legacyDrawer, 'Attribute to showroom', 'N18 · Showroom N18');
        await page.keyboard.press('Escape');
        const legacyDiscard = page.getByRole('alertdialog', { name: 'Discard reconciliation?' });
        await legacyDiscard.getByRole('button', { name: 'Discard' }).click();
        await legacyDrawer.waitFor({ state: 'hidden' });
        assert.equal(calls.legacy.length, beforeDiscard, 'a discarded reconciliation posts nothing');
        assert.ok(await noPageOverflow(page), `Legacy tab overflows after the reviews at ${width}`);

        // Stock basis (OQ-09): every scope row names what its stock counts, at every width.
        await queue.getByRole('tab', { name: 'Scopes' }).click();
        await queue.getByText('Scope needs review').first().waitFor();
        await queue.getByText(ELIGIBLE_BASIS, { exact: false }).first().waitFor();
        const basisTexts = await queue.getByText(/Eligible tags only:|All on-hand tags/).allInnerTexts();
        assert.equal(basisTexts.filter((text) => text.includes(ELIGIBLE_BASIS)).length, 1, `one eligible-tags scope at ${width}: ${JSON.stringify(basisTexts)}`);
        assert.equal(basisTexts.filter((text) => text.includes(ALL_TAGS_BASIS)).length, 2, `two all-tags scopes at ${width}: ${JSON.stringify(basisTexts)}`);
        // Every scope card (one layout at every width now) carries a labelled Stock basis fact.
        assert.equal(await queue.locator('.ax-list-fact-k').getByText('Stock basis', { exact: true }).count(), 3, `each scope card names its stock basis at ${width}`);
        assert.ok(await noPageOverflow(page), `Scopes tab overflows at ${width}`);
        await page.screenshot({ path: path.join(output, `capacity-review-scopes-basis-${width}.png`), fullPage: true });
        await phoneSweep(page, width, 'capacity review, scopes', { ready: () => queue.getByText(ELIGIBLE_BASIS, { exact: false }).first().waitFor() });

        // Scope remap: preview, acknowledge the lost starting stock (previews again), apply with that fingerprint.
        const remapCalls = calls.remap.length;
        await press(cardOf(queue, /^TEST · Rings$/, '0.000 to under 5.000 g').getByRole('button', { name: 'Remap commitments', exact: true }));
        const remapDrawer = page.getByRole('dialog', { name: 'Remap Scope Commitments' });
        const applyRemap = remapDrawer.getByRole('button', { name: 'Apply remap' });
        assert.equal(await applyRemap.isDisabled(), true, 'remap apply needs a preview first');
        await remapDrawer.getByLabel('Remap reason').fill('Slab 7 now ends at 5 g');
        await remapDrawer.getByRole('button', { name: 'Preview remap' }).click();
        await remapDrawer.getByText(/Moves 5 pcs on 2 commitments/).waitFor();
        await remapDrawer.getByText('5.000 to 10.000 g', { exact: true }).first().waitFor();
        await remapDrawer.getByText('Stays on this scope').first().waitFor();
        const acknowledge = remapDrawer.getByRole('checkbox', { name: /Move them anyway/ });
        assert.equal(await applyRemap.isDisabled(), true, 'a lost starting stock must be acknowledged before apply');
        assert.ok(await fitsDrawer(remapDrawer), `Remap drawer overflows at ${width}`);
        await page.screenshot({ path: path.join(output, `capacity-review-remap-${width}.png`), fullPage: true });
        await phoneSweep(page, width, 'scope remap drawer', { checks: DIALOG_CHECKS });
        await acknowledge.check();
        await applyRemap.waitFor({ state: 'visible' });
        await page.waitForFunction(() => {
            const button = [...document.querySelectorAll('[role="dialog"] button')].find((node) => node.textContent.trim() === 'Apply remap');
            return button && !button.disabled;
        });
        await applyRemap.click();
        await remapDrawer.waitFor({ state: 'hidden' });
        assert.deepEqual(calls.remap.slice(remapCalls), [
            { reason: 'Slab 7 now ends at 5 g' },
            { reason: 'Slab 7 now ends at 5 g', acknowledge_baseline_loss: true },
            { reason: 'Slab 7 now ends at 5 g', acknowledge_baseline_loss: true, apply: true, expected_fingerprint: 'fp-remap-acknowledged' },
        ], 'each line goes to its own slab; apply carries the acknowledged preview fingerprint');
        report.viewports.push({ width, pageFits, saveMappingHeight: saveBox.height });
    }
    report.flows.push('Readiness names STOCK_COVERAGE_UNVERIFIED and lists not-trading showrooms apart at 360 and 1440; each tab shows its total.');
    report.flows.push('Dirty mapping drawer prompts through FormDrawer on Escape and Cancel; Keep editing preserves the draft; Save posts the reviewed mapping.');
    report.flows.push('Legacy orders: the no-showroom completed order is attributed in the review (its button is enabled); a not-yet-trading showroom\'s order cannot be reconciled; an open order previews, then applies with the unchanged fingerprint.');
    report.flows.push('A completed order needs an explicit disposition and a showroom before any request; outside capacity is refused for a line whose category has a pieces norm, naming what to fix; the evidence date is required; apply posts the previewed fingerprint; a completed order\'s older commitment is marked represented and its pieces released; a dirty drawer prompts through FormDrawer and posts nothing.');
    report.flows.push('Scope remap previews, requires acknowledging lost starting stock (re-previewed with the acknowledgement), then applies with that fingerprint at 360 and 1440.');

    // Scope review posts the canonical column and category; a scope holding commitments needs the loss acknowledged.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/vendors/capacity-review?tab=scopes`);
    const queue = page.getByRole('region', { name: 'Review queue' });
    await queue.getByText('Scope needs review').first().waitFor();
    await page.getByRole('link', { name: 'Capacity Review' }).first().waitFor();
    await press(cardOf(queue, /^N18 · Rings$/, '5.000 to 10.000 g').getByRole('button', { name: 'Review scope', exact: true }));
    const scopeDrawer = page.getByRole('dialog', { name: 'Review Stock Scope' });
    // A first review takes the owner default basis; the drawer says so and offers no selector.
    await scopeDrawer.getByText('Stock basis: All on-hand tags. A first review takes this owner default.', { exact: true }).waitFor();
    await scopeDrawer.getByRole('combobox', { name: 'Source product column' }).click();
    await page.getByRole('option', { name: 'Product', exact: true }).click();
    await scopeDrawer.getByLabel('Source product value').fill('RING');
    await scopeDrawer.getByLabel('Review reason').fill('Reviewed the N18 ring slab source');
    await scopeDrawer.getByRole('button', { name: 'Save scope' }).click();
    await scopeDrawer.waitFor({ state: 'hidden' });
    assert.deepEqual(calls.scope.at(-1), { branch_id: 18, norm_slab_id: 11, measurement_basis: 'net_weight_g', stock_measurement_column: 'NW', stock_product_column: 'Product',
        stock_product_value: 'RING', stock_category_value: 'gold-plain', reason: 'Reviewed the N18 ring slab source' });

    assert.equal(Object.hasOwn(calls.scope.at(-1), 'stock_basis'), false, 'a first review sends no stock_basis');

    // A re-review keeps the reviewed basis: all on-hand tags here, shown read-only.
    await press(cardOf(queue, /^TEST · Rings$/, /^5\.000 to 10\.000 g$/).getByRole('button', { name: 'Review scope', exact: true }));
    await scopeDrawer.getByText('Stock basis: All on-hand tags. This review keeps it.', { exact: true }).waitFor();
    assert.equal(await scopeDrawer.getByRole('combobox', { name: /stock basis/i }).count(), 0, 'no basis selector');
    await scopeDrawer.getByRole('button', { name: 'Cancel' }).click();
    await scopeDrawer.waitFor({ state: 'hidden' });

    await press(cardOf(queue, /^TEST · Rings$/, '0.000 to under 5.000 g').getByRole('button', { name: 'Review scope', exact: true }));
    await scopeDrawer.getByText(/6 pcs stay on this scope/).waitFor();
    // An eligibility filter is kept by the review: the server keeps the reviewed basis when none is sent.
    await scopeDrawer.getByText(`Stock basis: ${ELIGIBLE_BASIS}. This review keeps it.`, { exact: true }).waitFor();
    assert.ok(await fitsDrawer(scopeDrawer), 'scope drawer with a stock basis overflows at 1440');
    await scopeDrawer.getByRole('combobox', { name: 'Source product column' }).click();
    await page.getByRole('option', { name: 'Product', exact: true }).click();
    await scopeDrawer.getByLabel('Review reason').fill('Slab 7 re-reviewed at 0 to 5 g');
    await scopeDrawer.getByRole('button', { name: 'Save scope' }).click();
    await scopeDrawer.getByText(/cannot be proven for the new slab interval/).first().waitFor();
    const scopeSave = scopeDrawer.getByRole('button', { name: 'Save scope' });
    assert.equal(await scopeSave.isDisabled(), true, 'the review waits for the acknowledgement');
    await scopeDrawer.getByRole('checkbox', { name: /Review anyway/ }).check();
    await scopeSave.click();
    await scopeDrawer.waitFor({ state: 'hidden' });
    assert.deepEqual(calls.scope.slice(-2).map((body) => body.acknowledge_baseline_loss ?? false), [false, true]);
    assert.deepEqual(calls.scope.at(-1), { branch_id: 4, norm_slab_id: 7, measurement_basis: 'net_weight_g', stock_measurement_column: 'NW', stock_product_column: 'Product',
        stock_product_value: 'RING', stock_category_value: 'gold-plain', reason: 'Slab 7 re-reviewed at 0 to 5 g', acknowledge_baseline_loss: true });
    for (const body of calls.scope) {
        for (const key of ['stock_basis', 'stock_eligibility_column', 'stock_eligible_values']) {
            assert.equal(Object.hasOwn(body, key), false, `the scope review never sends ${key}; the server keeps the reviewed basis`);
        }
    }
    report.flows.push('Scope review posts NW and the canonical category; a scope holding commitments saves only after lost starting stock is acknowledged; the sidebar lists Capacity Review.');
    report.flows.push('Stock basis (OQ-09): every scope row shows All on-hand tags or Eligible tags only: <column> = <values> at 360 and 1440; the scope drawer shows the kept basis read-only, and no review body carries stock_basis.');
    report.flows.push('Stock proof (OQ-08): the interim-completeness showroom reads Interim completeness in readiness, never Certified today.');

    // A branch-scoped role never reaches the screen or its data.
    const managerContext = await browser.newContext();
    await signIn(managerContext, managerUser);
    const readinessBefore = calls.readiness;
    await managerContext.route('**/*', apiFor(managerUser));
    const managerPage = await managerContext.newPage();
    await managerPage.setViewportSize({ width: 360, height: 900 });
    await managerPage.goto(`${base}/vendors/capacity-review`);
    await managerPage.waitForURL('**/unauthorized');
    assert.equal(calls.readiness, readinessBefore, 'a branch manager never loads readiness');
    await managerContext.close();
    report.flows.push('A branch manager is sent to /unauthorized without loading readiness.');

    report.pickerFindings = pickerFindings;
    report.realtimeTicketPosts = liveEventsStats.tickets;
    assert.deepEqual(report.failures, []);
    assert.deepEqual(report.unexpectedWrites, [], 'only the mocked review endpoints and the realtime ticket may write');
    assert.deepEqual(pickerFindings, [], 'Escape closes an open option list without prompting to discard the drawer under it');
} catch (error) {
    report.failure = error.message;
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (pages[0]) {
        await pages[0].screenshot({ path: path.join(output, 'capacity-review-failure.png'), fullPage: true }).catch(() => {});
        report.failureDrawer = await pages[0].getByRole('dialog').first().innerText().catch(() => 'no dialog');
    }
    report.legacyCalls = calls.legacy;
    report.pickerFindings = pickerFindings;
    throw error;
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'capacity-review-browser.json'), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
