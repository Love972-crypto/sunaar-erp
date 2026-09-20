/* Order detail page — works for both manager and vendor mode.
 * Backend endpoint flips on req.user.role; frontend just picks the
 * right method via useAuth(). Includes the timeline panel.
 *
 * .vnx redesign: header bar (back · order chip · status pill · actions)
 * → items grid + sidebar (vendor / branch / dates / remarks / timeline).
 * One layout-matched skeleton gated on `!order` (W7-02), states null-reset on :id change.
 * Action buttons come only from the order's server-side allowed_actions
 * (backend vendorOrder.rules.js). This page holds no role/status gating of
 * its own — hiding a button was never authorization, and the local copy had
 * already drifted from the backend once.
 *
 * The order and the timeline are SEPARATE queries: a failed timeline read is
 * a failed section, not an empty history. Showing "No events yet." for a 500
 * told the viewer the order had never moved.
 *
 * Mark dispatched (owner decision, seventh batch) is offered only when the
 * server lists 'vendor_dispatch'; the shared DispatchOrderDrawer records the
 * reference and IST time for the vendor, or for inventory or admin on its
 * behalf, and the Dates card then shows the dispatch with its reference.
 *
 * Cancellation of lines and of the unreceived remainder (W6-03, W8-02 / owner
 * decision OQ-10) is drawn from the server's order.line_cancellation policy
 * and each item's cancellation picture, never from a local role or status
 * rule. Before the vendor confirms, lines are cancelled directly. After it,
 * inventory or admin finalise with the vendor's reference and anyone else
 * records a request that inventory or admin accept or decline. Only
 * unreceived pieces are ever released; received pieces keep their history.
 * These controls sit in the Items card, never among the header actions,
 * which stay exactly the server's allowed_actions.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient, invalidateOrderCapacityViews } from '../../api/queryClient.js';
import {
    AppButton, AppDropdown, AppInput, AppPagination, AppTextarea, EntitySkeletonList,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { IconRefresh, IconCheck, IconX, IconArrowL, IconDownload, IconTruck } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { isShowroomOrderRole } from '../../utils/permissions.js';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { DispatchOrderDrawer } from '../../components/vendor/DispatchOrderDrawer.jsx';
import { VendorOrderReceipts } from './components/VendorOrderReceipts.jsx';

import '../../styles/vendors-pages.css';

/* Locked order-state tones (vnx-pill); pending approval is the waiting
   (warn) chip, never gold (D-tokens-9). */
const STATUS_TONE = {
    draft_cart:           'neutral',
    pending_approval:     'waiting',
    rejected_by_approver: 'danger',
    sent_to_vendor:       'warning',
    confirmed_by_vendor:  'info',
    /* In transit: the vendor has despatched, nothing is received yet. */
    dispatched:           'transit',
    rejected_by_vendor:   'danger',
    cancelled_by_manager: 'neutral',
    completed:            'success',
};

/* Every date on this page is business time: IST, explicit, identical for a
   vendor in another timezone and for head office. */
const DATE_TIME = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
});

const formatDateTime = (value) => {
    if (!value) return '—';
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? '—' : DATE_TIME.format(parsed);
};

const ORDER_REJECT_PRESETS = [
    'Stock already available at the showroom — order not required.',
    'Quantity is too high for current sales at this branch.',
    'Wrong vendor for these items — raise with the assigned vendor.',
    'This month’s buying budget is already committed.',
];

/* The vendor refusing an order is a different act with different reasons. */
const VENDOR_REJECT_PRESETS = [
    'We cannot supply these items in the requested weight range.',
    'Our production is full for this delivery window.',
    'This design is no longer in production with us.',
    'The quantity is more than we can make in this window.',
];

const CAT_SLUG_ALIAS = { diamond: 'diamond-jewellery', antique: 'pjws' };
const catLabel = (v) => v === 'gold-plain' ? 'Gold Plain'
    : ['diamond', 'diamond-jewellery'].includes(v) ? 'Diamond Jewellery'
        : ['antique', 'pjws'].includes(v) ? 'PJWS Jewellery' : v;

const itemQuantity = (value) => {
    const quantity = Number(value);
    return Number.isInteger(quantity) && quantity > 0 ? quantity : 1;
};

const finiteMetric = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const formatMetric = (value, unit) => {
    const number = finiteMetric(value);
    return number === null ? '—' : `${number.toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })} ${unit}`;
};

/* Summary figures are order-wide totals, so a zero means "this category
   carries none of that measure" — printing "0.00 g" there reads as a real
   quantity. Carat gets a third decimal; stones are bought that finely. */
const summaryAmount = (value, unit) => {
    const number = finiteMetric(value);
    if (number === null || number === 0) return '—';
    const digits = unit === 'ct' ? 3 : 2;
    return `${number.toLocaleString('en-IN', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    })} ${unit}`;
};

/* CLEANUP-R1-G2-FU3: since U192 `pieces` on every summary bucket counts the
   pieces still TO SUPPLY, not the pieces ordered, so a bare "N pcs" label is
   wrong as soon as anything is cancelled. vendorOrderSummary.service.js sends
   orderedPieces and cancelledPieces beside it for exactly this, and the Excel
   export and the PDF already read "N ordered · C cancelled · S to supply".
   This says the same on screen. An older payload without the two extra figures,
   or one with nothing cancelled, keeps the short form — a missing figure is
   never printed as a cancelled 0. */
const piecesText = (bucket) => {
    const supply = finiteMetric(bucket?.pieces);
    if (supply === null) return 'Pieces not recorded';
    const ordered = finiteMetric(bucket?.orderedPieces);
    const cancelled = finiteMetric(bucket?.cancelledPieces);
    if (ordered === null || cancelled === null || cancelled <= 0) return `${supply} pcs`;
    return `${ordered} ordered · ${cancelled} cancelled · ${supply} to supply`;
};

/* ─── Line and remainder cancellation (W6-03, W8-02) ───────────────────── */

/* A piece count, or "Not tracked" when the server does not know it — an
   unknown received count is never shown as 0. */
const pcsText = (value) => {
    const number = finiteMetric(value);
    return number === null ? 'Not tracked' : `${number.toLocaleString('en-IN')} pcs`;
};

const CANCEL_RESULT_TONE = { cancelled: 'success', requested: 'warning', declined: 'neutral', ineligible: 'danger' };

/* OQ-10b (U199): approving an already-counted order whose norm scope is now
   over norm needs an audited approver note. The server says so with 409
   APPROVAL_OVER_NORM and details.reason_required; without that flag the
   refusal is only a message. */
const needsOverNormNote = (err) => err?.response?.status === 409
    && err?.response?.data?.code === 'APPROVAL_OVER_NORM'
    && err?.response?.data?.details?.reason_required === true;
const OVER_NORM_NOTE_COPY = 'Your note is audited and visible to the vendor.';

/* Catalog drift since the order was raised, in words. A missing stock count
   is "stock not recorded", never "only null left"; pieces other open orders
   hold are named (OQ-11 vendor availability). */
const warningPcs = (value) => `${Number(value).toLocaleString('en-IN')} pcs`;
const itemWarningText = (w) => {
    if (w.issue === 'not_approved') return 'no longer in the catalog';
    if (w.stock_pcs == null) return `stock not recorded, ${warningPcs(w.requested)} requested`;
    if (w.issue === 'allocated_elsewhere') {
        const available = w.available_pcs == null ? 0 : w.available_pcs;
        const held = w.open_pcs == null ? 0 : w.open_pcs;
        return `${warningPcs(available)} free of ${warningPcs(w.stock_pcs)} — ${warningPcs(held)} held by other open orders, ${warningPcs(w.requested)} requested`;
    }
    return `only ${warningPcs(w.stock_pcs)} left, ${warningPcs(w.requested)} requested`;
};

/* What the order header becomes when every piece still owed is cancelled
   (owner decision OQ-10). */
const FINAL_STATUS_COPY = {
    completed: 'Every unreceived piece will be cancelled. Pieces were already received, so the order will be marked Completed and the received pieces keep their history.',
    cancelled_by_manager: 'Every remaining piece will be cancelled. Nothing was received, so the order will be Cancelled.',
};

const CANCEL_DRAWER_TITLE = {
    pre: 'Cancel order lines',
    finalise: 'Finalise cancellation',
    request: 'Request cancellation',
    decide: 'Finalise requested cancellation',
};

const CANCEL_METHOD_OPTIONS = [
    { value: 'finalise', label: 'Finalise now — I have the vendor’s reference' },
    { value: 'request', label: 'Record a request — the vendor’s reference is still to come' },
];

/* Native checkboxes keep keyboard and screen-reader behaviour; the label is
   the touch target (≥ the shared touch-target token on mobile). */
const checkLabelStyle = {
    display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)',
    minHeight: 'var(--touch-target)', cursor: 'pointer', fontSize: 'var(--fs-xs)',
};
const checkInputStyle = { width: 'var(--space-4)', height: 'var(--space-4)', margin: 0, accentColor: 'var(--gold-deep)' };
const rowStyle = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' };
const plainListStyle = { listStyle: 'none', margin: 'var(--space-2) 0 0', padding: 0, display: 'grid', gap: 'var(--space-2)' };
const formStyle = { display: 'grid', gap: 'var(--space-4)' };
const fieldsetStyle = {
    display: 'grid', gap: 'var(--space-2)', minWidth: 0, margin: 0,
    border: 'var(--app-border-width) solid var(--line)', borderRadius: 'var(--r-control)', padding: 'var(--space-3)',
};
const noteStyle = { margin: 0, fontSize: 'var(--fs-sm)', color: 'var(--text-soft)', overflowWrap: 'anywhere' };
const errorStyle = { margin: 0, color: 'var(--danger)', overflowWrap: 'anywhere' };

const cancelledPcsOf = (response) => (response?.results || [])
    .reduce((sum, entry) => sum + (entry.status === 'cancelled' ? Number(entry.cancelled_pcs) || 0 : 0), 0);

const cancellationToast = (kind, response) => {
    if (kind === 'decline') return 'Cancellation request declined. The pieces stay on order.';
    if (response?.mode === 'requested') return 'Cancellation request recorded. The pieces stay committed until inventory or admin finalise it.';
    const pcs = cancelledPcsOf(response);
    const tail = response?.order_completed ? ' The order is now completed.'
        : response?.order_cancelled ? ' The order is now cancelled.' : '';
    return `${pcs.toLocaleString('en-IN')} pcs cancelled.${tail}`;
};

/* The line's pieces that are no longer owed, as the server states them
   (line_cancelled_pcs). Older responses carry only the line record. */
const lineCancelledPcs = (item) => (item.line_cancelled_pcs !== undefined ? item.line_cancelled_pcs : item.cancelled_qty) ?? null;

/* One line of the cancellation form, from an order item. */
const cancelLineFromItem = (item, overrides = {}) => ({
    id: Number(item.id),
    name: item.snapshot_name,
    code: item.snapshot_vendor_tag_id,
    ordered: itemQuantity(item.quantity),
    received: item.received_pcs ?? null,
    cancelled: lineCancelledPcs(item),
    unreceived: item.unreceived_pcs ?? null,
    quantity: item.unreceived_pcs == null ? '' : String(item.unreceived_pcs),
    ...overrides,
});

/* A closed order (cancelled or rejected as a whole) owes nothing, so its
   lines show no unreceived figure: the pieces not received are counted as
   cancelled, and the Items card says the order is closed. */
const LineFigures = ({ ordered, received, cancelled, unreceived, closed = false }) => (
    <span>
        Ordered <strong>{pcsText(ordered)}</strong> · Received <strong>{pcsText(received)}</strong>
        {' '}· Cancelled <strong>{pcsText(cancelled)}</strong>
        {!closed && <>{' '}· Unreceived <strong>{pcsText(unreceived)}</strong></>}
    </span>
);

/* The "every eligible line" form, from an order as the server sent it: the
   eligible lines at their whole unreceived remainder, and the lines left out
   with the server's reason. */
const remainingDraftParts = (order) => {
    const items = order?.items || [];
    const eligible = new Set(order?.line_cancellation?.eligible_line_ids || []);
    return {
        lines: items.filter((item) => eligible.has(Number(item.id))).map((item) => cancelLineFromItem(item)),
        ineligible: items
            .filter((item) => item.cancellation && !item.cancellation.eligible
                && item.cancellation.reason_code && item.cancellation.reason_code !== 'NOTHING_UNRECEIVED')
            .map((item) => ({ id: item.id, name: item.snapshot_name, reason: item.cancellation.reason_label })),
    };
};

/* The cancellation form. `draft.kind` is 'selected' (named lines, editable
   quantities), 'remaining' (every eligible line, its whole unreceived
   remainder) or 'decide' (accept the pending request). */
const CancellationDrawer = ({ open, draft, setDraft, order, busy, error, onSubmit, onClose, firstFieldRef }) => {
    const policy = order?.line_cancellation || {};
    const post = policy.stage === 'post_confirmation';
    const decide = draft?.kind === 'decide';
    const finalising = decide || draft?.method === 'finalise';
    const needsReference = post && finalising;
    const titleKey = decide ? 'decide' : (!post ? 'pre' : draft?.method);
    const lines = draft?.lines || [];
    const totalPcs = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
    const dirty = Boolean(draft && (draft.reason.trim() || draft.vendorReference.trim()
        || draft.method !== draft.initialMethod
        || lines.some((line) => line.quantity !== line.initialQuantity)));

    /* Whether this cancellation empties the order: every eligible line, each
       at its full unreceived remainder, and nothing else still owed. */
    const coversAll = draft && policy.final_status_if_all_cancelled
        && (decide || draft.kind === 'remaining'
            || (lines.length === (policy.eligible_line_ids || []).length
                && lines.every((line) => Number(line.quantity) === line.unreceived)));
    const outcome = coversAll
        ? FINAL_STATUS_COPY[policy.final_status_if_all_cancelled]
        : 'The order stays open for the pieces that are not cancelled.';

    const policyNote = !post
        ? 'The vendor has not confirmed this order, so the pieces are cancelled at once and released from the showroom’s norm allowance. Received pieces are never cancelled.'
        : decide
            ? 'Accepting finalises exactly the requested pieces with the vendor’s reference. Unreceived figures that changed since the request are shown in red below. If they change again before you finalise, nothing is cancelled and the current figures are shown.'
            : finalising
                ? 'The vendor has confirmed this order. Finalise only with the vendor’s reference, such as a credit note, e-mail or call reference. Only unreceived pieces are released; received pieces keep their history.'
                : 'The vendor has confirmed this order. This records a cancellation request; the pieces stay committed until inventory or admin finalise it with the vendor’s reference.';
    const submitLabel = decide
        ? `Finalise cancellation (${totalPcs.toLocaleString('en-IN')} pcs)`
        : post && !finalising
            ? `Request cancellation (${totalPcs.toLocaleString('en-IN')} pcs)`
            : `Cancel ${totalPcs.toLocaleString('en-IN')} pcs`;

    const setLineQuantity = (lineId, value) => setDraft((current) => ({
        ...current,
        lines: current.lines.map((line) => (line.id === lineId ? { ...line, quantity: value } : line)),
    }));

    return (
        <FormDrawer
            open={open}
            title={CANCEL_DRAWER_TITLE[titleKey] || CANCEL_DRAWER_TITLE.pre}
            sub={`Order ${order?.order_no || ''} · ${order?.vendor_name || 'Vendor'}`}
            onClose={onClose}
            width="var(--drawer-w-responsive)"
            initialFocusRef={firstFieldRef}
            isDirty={dirty}
            busy={busy}
            discardTitle="Discard this cancellation?"
            discardMessage="Nothing has been cancelled yet. Discard the quantities and reason you entered?"
            footer={({ requestClose }) => (
                <>
                    <AppButton variant="secondary" onClick={requestClose} disabled={busy}>Close</AppButton>
                    <AppButton
                        variant={post && !finalising ? 'primary' : 'danger'}
                        onClick={onSubmit}
                        loading={busy}
                        disabled={!lines.length}
                    >
                        {submitLabel}
                    </AppButton>
                </>
            )}
        >
            {draft && (
                <form noValidate style={formStyle} onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
                    <p style={noteStyle}>{policyNote}</p>
                    {post && !decide && policy.can_finalise && policy.can_request && (
                        <AppDropdown
                            label="How to cancel"
                            value={draft.method}
                            onChange={(value) => setDraft((current) => ({ ...current, method: value || current.method }))}
                            options={CANCEL_METHOD_OPTIONS}
                            searchable={false}
                            clearable={false}
                            disabled={busy}
                            required
                        />
                    )}
                    {decide && policy.pending_request && (
                        <p style={noteStyle}>
                            Requested by {policy.pending_request.requested_by_name || 'a staff member'}
                            {policy.pending_request.requested_at ? ` on ${formatDateTime(policy.pending_request.requested_at)}` : ''}
                            {policy.pending_request.reason ? `: “${policy.pending_request.reason}”` : ''}
                        </p>
                    )}
                    {lines.map((line, index) => (
                        <fieldset key={line.id} style={fieldsetStyle} disabled={busy}>
                            <legend style={{ paddingInline: 'var(--space-1)', color: 'var(--text-soft)' }}>
                                {line.name || `Line ${line.id}`}{line.code ? ` · ${line.code}` : ''}
                            </legend>
                            <p style={noteStyle}><LineFigures {...line} /></p>
                            {decide && line.requestedAt != null && line.requestedAt !== line.unreceived && (
                                <p style={{ ...noteStyle, color: 'var(--danger)' }} role="status">
                                    Unreceived when requested: {pcsText(line.requestedAt)} · now {pcsText(line.unreceived)}.
                                </p>
                            )}
                            {draft.kind === 'selected' ? (
                                <AppInput
                                    ref={index === 0 ? firstFieldRef : undefined}
                                    label="Pieces to cancel"
                                    type="number"
                                    inputMode="numeric"
                                    min={1}
                                    max={line.unreceived ?? undefined}
                                    step={1}
                                    value={line.quantity}
                                    onChange={(value) => setLineQuantity(line.id, value)}
                                    hint={`1 to ${pcsText(line.unreceived)}`}
                                    required
                                />
                            ) : (
                                <p style={noteStyle}>
                                    {decide ? 'Requested' : 'Cancels'} <strong>{pcsText(Number(line.quantity))}</strong>
                                </p>
                            )}
                        </fieldset>
                    ))}
                    {(draft.ineligible || []).length > 0 && (
                        <div>
                            <p style={noteStyle}>Not included:</p>
                            <ul style={plainListStyle}>
                                {draft.ineligible.map((entry) => (
                                    <li key={entry.id} style={noteStyle}>
                                        {entry.name || `Line ${entry.id}`} — {entry.reason || 'Not cancellable now'}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {needsReference && (
                        <AppInput
                            ref={draft.kind === 'selected' ? undefined : firstFieldRef}
                            label="Vendor reference"
                            value={draft.vendorReference}
                            onChange={(value) => setDraft((current) => ({ ...current, vendorReference: value }))}
                            maxLength={200}
                            hint="The vendor’s credit note, e-mail or call reference for this cancellation."
                            disabled={busy}
                            required
                        />
                    )}
                    <AppTextarea
                        ref={!needsReference && draft.kind !== 'selected' ? firstFieldRef : undefined}
                        label="Reason"
                        value={draft.reason}
                        onChange={(value) => setDraft((current) => ({ ...current, reason: value }))}
                        rows={3}
                        maxLength={1000}
                        hint="Recorded on the order timeline with your name."
                        disabled={busy}
                        required
                    />
                    <p style={noteStyle} role="status">{outcome}</p>
                    {error && <p style={errorStyle} role="alert">{error}</p>}
                </form>
            )}
        </FormDrawer>
    );
};

/* What the last cancellation did, line by line — including lines that were
   left out and why. Stays until dismissed or the next action. */
const CancellationResult = ({ result, onDismiss }) => {
    const { kind, response } = result;
    const entries = response?.results || [];
    const title = kind === 'decline' ? 'Cancellation request declined'
        : response?.mode === 'requested' ? 'Cancellation request recorded'
            : 'Cancellation finalised';
    const labelFor = (entry) => {
        if (entry.status === 'cancelled') return `Cancelled ${pcsText(entry.cancelled_pcs)}`;
        if (entry.status === 'requested') return `Requested ${pcsText(entry.requested_pcs)}`;
        if (entry.status === 'declined') return `Declined — ${pcsText(entry.requested_pcs)} stay on order`;
        return `Not included — ${entry.reason_label || 'not cancellable now'}`;
    };
    return (
        <section className="order-side-card" role="status" aria-live="polite" aria-label={title}>
            <div className="order-card-head">
                <div className="order-side-card__eyebrow">{title}</div>
                <AppButton variant="text" size="sm" onClick={onDismiss}>Dismiss</AppButton>
            </div>
            <div className="order-side-card__meta">{cancellationToast(kind, response)}</div>
            {entries.length > 0 && (
                <ul style={plainListStyle}>
                    {entries.map((entry) => (
                        <li key={`${entry.line_id}:${entry.status}`} style={rowStyle}>
                            <span>{entry.name || `Line ${entry.line_id}`}</span>
                            <span className={`vnx-pill vnx-pill--${CANCEL_RESULT_TONE[entry.status] || 'neutral'}`}>{labelFor(entry)}</span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
};

export const VendorOrderDetail = () => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';
    const { id } = useParams();
    const navigate = useNavigate();

    /* Action modals */
    const [actionModal, setActionModal] = useState({ open: false, kind: null });
    const [actionBusy, setActionBusy] = useState(false);
    /* Set when approve came back asking for the approver's note (OQ-10b):
       the server's own message, shown in the reopened approve dialog. */
    const [overNormNote, setOverNormNote] = useState('');
    /* Approval rejection is terminal and needs a typed reason — it keeps its
       own dialog because it is the approver's act, not the row's action. */
    const [rejectApprovalOpen, setRejectApprovalOpen] = useState(false);
    /* Mark dispatched (owner decision, seventh batch). */
    const [dispatchOpen, setDispatchOpen] = useState(false);
    /* Which download is in flight — 'xlsx' | 'pdf' | 'zip' | `item-<line>` |
       null. A single key (rather than a boolean per control) keeps the
       buttons mutually exclusive without four pieces of state. */
    const [busyDownload, setBusyDownload] = useState(null);
    const [lightboxIdx, setLightboxIdx] = useState(null);
    /* Line and remainder cancellation (W6-03, W8-02). */
    const [selectedLines, setSelectedLines] = useState(() => new Set());
    const [cancelDraft, setCancelDraft] = useState(null);
    const [cancelBusy, setCancelBusy] = useState(false);
    const [cancelError, setCancelError] = useState('');
    const [cancelResult, setCancelResult] = useState(null);
    const [declineOpen, setDeclineOpen] = useState(false);
    const cancelSaving = useRef(false);
    const cancelFirstField = useRef(null);

    /* Order and timeline read separately (React Query). Keyed by :id + role so
       a route param change refetches and the page skeleton shows again.
       data is null until the first success (RULEBOOK §5 loader gate stays on
       `!order`), and a timeline failure never reaches the page gate. */
    const orderQ = useApiQuery(
        ['vendors', 'order', { id, mine: isVendor }],
        () => (isVendor ? vendorOrderApi.getMine(id) : vendorOrderApi.get(id)).then((r) => r.data),
    );
    const timelineQ = useApiQuery(
        ['vendors', 'order-timeline', { id, mine: isVendor }],
        () => (isVendor ? vendorOrderApi.timelineMine(id) : vendorOrderApi.timeline(id)).then((r) => r.data || []),
    );
    const order = orderQ.data;
    const timeline = timelineQ.data;
    const loadError = orderQ.error || '';
    const itemPager = useClientPager(order?.items || []);

    usePageHeaderSet({
        label: isVendor ? 'Vendor Portal' : 'Vendors',
        title: order ? `Order ${order.order_no}` : 'Order',
        tag: isVendor
            ? 'Review the items and confirm or reject the order.'
            : 'Track the order, verify received pieces and reconcile stock.',
    });

    /* refetch both order + timeline (mutations + Retry button). */
    const load = () => Promise.all([orderQ.refetch(), timelineQ.refetch()]);

    /* Surface load failures as a toast the way the old loader did. */
    useEffect(() => { if (orderQ.error) toast.error(orderQ.error); }, [orderQ.error]);

    /* New route param → reset transient UI (lightbox). Data refetch is handled
       by the id being part of the query keys above. */
    useEffect(() => {
        setLightboxIdx(null);
        itemPager.setPage(1);
        setSelectedLines(new Set());
        setCancelDraft(null);
        setCancelError('');
        setCancelResult(null);
        setDeclineOpen(false);
        setDispatchOpen(false);
    // itemPager.setPage is stable React state dispatch; route id is the reset key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    /* A selection only ever holds lines the server still offers: after a
       refresh (someone received or cancelled pieces) the rest drop out. */
    const eligibleKey = (order?.line_cancellation?.eligible_line_ids || []).join(',');
    useEffect(() => {
        const eligible = new Set(eligibleKey ? eligibleKey.split(',').map(Number) : []);
        setSelectedLines((current) => {
            const next = new Set([...current].filter((lineId) => eligible.has(lineId)));
            return next.size === current.size ? current : next;
        });
    }, [eligibleKey]);

    const openAction = (kind) => { setOverNormNote(''); setActionModal({ open: true, kind }); };
    const closeAction = () => { setOverNormNote(''); setActionModal({ open: false, kind: null }); };

    /* Cancelling pieces changes commitments, which the lists, the norm
       allowance and the stock norm views are computed from. */
    const refreshAfterCancellation = () => {
        load();
        queryClient.invalidateQueries({ queryKey: ['vendors', 'orders'] });
        queryClient.invalidateQueries({ queryKey: ['vendors', 'order-stats'] });
        queryClient.invalidateQueries({ queryKey: ['vendors', 'order-analytics'] });
        queryClient.invalidateQueries({ queryKey: ['vendors', 'order-receipts'] });
        invalidateOrderCapacityViews();
    };

    const openCancellation = (kind) => {
        const policy = order?.line_cancellation;
        if (!policy) return;
        const items = order.items || [];
        let lines = [];
        let ineligible = [];
        if (kind === 'decide') {
            lines = (policy.pending_request?.lines || []).map((entry) => {
                const item = items.find((candidate) => Number(candidate.id) === Number(entry.line_id));
                return cancelLineFromItem(item || { id: entry.line_id, quantity: null }, {
                    name: entry.name ?? item?.snapshot_name,
                    code: entry.vendor_product_code ?? item?.snapshot_vendor_tag_id,
                    requestedAt: entry.remaining_at_request,
                    quantity: String(entry.quantity),
                });
            });
        } else if (kind === 'remaining') {
            ({ lines, ineligible } = remainingDraftParts(order));
        } else {
            lines = items.filter((item) => selectedLines.has(Number(item.id))).map((item) => cancelLineFromItem(item));
        }
        const method = kind === 'decide' ? 'finalise' : (policy.mode || 'finalise');
        setCancelDraft({
            kind, method, initialMethod: method, reason: '', vendorReference: '', ineligible,
            lines: lines.map((line) => ({ ...line, initialQuantity: line.quantity })),
        });
        setCancelError('');
    };

    const closeCancellation = () => {
        if (cancelBusy) return;
        setCancelDraft(null);
        setCancelError('');
    };

    const submitCancellation = async () => {
        if (cancelSaving.current || !cancelDraft || !order?.line_cancellation) return;
        const draft = cancelDraft;
        const policy = order.line_cancellation;
        const post = policy.stage === 'post_confirmation';
        const decide = draft.kind === 'decide';
        const finalising = decide || draft.method === 'finalise';
        const reason = draft.reason.trim();
        const vendorReference = draft.vendorReference.trim();
        const problems = [];
        if (reason.length < 3 || reason.length > 1000) problems.push('Give a reason of 3 to 1000 characters.');
        if (post && finalising && (vendorReference.length < 3 || vendorReference.length > 200)) {
            problems.push('Enter the vendor’s reference (3 to 200 characters).');
        }
        if (draft.kind === 'selected') {
            for (const line of draft.lines) {
                const raw = String(line.quantity).trim();
                const quantity = Number(raw);
                if (!/^\d+$/.test(raw) || quantity < 1 || line.unreceived == null || quantity > line.unreceived) {
                    problems.push(`${line.name || `Line ${line.id}`}: enter 1 to ${line.unreceived ?? 0} pcs.`);
                }
            }
        }
        if (problems.length) { setCancelError(problems.join(' ')); return; }

        /* The unreceived figures this screen showed. The server refuses with
           the current figures if any changed (COMMITMENT_CHANGED). */
        const expectedRemaining = Object.fromEntries(draft.lines
            .filter((line) => line.unreceived != null)
            .map((line) => [String(line.id), line.unreceived]));
        const common = {
            reason,
            ...(order.updated_at ? { expected_updated_at: order.updated_at } : {}),
            ...(post && !decide ? { mode: draft.method } : {}),
            ...(post && finalising ? { vendor_reference: vendorReference } : {}),
        };
        const request = decide
            ? () => vendorOrderApi.decideCancellation(id, { accept: true, ...common, expected_remaining: expectedRemaining })
            : draft.kind === 'remaining'
                ? () => vendorOrderApi.cancelLines(id, { all_eligible: true, ...common, expected_remaining: expectedRemaining })
                : () => vendorOrderApi.cancelLines(id, {
                    ...common,
                    lines: draft.lines.map((line) => ({
                        line_id: line.id,
                        quantity: Number(line.quantity),
                        ...(line.unreceived != null ? { expected_remaining: line.unreceived } : {}),
                    })),
                });

        cancelSaving.current = true;
        setCancelBusy(true);
        setCancelError('');
        try {
            const response = await request();
            setCancelResult({ kind: draft.kind, response });
            setCancelDraft(null);
            setSelectedLines(new Set());
            toast.success(cancellationToast(draft.kind, response));
            refreshAfterCancellation();
        } catch (err) {
            const status = err?.response?.status;
            const code = err?.response?.data?.code;
            const message = getApiErrorMessage(err, 'The cancellation was not saved. Check the figures and try again.');
            if ([403, 409].includes(status)) {
                /* Someone received, cancelled or decided in the meantime: re-read,
                   and show the current figures in the open form. */
                const [orderResult] = await load();
                const fresh = orderResult?.data;
                invalidateOrderCapacityViews();
                if (fresh && code === 'COMMITMENT_CHANGED') {
                    const byId = new Map((fresh.items || []).map((item) => [Number(item.id), item]));
                    setCancelDraft((current) => {
                        if (!current) return current;
                        /* "Every eligible line" is re-read as a whole: a line that
                           became eligible (its receipt was resolved) joins the
                           form, one that stopped being eligible leaves it. The
                           typed reason, reference and method stay. */
                        if (current.kind === 'remaining') {
                            const parts = remainingDraftParts(fresh);
                            return {
                                ...current,
                                ineligible: parts.ineligible,
                                lines: parts.lines.map((line) => ({ ...line, initialQuantity: line.quantity })),
                            };
                        }
                        return {
                            ...current,
                            lines: current.lines.map((line) => {
                                const item = byId.get(line.id);
                                if (!item) return line;
                                return {
                                    ...line,
                                    received: item.received_pcs ?? null,
                                    cancelled: lineCancelledPcs(item),
                                    unreceived: item.unreceived_pcs ?? null,
                                };
                            }),
                        };
                    });
                }
            }
            setCancelError(code === 'COMMITMENT_CHANGED'
                ? `${message} The figures below now show the current unreceived pieces.`
                : message);
        } finally {
            cancelSaving.current = false;
            setCancelBusy(false);
        }
    };

    const declineRequest = async (reason) => {
        if (cancelSaving.current) return;
        cancelSaving.current = true;
        setCancelBusy(true);
        try {
            const response = await vendorOrderApi.decideCancellation(id, {
                accept: false, reason, ...(order?.updated_at ? { expected_updated_at: order.updated_at } : {}),
            });
            setDeclineOpen(false);
            setCancelResult({ kind: 'decline', response });
            toast.success(cancellationToast('decline', response));
            refreshAfterCancellation();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'The request was not declined. Refresh and try again.'));
            if ([403, 409].includes(err?.response?.status)) { setDeclineOpen(false); load(); }
        } finally {
            cancelSaving.current = false;
            setCancelBusy(false);
        }
    };

    /* Back must land inside the app. Opened from an email or a bookmark there
       is no entry to go back to, and navigate(-1) leaves the app entirely. */
    const goBack = () => {
        if (Number(window.history.state?.idx) > 0) navigate(-1);
        else navigate(isVendor ? '/vendor/orders' : '/vendors/orders');
    };

    const onConfirmAction = async (reason) => {
        const kind = actionModal.kind;
        if (!kind) return;
        const typed = (reason || '').trim();
        const remarks = typed || null;
        setActionBusy(true);
        try {
            const map = {
                send:    () => vendorOrderApi.send(id, remarks),
                approve: () => vendorOrderApi.approve(id, remarks),
                cancel:  () => vendorOrderApi.cancel(id, remarks),
                complete:() => vendorOrderApi.complete(id, remarks),
                confirm: () => vendorOrderApi.confirmMine(id, remarks),
                reject:  () => vendorOrderApi.rejectMine(id, typed),
            };
            await map[kind]();
            toast.success('Order updated.');
            closeAction();
            load();
            /* Order status changed → refresh any orders list / analytics
               that may be cached so they reflect the new state. */
            queryClient.invalidateQueries({ queryKey: ['vendors', 'orders'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'order-stats'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'order-analytics'] });
            /* Send, approve, cancel and complete change commitments, which
               the norm allowance and stock norm views are computed from. */
            invalidateOrderCapacityViews();
        } catch (err) {
            if (kind === 'approve' && needsOverNormNote(err)) {
                /* Over norm, already counted: reopen approve asking for the
                   audited note, and retry with what the approver types. */
                setOverNormNote(getApiErrorMessage(err, 'This order is over norm. Give an approval note to approve it.'));
                setActionModal({ open: true, kind: 'approve' });
                return;
            }
            /* Any other refusal (including 403 APPROVAL_OVER_NORM_PERMISSION_REQUIRED
               and an over-norm refusal that cannot take a note) as it comes. */
            toast.error(getApiErrorMessage(err, 'Action failed.'));
            /* 409/403: the order moved on (or the matrix refused this role).
               Re-read so the buttons re-derive from fresh allowed_actions
               instead of offering the same stale action again. Whoever moved
               it also moved its commitments. */
            if ([403, 409].includes(err?.response?.status)) { load(); invalidateOrderCapacityViews(); }
        } finally { setActionBusy(false); }
    };

    /* One download pipeline for Excel, the order PDF, a single item's PDF and
       the all-items ZIP. `key` drives which control shows its busy state, so
       downloading item 7 never freezes the header buttons.

       Large orders are slow on purpose — a 324-line PDF takes ~10s to render
       and its ZIP is ~9 MB — hence the explicit busy labels rather than an
       optimistic "Saved!". */
    const runDownload = async ({ key, fetcher, filename, success, failure }) => {
        if (busyDownload) return;
        setBusyDownload(key);
        try {
            const blob = await fetcher();
            if (!blob || (typeof blob.size === 'number' && blob.size === 0)) {
                toast.error('That file came back empty. Try again.');
                return;
            }

            const objectUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = objectUrl;
            link.download = filename;
            document.body.appendChild(link);
            try {
                link.click();
            } finally {
                link.remove();
                window.setTimeout(() => URL.revokeObjectURL(objectUrl), 100);
            }
            toast.success(success);
        } catch (err) {
            toast.error(getApiErrorMessage(err, failure));
        } finally {
            setBusyDownload(null);
        }
    };

    const downloadExcel = () => runDownload({
        key: 'xlsx',
        fetcher: () => vendorOrderApi.exportMineXlsx(id),
        filename: `vendor-order-${order.order_no}.xlsx`,
        success: 'Order Excel downloaded.',
        failure: 'Could not download the order Excel. Try again.',
    });

    const downloadOrderPdf = () => runDownload({
        key: 'pdf',
        fetcher: () => (isVendor ? vendorOrderApi.exportMinePdf(id) : vendorOrderApi.exportPdf(id)),
        filename: `vendor-order-${order.order_no}.pdf`,
        success: 'Order PDF downloaded.',
        failure: 'Could not download the order PDF. Try again.',
    });

    const downloadItemsZip = () => runDownload({
        key: 'zip',
        fetcher: () => (isVendor ? vendorOrderApi.exportMineItemsZip(id) : vendorOrderApi.exportItemsZip(id)),
        filename: `vendor-order-${order.order_no}-items.zip`,
        success: 'All item PDFs downloaded.',
        failure: 'Could not build the item PDFs. Try again.',
    });

    const downloadItemPdf = (item, line) => runDownload({
        key: `item-${line}`,
        fetcher: () => (isVendor
            ? vendorOrderApi.exportMineItemPdf(id, line)
            : vendorOrderApi.exportItemPdf(id, line)),
        filename: `${order.order_no}-item-${String(line).padStart(3, '0')}.pdf`,
        success: `Item ${line} PDF downloaded.`,
        failure: 'Could not download that item. Try again.',
    });

    if (loadError && !order) {
        return (
            <div className="page vnx">
                <div className="vnx-empty" role="alert">
                    <strong>Could not load order</strong>
                    {loadError || 'Order not found.'}
                    <div className="vnx-empty__action">
                        <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>
                            Retry
                        </AppButton>
                    </div>
                </div>
            </div>
        );
    }

    /* First load: a skeleton shaped like the page (header bar, items column,
       sidebar cards) instead of one full-page loader (W7-02), still gated on
       data EXISTENCE. Back works while it loads. */
    if (!order) {
        return (
            <div className="page vnx" aria-busy="true">
                <span className="sr-only" role="status">Loading order…</span>
                <div className="order-detail-wrap">
                    <div className="order-detail-header">
                        <div className="order-detail-header__left">
                            <AppButton variant="ghost" size="sm" icon={<IconArrowL size={13} />} onClick={goBack}>
                                Back
                            </AppButton>
                            <div style={{ minWidth: 'min(40vw, calc(var(--space-24) * 2))' }}>
                                <div className="order-detail-header__eyebrow">Order</div>
                                <EntitySkeletonList count={1} />
                            </div>
                        </div>
                    </div>
                    <div className="order-detail-body">
                        <div className="order-detail-main">
                            <EntitySkeletonList count={2} />
                            <div className="order-side-card">
                                <div className="order-side-card__eyebrow">Items</div>
                                <EntitySkeletonList count={4} className="order-side-note" />
                            </div>
                        </div>
                        <aside className="order-detail-side">
                            <EntitySkeletonList count={4} />
                        </aside>
                    </div>
                </div>
            </div>
        );
    }

    /* Action buttons come ONLY from the server's allowed_actions: the
       transition matrix evaluated for this viewer on the row just read. A
       response without the field shows no actions rather than guessing.
       The mutation re-checks the matrix under FOR UPDATE regardless. */
    const allowed = new Set(Array.isArray(order.allowed_actions) ? order.allowed_actions : []);
    const canSend           = allowed.has('send');
    const canApprove        = allowed.has('approve');
    const canRejectApproval = allowed.has('reject_approval');
    const canCancel         = allowed.has('cancel');
    const canComplete       = allowed.has('complete');
    const canConfirm        = allowed.has('vendor_confirm');
    const canReject         = allowed.has('vendor_reject');
    const canDispatch       = allowed.has('vendor_dispatch');

    /* Line and remainder cancellation, drawn only from the server's policy
       (order.line_cancellation) and each item's cancellation picture. */
    const cancelPolicy = !isVendor ? order.line_cancellation || null : null;
    const eligibleIds = new Set(cancelPolicy?.eligible_line_ids || []);
    const canSelectLines = Boolean(cancelPolicy?.available
        && (cancelPolicy.can_finalise || cancelPolicy.can_request) && eligibleIds.size > 0);
    const pendingRequest = cancelPolicy?.pending_request || null;
    const postConfirmation = cancelPolicy?.stage === 'post_confirmation';
    const orderClosed = cancelPolicy?.stage === 'closed';
    const requestMode = postConfirmation && cancelPolicy?.mode === 'request';
    const allEligibleSelected = eligibleIds.size > 0 && [...eligibleIds].every((lineId) => selectedLines.has(lineId));
    const toggleLine = (lineId) => setSelectedLines((current) => {
        const next = new Set(current);
        if (next.has(lineId)) next.delete(lineId); else next.add(lineId);
        return next;
    });
    const toggleAllEligible = () => setSelectedLines(allEligibleSelected ? new Set() : new Set(eligibleIds));
    const cancellationHint = !cancelPolicy ? null
        : orderClosed
            ? 'This order is closed, so nothing is owed on it. Pieces that were not received are counted as cancelled.'
        : cancelPolicy.available === false
            ? 'Line cancellation is unavailable here: received pieces are not tracked for this order on this database.'
            : pendingRequest
                ? 'A cancellation request is waiting for a decision; nothing else can be cancelled on this order until it is decided.'
                : !postConfirmation
                ? 'Only unreceived pieces can be cancelled; received pieces keep their history.'
                : requestMode
                    ? 'The vendor has confirmed this order. A cancellation goes to inventory or admin as a request; the pieces stay committed until they finalise it.'
                    : 'The vendor has confirmed this order. Cancellations are finalised with the vendor’s reference; only unreceived pieces are released.';
    /* Wording only, never visibility: a showroom send lands in head office's
       approval queue, an approver's send goes straight to the vendor. */
    const sendsForApproval = isShowroomOrderRole(user);

    const totalPcs = (order.items || []).reduce((sum, item) => sum + itemQuantity(item.quantity), 0);
    /* Line numbers are absolute across the whole order, not per page — they
       must match the "Item N" on the PDF and the archive entry name, so they
       come from the full item list rather than the pager's slice. */
    const lineByItemId = new Map((order.items || []).map((item, index) => [item.id, index + 1]));
    /* Category → product rollup comes from the API (same numbers the Excel
       and PDF print); older cached responses may predate it. */
    const summary = order.summary || { totals: null, categories: [] };
    const vendorInstructions = order.order_type === 'replacement'
        ? order.vendor_instructions || order.manager_remarks
        : order.manager_remarks;
    const vendorReplyLabel = order.status === 'rejected_by_vendor' ? 'Vendor rejection' : 'Vendor reply';
    const photoItems = (order.items || []).filter((entry) => entry.primary_photo_url);

    /* Completion is commercial: it closes the order, it does not receive
       stock. Outstanding pieces stay committed until a receipt is verified
       and reflected (staff-only field; drafts and legacy orders have none). */
    const outstandingPcs = order.outstanding_pcs == null || !Number.isFinite(Number(order.outstanding_pcs))
        ? null
        : Number(order.outstanding_pcs);
    const completeMessage = outstandingPcs == null
        ? 'Marking completed does not receive stock. Committed pieces stay committed until receipts are verified and reflected in stock.'
        : `Marking completed does not receive stock. ${outstandingPcs.toLocaleString('en-IN')} pcs stay committed until receipts are verified and reflected in stock.`;

    const kind = actionModal.kind;
    const approveNeedsNote = kind === 'approve' && Boolean(overNormNote);
    const actionTitle = {
        send:     sendsForApproval ? 'Submit order for approval?' : 'Send order to vendor?',
        approve:  `Approve order ${order.order_no}?`,
        cancel:   'Cancel this order?',
        complete: 'Mark order as completed?',
        confirm:  'Confirm this order?',
        reject:   'Reject this order?',
    }[kind] || '';
    const actionMessage = {
        send:     sendsForApproval
            ? 'Head office reviews it before the vendor sees it. Remarks are optional and reach the vendor once it is approved.'
            : 'Remarks are optional and reach the vendor with the order.',
        approve:  approveNeedsNote
            ? `${overNormNote} ${OVER_NORM_NOTE_COPY}`
            : `This sends it to ${order.vendor_name || 'the vendor'} right away${order.branch_code ? ` on behalf of ${order.branch_code}` : ''}. Remarks are optional and visible to the vendor.`,
        cancel:   'Remarks are optional and visible to the other side.',
        complete: completeMessage,
        confirm:  'Remarks are optional and visible to the showroom.',
        reject:   'Tell the manager why you are rejecting. They will see this reason.',
    }[kind] || '';
    const actionConfirmLabel = {
        send:     sendsForApproval ? 'Submit' : 'Send',
        approve:  'Approve & send',
        cancel:   'Cancel order',
        complete: 'Mark completed',
        confirm:  'Confirm',
        reject:   'Reject',
    }[kind] || 'OK';

    return (
        <div className="page vnx">
            <div className="order-detail-wrap">
                {/* Header bar */}
                <div className="order-detail-header">
                    <div className="order-detail-header__left">
                        <AppButton variant="ghost" size="sm" icon={<IconArrowL size={13} />} onClick={goBack}>
                            Back
                        </AppButton>
                        <div>
                            <div className="order-detail-header__eyebrow">Order</div>
                            <div className="order-detail-header__title">{order.order_no}</div>
                        </div>
                        <span className={`vnx-pill vnx-pill--${STATUS_TONE[order.status] || 'neutral'}`}>
                            {order.status_display}
                        </span>
                        {order.order_type === 'replacement' && (
                            <span className="vnx-pill vnx-pill--info">Replacement Order</span>
                        )}
                    </div>
                    <div className="order-detail-header__actions">
                        {isVendor && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconDownload size="var(--icon-sm)" />}
                                loading={busyDownload === 'xlsx'}
                                disabled={!!busyDownload && busyDownload !== 'xlsx'}
                                onClick={downloadExcel}
                            >
                                {busyDownload === 'xlsx' ? 'Downloading…' : 'Excel'}
                            </AppButton>
                        )}
                        {/* PDF is available to staff and vendor alike — the
                            manager side previously had no download at all. */}
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconDownload size="var(--icon-sm)" />}
                            loading={busyDownload === 'pdf'}
                            disabled={!!busyDownload && busyDownload !== 'pdf'}
                            onClick={downloadOrderPdf}
                        >
                            {busyDownload === 'pdf' ? 'Building…' : 'Order PDF'}
                        </AppButton>
                        {(order.items?.length || 0) > 0 && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconDownload size="var(--icon-sm)" />}
                                loading={busyDownload === 'zip'}
                                disabled={!!busyDownload && busyDownload !== 'zip'}
                                onClick={downloadItemsZip}
                                title={`One PDF per item (${order.items.length}), zipped together`}
                            >
                                {busyDownload === 'zip' ? 'Building…' : 'All items (ZIP)'}
                            </AppButton>
                        )}
                        {canSend     && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('send')}>{sendsForApproval ? 'Submit for approval' : 'Send to vendor'}</AppButton>}
                        {/* Placed with the actions so an approver cannot miss
                            it on the way to the Approve button. */}
                        {!isVendor && (order.item_warnings || []).length > 0 && (
                            <span className="vnx-pill vnx-pill--warning" title={order.item_warnings.map((w) => `${w.name || 'Item'}: ${itemWarningText(w)}`).join(' · ')}>
                                {order.item_warnings.length} item{order.item_warnings.length === 1 ? '' : 's'} changed since raised
                            </span>
                        )}
                        {canApprove  && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('approve')}>Approve &amp; send to vendor</AppButton>}
                        {canRejectApproval && <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => setRejectApprovalOpen(true)}>Reject</AppButton>}
                        {canComplete && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('complete')}>Mark completed</AppButton>}
                        {canConfirm  && <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openAction('confirm')}>Confirm order</AppButton>}
                        {canDispatch && <AppButton variant="primary" size="sm" icon={<IconTruck size={13} />} onClick={() => setDispatchOpen(true)}>Mark dispatched</AppButton>}
                        {canReject   && <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => openAction('reject')}>Reject</AppButton>}
                        {canCancel   && <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => openAction('cancel')}>Cancel order</AppButton>}
                    </div>
                </div>

                {/* 2-column body: items grid + sidebar */}
                <div className="order-detail-body">
                    {/* ─── Main column: items ─────────────────────────────── */}
                    <div className="order-detail-main">
                        {!isVendor && <VendorOrderReceipts key={`${id}:${user?.account_type}:${user?.id || user?.sub}`} order={order} user={user} onChanged={load} />}
                        {/* Category rollup — a 324-line order can't be read
                            item by item; this answers "how much gold, how many
                            carats, how many rings" in one look. */}
                        {summary.categories.length > 0 && (
                            <div className="order-side-card order-summary">
                                <div className="order-card-head">
                                    <div className="order-side-card__eyebrow">Category Summary</div>
                                    {summary.totals && (
                                        <span className="vnx-pill vnx-pill--neutral">
                                            {summary.totals.lines} line{summary.totals.lines === 1 ? '' : 's'} · {piecesText(summary.totals)}
                                        </span>
                                    )}
                                </div>

                                <div className="order-summary__cats">
                                    {summary.categories.map((cat) => (
                                        <div key={cat.key} className="order-summary__cat">
                                            <div className="order-summary__cathead">
                                                <span className={`vnx-cat vnx-cat--${cat.key}`}>{cat.label}</span>
                                                <span className="order-summary__headline">
                                                    {/* Diamond is bought by carat, gold and PJWS by weight. */}
                                                    {cat.measure === 'carat'
                                                        ? summaryAmount(cat.diamondCarat, 'ct')
                                                        : summaryAmount(cat.netWeight, 'g')}
                                                </span>
                                                <span className="order-summary__pcs">{piecesText(cat)}</span>
                                            </div>

                                            <div className="order-summary__rows" role="table" aria-label={`${cat.label} products`}>
                                                <div className="order-summary__row order-summary__row--head" role="row">
                                                    <span role="columnheader">Product</span>
                                                    <span role="columnheader">Pcs</span>
                                                    <span role="columnheader">Net wt</span>
                                                    <span role="columnheader">{cat.measure === 'carat' ? 'Carat' : 'Gross wt'}</span>
                                                </div>
                                                {cat.products.map((product) => (
                                                    <div key={product.name} className="order-summary__row" role="row">
                                                        <span role="cell" title={product.name}>{product.name}</span>
                                                        <span role="cell">{product.pieces}</span>
                                                        <span role="cell">{summaryAmount(product.netWeight, 'g')}</span>
                                                        <span role="cell">
                                                            {cat.measure === 'carat'
                                                                ? summaryAmount(product.diamondCarat, 'ct')
                                                                : summaryAmount(product.grossWeight, 'g')}
                                                        </span>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {cancelResult && (
                            <CancellationResult result={cancelResult} onDismiss={() => setCancelResult(null)} />
                        )}

                        {/* A pending post-confirmation request (W8-02): nothing
                            moves until inventory or admin decide it. */}
                        {pendingRequest && (
                            <section className="order-side-card" aria-label="Pending cancellation request">
                                <div className="order-card-head">
                                    <div className="order-side-card__eyebrow">Cancellation requested</div>
                                    <span className="vnx-pill vnx-pill--warning">
                                        {pcsText(pendingRequest.requested_pcs)} awaiting a decision
                                    </span>
                                </div>
                                <div className="order-side-card__meta">
                                    By {pendingRequest.requested_by_name || 'a staff member'}
                                    {pendingRequest.requested_at ? ` · ${formatDateTime(pendingRequest.requested_at)}` : ''}
                                </div>
                                {pendingRequest.reason && <p style={{ ...noteStyle, marginTop: 'var(--space-2)' }}>{pendingRequest.reason}</p>}
                                <ul style={plainListStyle}>
                                    {pendingRequest.lines.map((line) => (
                                        <li key={line.line_id} style={noteStyle}>
                                            {line.name || `Line ${line.line_id}`}{line.vendor_product_code ? ` · ${line.vendor_product_code}` : ''} — {pcsText(line.quantity)}
                                        </li>
                                    ))}
                                </ul>
                                {cancelPolicy.can_decide ? (
                                    <div style={{ ...rowStyle, marginTop: 'var(--space-3)' }}>
                                        <AppButton variant="primary" size="sm" icon={<IconCheck size={13} />} onClick={() => openCancellation('decide')} disabled={cancelBusy}>
                                            Finalise cancellation
                                        </AppButton>
                                        <AppButton variant="secondary" size="sm" icon={<IconX size={13} />} className="is-danger-subtle" onClick={() => setDeclineOpen(true)} disabled={cancelBusy}>
                                            Decline request
                                        </AppButton>
                                    </div>
                                ) : (
                                    <p style={{ ...noteStyle, marginTop: 'var(--space-2)' }}>
                                        Inventory or admin finalise it with the vendor’s reference. Until then the pieces stay committed.
                                    </p>
                                )}
                            </section>
                        )}

                        <div className="order-side-card">
                            <div className="order-card-head">
                                <div className="order-side-card__eyebrow">Items</div>
                                <span className="vnx-pill vnx-pill--info">
                                    {order.items?.length || 0} item{order.items?.length === 1 ? '' : 's'} · {totalPcs} pcs
                                </span>
                            </div>
                            {cancellationHint && <div className="order-side-card__meta">{cancellationHint}</div>}
                            {canSelectLines && (
                                <div style={{ ...rowStyle, justifyContent: 'space-between', marginTop: 'var(--space-2)' }}>
                                    <label style={checkLabelStyle}>
                                        <input
                                            type="checkbox"
                                            style={checkInputStyle}
                                            checked={allEligibleSelected}
                                            onChange={toggleAllEligible}
                                            disabled={cancelBusy}
                                        />
                                        Select all eligible lines ({eligibleIds.size})
                                    </label>
                                    <div style={rowStyle}>
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            onClick={() => openCancellation('selected')}
                                            disabled={!selectedLines.size || cancelBusy}
                                        >
                                            {requestMode ? `Request cancellation of selected (${selectedLines.size})` : `Cancel selected (${selectedLines.size})`}
                                        </AppButton>
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            icon={<IconX size={13} />}
                                            className="is-danger-subtle"
                                            onClick={() => openCancellation('remaining')}
                                            disabled={cancelBusy}
                                        >
                                            {requestMode ? 'Request cancellation of remaining quantity' : 'Cancel remaining quantity'}
                                        </AppButton>
                                    </div>
                                </div>
                            )}
                            <div className="order-item-grid">
                                {itemPager.pageRows.map((item) => {
                                    const line = lineByItemId.get(item.id);
                                    return (
                                        <div key={item.id} className="order-item-card">
                                            {/* A real button: focusable, named, and disabled when
                                                there is no photo to open. */}
                                            <button
                                                type="button"
                                                className="order-item-card__photo"
                                                aria-label={`Open photo of ${item.snapshot_name}`}
                                                disabled={!item.primary_photo_url}
                                                onClick={() => {
                                                    const photoIndex = photoItems.findIndex((entry) => entry.id === item.id);
                                                    if (photoIndex >= 0) setLightboxIdx(photoIndex);
                                                }}
                                            >
                                                <SafeProductImg src={item.primary_photo_url} alt={item.snapshot_name} />
                                            </button>
                                            <div className="order-item-card__body">
                                                <div className="order-item-card__head">
                                                    <div className="order-item-card__title" title={item.snapshot_name}>
                                                        {item.snapshot_name}
                                                    </div>
                                                    <span className="vnx-code">× {itemQuantity(item.quantity)}</span>
                                                    <AppButton
                                                        variant="ghost"
                                                        size="sm"
                                                        icon={<IconDownload size={12} />}
                                                        loading={busyDownload === `item-${line}`}
                                                        disabled={!!busyDownload && busyDownload !== `item-${line}`}
                                                        title={`Download item ${line} as PDF`}
                                                        aria-label={`Download ${item.snapshot_name} as PDF`}
                                                        onClick={() => downloadItemPdf(item, line)}
                                                    />
                                                </div>
                                                <div className="order-item-card__meta">
                                                    <span className="vnx-code vnx-code--soft" title="Vendor Product Code">
                                                        Vendor Product Code: {item.snapshot_vendor_tag_id || '—'}
                                                    </span>
                                                    <span className={`vnx-cat vnx-cat--${CAT_SLUG_ALIAS[item.snapshot_master_category] || item.snapshot_master_category}`}>
                                                        {catLabel(item.snapshot_master_category)}
                                                    </span>
                                                </div>
                                                <div className="order-item-card__weights">
                                                    <span>Net <strong>{formatMetric(item.snapshot_net_weight, 'g')}</strong></span>
                                                    <span>Gross <strong>{formatMetric(item.snapshot_gross_weight, 'g')}</strong></span>
                                                    {itemQuantity(item.quantity) > 1 && finiteMetric(item.snapshot_net_weight) !== null && (
                                                        <span className="vnx-muted">
                                                            net total {formatMetric(finiteMetric(item.snapshot_net_weight) * itemQuantity(item.quantity), 'g')}
                                                        </span>
                                                    )}
                                                    {finiteMetric(item.snapshot_diamond_carat) !== null && (
                                                        <span>Diamond <strong>{formatMetric(item.snapshot_diamond_carat, 'ct')}</strong></span>
                                                    )}
                                                </div>
                                                {/* Staff: the line's cancellation picture —
                                                    unknown counts read "Not tracked", never 0. */}
                                                {!isVendor && item.cancellation && (
                                                    <div style={{ display: 'grid', gap: 'var(--space-1)', fontSize: 'var(--fs-xs)', color: 'var(--color-text-soft)' }}>
                                                        <LineFigures
                                                            ordered={itemQuantity(item.quantity)}
                                                            received={item.received_pcs}
                                                            cancelled={lineCancelledPcs(item)}
                                                            unreceived={item.unreceived_pcs}
                                                            closed={orderClosed}
                                                        />
                                                        {item.cancellation.reason_code && item.cancellation.reason_code !== 'NOTHING_UNRECEIVED' && (
                                                            <span className="vnx-muted">{item.cancellation.reason_label}</span>
                                                        )}
                                                        {canSelectLines && item.cancellation.eligible && eligibleIds.has(Number(item.id)) && (
                                                            <label style={checkLabelStyle}>
                                                                <input
                                                                    type="checkbox"
                                                                    style={checkInputStyle}
                                                                    checked={selectedLines.has(Number(item.id))}
                                                                    onChange={() => toggleLine(Number(item.id))}
                                                                    disabled={cancelBusy}
                                                                    aria-label={`Select ${item.snapshot_name} for cancellation`}
                                                                />
                                                                Select for cancellation
                                                            </label>
                                                        )}
                                                    </div>
                                                )}
                                                {/* Vendor: pieces no longer owed are shown so they are never made. */}
                                                {isVendor && Number(item.cancelled_qty) > 0 && (
                                                    <span className="vnx-pill vnx-pill--neutral">
                                                        {Number(item.cancelled_qty).toLocaleString('en-IN')} cancelled · {Math.max(0, itemQuantity(item.quantity) - Number(item.cancelled_qty)).toLocaleString('en-IN')} to supply
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                            <AppPagination
                                page={itemPager.page}
                                pageCount={itemPager.pages}
                                totalRecords={itemPager.filteredTotal}
                                onChange={itemPager.setPage}
                                ariaLabel="Order items pagination"
                            />
                        </div>
                    </div>

                    {/* ─── Sidebar: vendor / dates / remarks / timeline ───── */}
                    <aside className="order-detail-side">
                        <div className="order-side-card">
                            <div className="order-side-card__eyebrow">Vendor</div>
                            <div className="order-side-card__title">{order.vendor_name}</div>
                            {order.contact_person && (
                                <div className="order-side-card__meta">Contact: {order.contact_person}</div>
                            )}
                            {order.vendor_email && (
                                <div className="order-side-card__meta">{order.vendor_email}</div>
                            )}
                            {order.vendor_mobile && (
                                <div className="order-side-card__meta">{order.vendor_mobile}</div>
                            )}
                        </div>

                        {order.branch_code && (
                            <div className="order-side-card">
                                <div className="order-side-card__eyebrow">Showroom</div>
                                <div className="order-side-card__title">{order.branch_code}</div>
                                {order.branch_name && (
                                    <div className="order-side-card__meta">{order.branch_name}</div>
                                )}
                                {!isVendor && order.created_by_name && (
                                    <div className="order-side-card__meta">Requested by {order.created_by_name}</div>
                                )}
                                {!isVendor && order.approved_by_name && (
                                    <div className="order-side-card__meta">
                                        {order.status === 'rejected_by_approver' ? 'Rejected' : 'Approved'} by {order.approved_by_name}
                                    </div>
                                )}
                            </div>
                        )}

                        <div className="order-side-card">
                            <div className="order-side-card__eyebrow">Dates · IST</div>
                            <dl className="order-side-dates">
                                <DateRow label="Created"   value={order.created_at} />
                                {order.submitted_at && <DateRow label="Submitted for approval" value={order.submitted_at} />}
                                {order.sent_at      && <DateRow label="Sent"      value={order.sent_at} />}
                                {order.confirmed_at && <DateRow label="Confirmed" value={order.confirmed_at} />}
                                {order.dispatched_at && (
                                    <DateRow
                                        label="Dispatched"
                                        value={order.dispatched_at}
                                        note={order.dispatch_reference ? `Ref. ${order.dispatch_reference}` : null}
                                    />
                                )}
                                {order.rejected_at  && <DateRow label="Rejected"  value={order.rejected_at} />}
                                {order.cancelled_at && <DateRow label="Cancelled" value={order.cancelled_at} />}
                                {order.completed_at && <DateRow label="Completed" value={order.completed_at} />}
                            </dl>
                        </div>

                        {(vendorInstructions || order.vendor_remarks || (!isVendor && order.approval_reason)) && (
                            <div className="order-side-card">
                                <div className="order-side-card__eyebrow">Instructions &amp; Replies</div>
                                {!isVendor && order.approval_reason && (
                                    <div className="order-side-remark">
                                        <div className="order-side-card__meta">
                                            {order.status === 'rejected_by_approver' ? 'Approval rejected' : 'Approval note'}
                                        </div>
                                        <p>{order.approval_reason}</p>
                                    </div>
                                )}
                                {vendorInstructions && (
                                    <div className="order-side-remark">
                                        <div className="order-side-card__meta">
                                            {order.order_type === 'replacement' ? 'Vendor Instructions' : 'From Sunaar'}
                                        </div>
                                        <p>{vendorInstructions}</p>
                                    </div>
                                )}
                                {order.vendor_remarks && (
                                    <div className="order-side-remark">
                                        <div className="order-side-card__meta">{vendorReplyLabel}</div>
                                        <p>{order.vendor_remarks}</p>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Timeline owns its own state: a failed history read is
                            an error with a retry, never "No events yet." */}
                        <div className="order-side-card">
                            <div className="order-side-card__eyebrow">
                                Timeline ({timeline ? timeline.length : '—'})
                            </div>
                            {timelineQ.loading ? (
                                <EntitySkeletonList count={3} className="order-side-note" />
                            ) : timelineQ.error ? (
                                <div className="order-timeline-error" role="alert">
                                    <span>Could not load the timeline.</span>
                                    <AppButton
                                        variant="text"
                                        size="sm"
                                        icon={<IconRefresh size={13} />}
                                        loading={timelineQ.isFetching}
                                        onClick={() => timelineQ.refetch()}
                                    >
                                        Retry
                                    </AppButton>
                                </div>
                            ) : timeline.length === 0 ? (
                                <div className="order-side-card__meta order-side-note">
                                    No events yet.
                                </div>
                            ) : (
                                <>
                                    {timelineQ.backgroundError && (
                                        <div className="order-timeline-error" role="status">
                                            <span>Timeline refresh failed — showing the last loaded events.</span>
                                            <AppButton
                                                variant="text"
                                                size="sm"
                                                icon={<IconRefresh size={13} />}
                                                loading={timelineQ.isFetching}
                                                onClick={() => timelineQ.refetch()}
                                            >
                                                Retry
                                            </AppButton>
                                        </div>
                                    )}
                                    <ol className="order-timeline">
                                        {timeline.map((step) => (
                                            <li key={step.id}>
                                                <span className="order-timeline__dot" aria-hidden />
                                                <div>
                                                    <div className="order-timeline__title">
                                                        {step.to_status_display}
                                                    </div>
                                                    <div className="order-timeline__when">
                                                        {formatDateTime(step.created_at)}
                                                        {step.actor_name && <> · {step.actor_name}</>}
                                                    </div>
                                                    {step.remarks && (
                                                        <div className="order-timeline__remarks">
                                                            {step.remarks}
                                                        </div>
                                                    )}
                                                </div>
                                            </li>
                                        ))}
                                    </ol>
                                </>
                            )}
                        </div>
                    </aside>
                </div>
            </div>

            <PhotoLightbox
                open={lightboxIdx !== null}
                onClose={() => setLightboxIdx(null)}
                photos={photoItems.map((it) => ({ url: it.primary_photo_url, alt: it.snapshot_name, caption: `${it.snapshot_name} · ${it.snapshot_vendor_tag_id}` }))}
                index={lightboxIdx ?? 0}
                onIndexChange={setLightboxIdx}
            />

            {/* One labelled, counted note field for every row action. A vendor
                rejection requires the reason; the rest take optional remarks. */}
            <ConfirmWithReasonDialog
                open={actionModal.open}
                busy={actionBusy}
                tone={kind === 'reject' || kind === 'cancel' ? 'danger' : 'primary'}
                title={actionTitle}
                message={actionMessage}
                reasonRequired={kind === 'reject' || approveNeedsNote}
                reasonLabel={kind === 'reject' ? 'Reason for rejecting'
                    : (approveNeedsNote ? 'Approval note (audited, visible to the vendor)' : 'Remarks (optional)')}
                placeholder={approveNeedsNote ? 'Why approve this order over norm? 3 to 1000 characters.' : undefined}
                maxLength={1000}
                presets={kind === 'reject' ? VENDOR_REJECT_PRESETS : []}
                confirmLabel={actionConfirmLabel}
                onCancel={() => !actionBusy && closeAction()}
                onConfirm={onConfirmAction}
            />

            {cancelPolicy && (
                <CancellationDrawer
                    open={Boolean(cancelDraft)}
                    draft={cancelDraft}
                    setDraft={setCancelDraft}
                    order={order}
                    busy={cancelBusy}
                    error={cancelError}
                    onSubmit={submitCancellation}
                    onClose={closeCancellation}
                    firstFieldRef={cancelFirstField}
                />
            )}

            {/* Kept mounted while open even if a refresh drops the action, so
                an in-flight save is never torn down mid-request. */}
            {(canDispatch || dispatchOpen) && (
                <DispatchOrderDrawer
                    open={dispatchOpen}
                    order={order}
                    isVendor={isVendor}
                    onClose={() => setDispatchOpen(false)}
                    onDispatched={() => { setDispatchOpen(false); load(); }}
                    onStale={() => { setDispatchOpen(false); load(); }}
                />
            )}

            {pendingRequest && cancelPolicy?.can_decide && (
                <ConfirmWithReasonDialog
                    open={declineOpen}
                    title="Decline this cancellation request?"
                    message={`The ${pcsText(pendingRequest.requested_pcs)} stay on order and committed. Your reason is recorded on the order timeline.`}
                    reasonLabel="Reason for declining"
                    confirmLabel="Decline request"
                    tone="danger"
                    busy={cancelBusy}
                    onCancel={() => !cancelBusy && setDeclineOpen(false)}
                    onConfirm={declineRequest}
                />
            )}

            <ConfirmWithReasonDialog
                open={rejectApprovalOpen}
                title={`Reject order ${order.order_no}?`}
                message={`This is final — ${order.branch_code || 'the showroom'} has to raise a fresh order. ${order.vendor_name || 'The vendor'} is never notified.`}
                reasonLabel="Reason for rejection"
                presets={ORDER_REJECT_PRESETS}
                confirmLabel="Reject order"
                tone="danger"
                busy={actionBusy}
                onCancel={() => !actionBusy && setRejectApprovalOpen(false)}
                onConfirm={async (reason) => {
                    setRejectApprovalOpen(false);
                    setActionBusy(true);
                    try {
                        await vendorOrderApi.rejectApproval(id, reason);
                        toast.success('Order rejected.');
                        load();
                        queryClient.invalidateQueries({ queryKey: ['vendors', 'orders'] });
                        /* Rejection releases the order's commitments. */
                        invalidateOrderCapacityViews();
                    } catch (err) {
                        toast.error(getApiErrorMessage(err, 'Could not reject the order.'));
                        if ([403, 409].includes(err?.response?.status)) { load(); invalidateOrderCapacityViews(); }
                    } finally {
                        setActionBusy(false);
                    }
                }}
            />
        </div>
    );
};

const DateRow = ({ label, value, note = null }) => (
    <>
        <dt>{label}</dt>
        <dd>
            {formatDateTime(value)}
            {note && (
                <span style={{ display: 'block', fontSize: 'var(--fs-xs)', color: 'var(--text-soft)', overflowWrap: 'anywhere' }}>
                    {note}
                </span>
            )}
        </dd>
    </>
);

export default VendorOrderDetail;
