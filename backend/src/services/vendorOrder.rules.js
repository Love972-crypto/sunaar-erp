/* ───────────────────────────────────────────────────────────────────────
   Vendor order transition matrix — the single statement of who may move a
   vendor order from which status to which.

     (new)                ──create_cart─────▶ draft_cart
     draft_cart           ──send────────────▶ pending_approval      showroom sender
     draft_cart           ──send────────────▶ sent_to_vendor        approver sender (is the approval)
     pending_approval     ──approve─────────▶ sent_to_vendor        approver
     pending_approval     ──reject_approval─▶ rejected_by_approver  approver (terminal)
     draft_cart           ──cancel──────────▶ cancelled_by_manager  showroom or approver
     pending_approval     ──cancel──────────▶ cancelled_by_manager  showroom or approver
     sent_to_vendor       ──cancel──────────▶ cancelled_by_manager  approver only
     sent_to_vendor       ──vendor_confirm──▶ confirmed_by_vendor   owning vendor
     sent_to_vendor       ──vendor_reject───▶ rejected_by_vendor    owning vendor (terminal)
     confirmed_by_vendor  ──vendor_dispatch─▶ dispatched            owning vendor, or approver on its behalf
     confirmed_by_vendor  ──complete────────▶ completed             approver only
     dispatched           ──complete────────▶ completed             approver only

   Line actions (W6-03 / W8-02, owner decision OQ-10) cancel PIECES of an
   order's lines. The status does not move, unless nothing is left owed:
   then the order closes to completed (pieces were received) or
   cancelled_by_manager (nothing received).

     draft_cart, pending_approval         ──cancel_lines──▶ (stays)  showroom or approver
     sent_to_vendor                       ──cancel_lines──▶ (stays)  approver only
     confirmed_by_vendor, dispatched,
       completed                          ──cancel_lines──▶ (stays)  approver, no request pending
     confirmed_by_vendor, dispatched,
       completed                          ──request───────▶ (stays)  showroom or approver, no request pending
     confirmed_by_vendor, dispatched,
       completed                          ──decide_cancellation─▶ (stays)  approver, a request pending

   Before confirmation cancel_lines follows 'cancel'. After it approvers
   finalise with the vendor's reference; anyone else records a request that
   an approver accepts or declines. vendorOrder.service.js
   lineCancellationPolicy states the same rules for the detail page, and the
   tests pin their agreement. The line actions are never header buttons:
   allowedActions() leaves them out (the detail page draws the line controls
   from order.line_cancellation); allowedLineActions() lists them.

   What Is Sold replacement orders are created already sent
   (createAndSendReplacementOrderTx) and join the flow at sent_to_vendor.
   Receipts are their own lifecycle (stockReceipt.service.js); an order
   accepts them only while in RECEIVABLE_ORDER_STATUSES.

   Dispatched (owner decision, seventh batch): the vendor records a dispatch
   date and reference. Dispatched pieces are in transit and stay an incoming
   commitment until a receipt is verified and reflected in stock
   (orderCapacity.rules.js never releases capacity by order status). Dispatch
   is not mandatory: an approver may still complete a confirmed order.

   Why one pure module: the service asserts this after every FOR UPDATE read
   (the status that matters is the one under the lock), and getOrder returns
   allowedActions() so the screens draw their buttons from the same rule
   instead of re-deriving it. They had already drifted once — a showroom
   could cancel an order the vendor already had, and mark orders completed,
   through the API while only the buttons were hidden.

   No imports on purpose: the browser fixtures and the unit tests load this
   file directly, without a database.

   commitment — what the transition does to inventory.order_commitments:
     check              capacity is evaluated; nothing is reserved
     create             obligations not yet held are persisted (idempotent)
     retain             outstanding obligations are kept as they are
     cancel_unreceived  the unreceived remainder is released
   ─────────────────────────────────────────────────────────────────── */

const fail = (status, message) => Object.assign(new Error(message), { status });

/* Role strings feed incentive payout math elsewhere — these are the existing
   strings, grouped, never renamed. Approvers and showroom roles are disjoint:
   an approver's own order goes straight out, so self-approval cannot arise. */
export const ORDER_APPROVER_ROLES = Object.freeze(['super_admin', 'admin', 'inventory']);
export const ORDER_SHOWROOM_ROLES = Object.freeze(['manager', 'branch_manager', 'floor_manager']);
export const ORDER_VENDOR_ROLES   = Object.freeze(['vendor']);

export const STATUS_DISPLAY = Object.freeze({
    draft_cart:           'Draft Cart',
    pending_approval:     'Pending Approval',
    sent_to_vendor:       'Sent to Vendor',
    confirmed_by_vendor:  'Confirmed',
    dispatched:           'Dispatched',
    rejected_by_vendor:   'Rejected by Vendor',
    rejected_by_approver: 'Rejected',
    cancelled_by_manager: 'Cancelled',
    completed:            'Completed',
});

export const ORDER_STATUSES = Object.freeze(Object.keys(STATUS_DISPLAY));

/* Order statuses in which the vendor has the order and pieces can arrive. A
   pending_approval order has commitments but the vendor has never seen it. */
export const RECEIVABLE_ORDER_STATUSES = Object.freeze(['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed']);

/* Owner decision OQ-17 (sixth batch): an order is overdue when it is not
   confirmed within 2 days of sending, not delivered (dispatched) within 15
   days of confirmation, or its receipt is not verified within 2 days of
   arrival. The one shared statement of those thresholds, in whole IST days. */
export const ORDER_AGEING_SLA_DAYS = Object.freeze({
    confirm_after_send: 2,
    deliver_after_confirm: 15,
    verify_after_arrival: 2,
});

/* Ageing buckets in whole IST calendar days. max null = open-ended. */
export const ORDER_AGEING_BUCKETS = Object.freeze([
    Object.freeze({ key: '0-7', min: 0, max: 7 }),
    Object.freeze({ key: '8-15', min: 8, max: 15 }),
    Object.freeze({ key: '16-30', min: 16, max: 30 }),
    Object.freeze({ key: '31-60', min: 31, max: 60 }),
    Object.freeze({ key: '61+', min: 61, max: null }),
]);

/* Ageing stages: the order or receipt state, the timestamp its age is
   measured from, the list drill filter that reproduces a cell, and the SLA
   that applies (null = no owner threshold for that stage). Receipt bases
   (received_at, verified_at) carry their receipt state in the drill. */
export const ORDER_AGEING_STAGES = Object.freeze([
    Object.freeze({ key: 'pending_approval', label: 'Pending approval', ageBasis: 'submitted_at', drill: Object.freeze({ status: 'pending_approval' }), slaDays: null }),
    Object.freeze({ key: 'sent_to_vendor', label: 'Sent, not confirmed', ageBasis: 'sent_at', drill: Object.freeze({ status: 'sent_to_vendor' }), slaDays: ORDER_AGEING_SLA_DAYS.confirm_after_send }),
    Object.freeze({ key: 'confirmed_by_vendor', label: 'Confirmed, not dispatched', ageBasis: 'confirmed_at', drill: Object.freeze({ status: 'confirmed_by_vendor' }), slaDays: ORDER_AGEING_SLA_DAYS.deliver_after_confirm }),
    Object.freeze({ key: 'dispatched', label: 'Dispatched, in transit', ageBasis: 'dispatched_at', drill: Object.freeze({ status: 'dispatched' }), slaDays: null }),
    Object.freeze({ key: 'completed_unreceived', label: 'Completed, pieces outstanding', ageBasis: 'completed_at', drill: Object.freeze({ status: 'completed', outstanding: 'true' }), slaDays: null }),
    Object.freeze({ key: 'receipt_recorded', label: 'Receipt awaiting verification', ageBasis: 'received_at', drill: Object.freeze({}), slaDays: ORDER_AGEING_SLA_DAYS.verify_after_arrival }),
    Object.freeze({ key: 'receipt_verified_awaiting_stock', label: 'Verified, awaiting stock proof', ageBasis: 'verified_at', drill: Object.freeze({}), slaDays: null }),
]);

/* to: the target status, a per-group map, or null for a line action whose
   status stays (it may still close by OQ-10: `closes`). line: never a header
   button. request: 'none' when no cancellation request may be pending,
   'pending' when one must be. */
const transition = ({ action, from, to, roles, commitment, line = false, request = null, closes = null }) => Object.freeze({
    action,
    from: Object.freeze([...from]),
    to: to == null || typeof to === 'string' ? (to ?? null) : Object.freeze({ ...to }),
    roles: Object.freeze(Object.fromEntries(
        Object.entries(roles).map(([group, statuses]) => [group, Object.freeze([...statuses])]),
    )),
    commitment,
    line,
    request,
    closes: closes == null ? null : Object.freeze({ ...closes }),
});

/* Pre-confirmation and post-confirmation statuses of the line actions. */
const LINE_PRE_CONFIRMATION = Object.freeze(['draft_cart', 'pending_approval', 'sent_to_vendor']);
const LINE_POST_CONFIRMATION = Object.freeze(['confirmed_by_vendor', 'dispatched', 'completed']);
/* Owner decision OQ-10: nothing left owed → the order closes. */
const OQ10_CLOSES = Object.freeze({ received: 'completed', nothing_received: 'cancelled_by_manager' });

/* roles[group] lists the `from` statuses that group may act from. A group
   missing from roles may never take the action. `null` is "no order yet". */
export const ORDER_TRANSITIONS = Object.freeze([
    transition({
        action: 'create_cart', from: [null], to: 'draft_cart',
        roles: { showroom: [null], approver: [null] },
        commitment: 'check',
    }),
    transition({
        action: 'send', from: ['draft_cart'],
        to: { showroom: 'pending_approval', approver: 'sent_to_vendor' },
        roles: { showroom: ['draft_cart'], approver: ['draft_cart'] },
        commitment: 'create',
    }),
    transition({
        action: 'approve', from: ['pending_approval'], to: 'sent_to_vendor',
        roles: { approver: ['pending_approval'] },
        commitment: 'create',
    }),
    transition({
        action: 'reject_approval', from: ['pending_approval'], to: 'rejected_by_approver',
        roles: { approver: ['pending_approval'] },
        commitment: 'cancel_unreceived',
    }),
    transition({
        action: 'cancel', from: ['draft_cart', 'pending_approval', 'sent_to_vendor'], to: 'cancelled_by_manager',
        roles: {
            showroom: ['draft_cart', 'pending_approval'],
            approver: ['draft_cart', 'pending_approval', 'sent_to_vendor'],
        },
        commitment: 'cancel_unreceived',
    }),
    transition({
        action: 'vendor_confirm', from: ['sent_to_vendor'], to: 'confirmed_by_vendor',
        roles: { vendor: ['sent_to_vendor'] },
        commitment: 'retain',
    }),
    transition({
        action: 'vendor_reject', from: ['sent_to_vendor'], to: 'rejected_by_vendor',
        roles: { vendor: ['sent_to_vendor'] },
        commitment: 'cancel_unreceived',
    }),
    /* Dispatch keeps every commitment: in-transit pieces are still incoming. */
    transition({
        action: 'vendor_dispatch', from: ['confirmed_by_vendor'], to: 'dispatched',
        roles: { vendor: ['confirmed_by_vendor'], approver: ['confirmed_by_vendor'] },
        commitment: 'retain',
    }),
    transition({
        action: 'complete', from: ['confirmed_by_vendor', 'dispatched'], to: 'completed',
        roles: { approver: ['confirmed_by_vendor', 'dispatched'] },
        commitment: 'retain',
    }),
    /* Line actions (see the header). The status stays unless OQ-10 closes it. */
    transition({
        action: 'cancel_lines', from: [...LINE_PRE_CONFIRMATION, ...LINE_POST_CONFIRMATION], to: null,
        roles: {
            showroom: ['draft_cart', 'pending_approval'],
            approver: [...LINE_PRE_CONFIRMATION, ...LINE_POST_CONFIRMATION],
        },
        commitment: 'cancel_unreceived', line: true, request: 'none', closes: OQ10_CLOSES,
    }),
    /* A request moves no commitment and no status until it is decided. */
    transition({
        action: 'request', from: LINE_POST_CONFIRMATION, to: null,
        roles: { showroom: LINE_POST_CONFIRMATION, approver: LINE_POST_CONFIRMATION },
        commitment: 'retain', line: true, request: 'none',
    }),
    /* Accepting releases exactly the requested pieces; declining releases none. */
    transition({
        action: 'decide_cancellation', from: LINE_POST_CONFIRMATION, to: null,
        roles: { approver: LINE_POST_CONFIRMATION },
        commitment: 'cancel_unreceived', line: true, request: 'pending', closes: OQ10_CLOSES,
    }),
]);

export const ORDER_ACTIONS = Object.freeze(ORDER_TRANSITIONS.map(({ action }) => action));
/* The per-line cancellation actions: never header buttons. */
export const ORDER_LINE_ACTIONS = Object.freeze(ORDER_TRANSITIONS.filter(({ line }) => line).map(({ action }) => action));

const TRANSITIONS_BY_ACTION = new Map(ORDER_TRANSITIONS.map((entry) => [entry.action, entry]));

const VERB = Object.freeze({
    create_cart:     'create a cart',
    send:            'send',
    approve:         'approve',
    reject_approval: 'reject',
    cancel:          'cancel',
    vendor_confirm:  'confirm',
    vendor_reject:   'reject',
    vendor_dispatch: 'dispatch',
    complete:        'complete',
    cancel_lines:    'cancel lines on',
    request:         'request a cancellation on',
    decide_cancellation: 'decide a cancellation request on',
});

const ROLE_MESSAGE = Object.freeze({
    create_cart:     'Only showroom, inventory or admin users can create vendor orders.',
    send:            'Only showroom, inventory or admin users can send vendor orders.',
    approve:         'Only inventory or admin users can action order approvals.',
    reject_approval: 'Only inventory or admin users can action order approvals.',
    cancel:          'Only showroom, inventory or admin users can cancel vendor orders.',
    vendor_confirm:  'Only the vendor can confirm this order.',
    vendor_reject:   'Only the vendor can reject this order.',
    vendor_dispatch: 'Only the vendor, or inventory or admin users on its behalf, can mark an order dispatched.',
    complete:        'Only inventory or admin users can mark an order completed.',
    cancel_lines:    'Only showroom, inventory or admin users can cancel vendor order lines.',
    request:         'Only showroom, inventory or admin users can request a cancellation.',
    decide_cancellation: 'Only inventory or admin can accept or decline a cancellation request.',
});

/* The cancellation-request condition of a line action, as the service words it. */
const REQUEST_MESSAGE = Object.freeze({
    none:    'A cancellation request is already waiting on this order. Inventory or admin must accept or decline it first.',
    pending: 'No cancellation request is waiting on this order. Refresh the order.',
});
const hasPendingRequest = (order) => order?.cancellation_request != null && typeof order.cancellation_request === 'object';

export const orderActorGroup = (actor) => {
    const role = actor?.role;
    if (ORDER_VENDOR_ROLES.includes(role)) return 'vendor';
    if (ORDER_APPROVER_ROLES.includes(role)) return 'approver';
    if (ORDER_SHOWROOM_ROLES.includes(role)) return 'showroom';
    return null;
};

const transitionFor = (action) => {
    const found = TRANSITIONS_BY_ACTION.get(action);
    if (!found) throw fail(500, `Unknown vendor order action "${action}".`);
    return found;
};

const statusLabel = (status) => STATUS_DISPLAY[status] || status || 'unknown';

const fromStatusMessage = (action, status) => (
    action === 'cancel' && status === 'sent_to_vendor'
        ? 'Only inventory or admin users can cancel an order that has been sent to the vendor.'
        : `Your role cannot ${VERB[action]} an order that is "${statusLabel(status)}".`
);

/* One non-throwing evaluation, so assertOrderTransition and allowedActions
   can never disagree. Stage order is the error precedence:
   role (403) → vendor ownership (403) → status (409) → cancellation request
   state of a line action (409) → role-for-status (403). The request state
   comes before the role-for-status stage because the service refuses a
   pending request before it looks at who is finalising. A line action's
   target is the order's own status (it stays unless OQ-10 closes it). */
const evaluate = (action, order, actor, { checkStatus = true } = {}) => {
    const entry = transitionFor(action);
    const group = orderActorGroup(actor);
    if (!group || !entry.roles[group]) return { status: 403, message: ROLE_MESSAGE[action] };

    if (group === 'vendor') {
        const vendorId = Number(actor?.sub);
        if (!Number.isInteger(vendorId) || vendorId <= 0 || Number(order?.vendor_id) !== vendorId) {
            return { status: 403, message: `You can only ${VERB[action]} your own orders.` };
        }
    }
    if (!checkStatus) return { group };

    const status = order == null ? null : order.status;
    if (!entry.from.includes(status)) {
        return { status: 409, message: `Cannot ${VERB[action]}: order is "${statusLabel(status)}".` };
    }
    if (entry.request === 'none' && hasPendingRequest(order)) return { status: 409, message: REQUEST_MESSAGE.none };
    if (entry.request === 'pending' && !hasPendingRequest(order)) return { status: 409, message: REQUEST_MESSAGE.pending };
    if (!entry.roles[group].includes(status)) {
        return { status: 403, message: fromStatusMessage(action, status) };
    }
    if (entry.to == null) return { group, to: status };
    return { group, to: typeof entry.to === 'string' ? entry.to : entry.to[group] };
};

const raise = (result) => {
    if (result.status) throw fail(result.status, result.message);
    return result;
};

/** Role-only gate for use before a transaction opens: 403 when this actor's
 *  role can never take the action, whatever the order's status. */
export const assertOrderActionRole = (action, actor) => {
    const entry = transitionFor(action);
    const group = orderActorGroup(actor);
    if (!group || !entry.roles[group]) throw fail(403, ROLE_MESSAGE[action]);
    return group;
};

/** Role and vendor ownership against a locked row, without the status
 *  stage — lets a replay check run before the status is asserted. */
export const assertOrderActor = (action, order, actor) =>
    raise(evaluate(action, order, actor, { checkStatus: false })).group;

/** The full matrix against the row read FOR UPDATE. Throws 403/409 before
 *  any UPDATE or commitment write; returns the target status. */
export const assertOrderTransition = (action, order, actor) =>
    raise(evaluate(action, order, actor)).to;

/** Header actions this actor may take on this order now, in matrix order.
 *  The line actions are left out: they are never header buttons, and the
 *  detail page and peek drawer draw only the keys they know from this list. */
export const allowedActions = (order, actor) => {
    if (!order) return [];
    return ORDER_TRANSITIONS
        .filter(({ action, line }) => action !== 'create_cart' && !line && !evaluate(action, order, actor).status)
        .map(({ action }) => action);
};

/** Line actions (cancel_lines, request, decide_cancellation) this actor may
 *  take on this order now, in matrix order. */
export const allowedLineActions = (order, actor) => {
    if (!order) return [];
    return ORDER_TRANSITIONS
        .filter(({ action, line }) => line && !evaluate(action, order, actor).status)
        .map(({ action }) => action);
};
