/* ───────────────────────────────────────────────────────────────────────
   Order and receipt exceptions — /vendors/order-exceptions (W6-02, RCPT-04).

   One queue for everything that is stuck between an order and stock:
     - orders marked completed whose pieces never reached stock,
     - receipts in exception, awaiting verification or awaiting stock proof,
     - order lines with no commitment and commitments on a changed scope,
     - capacity rejections and advance-order exceptions (last 90 days).

   Layout (approved design canvas): the queue card opens on a tab strip with
   the owner's names (owner answer D-Order-exceptions-VendorO-7, 19-Sep): No
   verified receipt, Receipt issues (receipt exceptions and receipts awaiting
   verification), Waiting for stock fetch, Old orders to review, Mapping
   issues, Cap rejections, Advance orders (both advance-order types) and
   Cancellation requests, each with the server's count pill; the first tab is
   selected when the URL names none. A tab writes its types as one ?type=
   csv. Below the tabs sit the View / Showrooms / Vendor / Age filters, the
   export ('Export all N' once the queue's size is known), an as-of line, the
   selected tab's explanation and the queue. On the order-line tabs (Old
   orders to review, Mapping issues, Cap rejections) each row also names its
   first line, the product and slab, and the effect on the showroom's norm
   arithmetic (owner answer D-Order-exceptions-VendorO-8). A second card, "Open pieces by
   vendor and age", ages every piece not yet verified into stock by the days
   since its order was sent to the vendor, in every order state that holds a
   commitment; an order still awaiting approval has no sent date and sits
   under No date recorded (owner answer, 19-Sep). The page owns that card's
   read, so Refresh and the live order events refetch it with the queue.

   Every figure comes from the W5-02 endpoints (exceptions, exceptions/summary,
   exceptions/export.xlsx): the tab counts, the list total and the export rows
   agree for the same filters. The summary is read WITHOUT the type filter, so
   every tab keeps its own count. Approvers see every row; showroom roles see
   their own showrooms read-only, and the screen states that scope in the
   server's own words.

   Missing is never zero: a type whose source table is not configured on this
   database reads "Not configured", a failed count reads "Unavailable", an
   unrecorded piece count reads "Not recorded", an exception with no start
   time reads "Not known", and while a count or the queue is still loading no
   figure (not even the pager's record count) is shown.

   Owner deadlines (OQ-17, U246): confirm within 2 days of sending, deliver
   (dispatch) within 15 days of confirmation, verify a receipt within 2 days
   of arrival. The "Overdue (owner deadline)" view sends overdue=true to the
   summary and the queue; every row of a type with a deadline carries
   sla { days, overdue }, each summary type its overdue count, and the queue
   card's sub line the summary's overdue_total. A row's age
   chip is danger when row.sla says overdue, otherwise it follows its age
   bucket (over 30 days danger, 16–30 warning, 15 or fewer neutral). The queue
   follows order events live.

   Handling team (owner decision U113, 19-Sep): each row names the team that
   clears it (Inventory or Admin), never a person; there is no per-person
   assignment, column or filter.
   ─────────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import {
    AppButton, AppDataTable, AppDropdown, AppFilterBar, PageContainer, SectionCard,
} from '../../components/shared/index.js';
import { IconDownload, IconInfo, IconRefresh } from '../../components/ui/Icons.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { orgApi } from '../../api/org.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { readBlobError } from '../../utils/workbookDownload.js';
import { fullN } from '../../utils/numberFormat.js';
import { canApproveVendorOrders, isShowroomOrderRole } from '../../utils/permissions.js';

/* ─── Copy ──────────────────────────────────────────────────────────── */

/* Why each type sits in the queue and what takes it out again. The selected
   tab's note is the notes of the types it holds, in the approved design's
   words (a merged tab reads both). */
const TYPE_NOTES = {
    completed_unreceived: 'These orders were marked completed, but no verified receipt has reached stock. Their pieces stay incoming and keep using norm capacity until a receipt is verified or the unreceived remainder is cancelled.',
    receipt_exception: 'A recorded receipt could not be reconciled against stock. Review it on the order, then verify, reject or resolve it.',
    receipt_awaiting_verification: 'Pieces were recorded as received and are waiting for physical verification. Owner deadline: verify within 2 days of arrival. Until they are verified they are not in stock.',
    receipt_awaiting_stock_proof: 'These receipts are verified but their pieces are not yet reflected in a certified stock snapshot.',
    legacy_commitment_missing: 'Order lines hold no commitment, so their pieces are unknown incoming stock and ordering for the matching norm scope stays blocked until they are reconciled.',
    commitment_scope_drift: 'Outstanding commitments sit on a norm scope whose slab or state changed. Remap them in Capacity Review.',
    cap_rejection: 'Capacity refused these order requests. Each row shows the reason and how many times it was refused.',
    advance_direct_done: 'Advance orders marked delivered directly by an admin, with no recorded receipt.',
    /* W9-06 / OQ-11: the disposition rule starts at vendor dispatch. */
    advance_cancelled_after_ho: 'Advance orders cancelled after vendor dispatch. Their disposition (returned to vendor, kept at HO or moved to showroom stock) needs confirming.',
    vendor_confirmation_overdue: 'Orders sent to the vendor and not confirmed within 2 days of sending (owner deadline). Chase the vendor to confirm, or head office cancels the order.',
    vendor_dispatch_overdue: 'Orders the vendor confirmed but did not dispatch within 15 days of confirmation (owner deadline). Chase the dispatch, or head office completes the order.',
    cancellation_requested: 'A cancellation was requested after the vendor confirmed the order. An approver finalises or declines it on the order.',
};

/* The owner's names (owner answer D-Order-exceptions-VendorO-7, 19-Sep),
   mirroring the server's EXCEPTION_TYPE_META: a type's label is its tab's
   name. The summary supplies every tab (label, types and count, summed on the
   server); these fixed lists are the tabs the strip falls back to while the
   summary loads or after it fails, so every tab can always be chosen. A tab
   the server adds later arrives in the summary. */
const TYPE_LABELS = {
    completed_unreceived: 'No verified receipt',
    receipt_exception: 'Receipt issues',
    receipt_awaiting_verification: 'Receipt issues',
    receipt_awaiting_stock_proof: 'Waiting for stock fetch',
    legacy_commitment_missing: 'Old orders to review',
    commitment_scope_drift: 'Mapping issues',
    cap_rejection: 'Cap rejections',
    advance_direct_done: 'Advance orders',
    advance_cancelled_after_ho: 'Advance orders',
    vendor_confirmation_overdue: 'Not confirmed within 2 days of sending',
    vendor_dispatch_overdue: 'Not dispatched within 15 days of confirmation',
    cancellation_requested: 'Cancellation requests',
};
const tabDef = (key, types) => ({ key, label: TYPE_LABELS[types[0]], types });
/* The default queue's tabs, in the server's order (EXCEPTION_TYPES folded by tab). */
const DEFAULT_TABS = [
    tabDef('no_verified_receipt', ['completed_unreceived']),
    tabDef('receipt_issues', ['receipt_exception', 'receipt_awaiting_verification']),
    tabDef('waiting_for_stock_fetch', ['receipt_awaiting_stock_proof']),
    tabDef('old_orders_to_review', ['legacy_commitment_missing']),
    tabDef('mapping_issues', ['commitment_scope_drift']),
    tabDef('cap_rejections', ['cap_rejection']),
    tabDef('advance_orders', ['advance_direct_done', 'advance_cancelled_after_ho']),
    tabDef('cancellation_requests', ['cancellation_requested']),
];
/* The overdue view's tabs: every type with an owner deadline (EXCEPTION_SLA_TYPES). */
const OVERDUE_TABS = [
    tabDef('receipt_issues', ['receipt_awaiting_verification']),
    tabDef('vendor_confirmation_overdue', ['vendor_confirmation_overdue']),
    tabDef('vendor_dispatch_overdue', ['vendor_dispatch_overdue']),
];
/* Rows about order lines carry row.line (owner answer D-Order-exceptions-VendorO-8). */
const LINE_TYPES = ['legacy_commitment_missing', 'commitment_scope_drift', 'cap_rejection'];
/* The step each owner deadline times, for the age chip's full reading. */
const SLA_STEP = {
    receipt_awaiting_verification: 'verification',
    vendor_confirmation_overdue: 'confirmation',
    vendor_dispatch_overdue: 'dispatch',
};

/* The queue view: every open exception, or only rows past their owner
   deadline (overdue=true). */
const VIEW_OPTIONS = [
    { value: '', label: 'All open exceptions' },
    { value: 'overdue', label: 'Overdue (owner deadline)' },
];

/* Order events that can add or clear a queue row (vendorOrder.service.js,
   including the post-confirmation cancellation request and its decline). */
const LIVE_EVENTS = [
    'order.sent_to_vendor',
    'order.confirmed_by_vendor',
    'order.rejected_by_vendor',
    'order.dispatched',
    'order.completed',
    'order.approved',
    'order.pending_approval',
    'order.rejected_by_approver',
    'order.cancelled_by_manager',
    'order.lines_cancelled',
    'order.cancellation_requested',
    'order.cancellation_declined',
    'fulfilment.dispatched',
    'fulfilment.cancelled',
];

/* Old rows first, so the queue opens on what has waited longest. */
const AGE_OPTIONS = [
    { value: '', label: 'Any age' },
    { value: '3', label: '3 days and older' },
    { value: '7', label: '7 days and older' },
    { value: '15', label: '15 days and older' },
    { value: '30', label: '30 days and older' },
    { value: '60', label: '60 days and older' },
];

/* The handling team (U113): a team, never a named person. */
const TEAM_LABELS = {
    inventory: 'Inventory',
    admin: 'Admin',
};
const teamText = (role) => TEAM_LABELS[role] || 'Head office';

const ENTITY_LABELS = {
    order: 'Order',
    receipt: 'Receipt',
    advance_order: 'Advance order',
    order_request: 'Order request',
};

/* Open pieces by vendor and age: the server's buckets (vendorOrder.service.js
   OPEN_PIECES_BUCKETS), aged by days since the order was sent. */
const OPEN_BUCKETS = [
    { key: '0-7', label: '0–7 days' },
    { key: '8-15', label: '8–15 days' },
    { key: '16-30', label: '16–30 days' },
    { key: '31+', label: 'Over 30 days' },
];

/* ─── Formatting ────────────────────────────────────────────────────── */

const daysText = (days) => `${fullN(days)} day${Number(days) === 1 ? '' : 's'}`;
const ageText = (days) => (days == null ? 'Not known' : daysText(days));
/* A row's owner deadline in words; a type without one says so. */
const slaText = (sla) => {
    if (!sla) return 'No owner deadline';
    return sla.overdue ? `Past the ${fullN(sla.days)}-day owner deadline` : `Within the ${fullN(sla.days)}-day owner deadline`;
};
const istDateTime = (value) => {
    if (!value) return 'Not recorded';
    const date = new Date(value);
    return Number.isFinite(date.getTime())
        ? `${date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} IST`
        : 'Not recorded';
};
const istDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const branchText = (branch) => {
    if (!branch) return 'No showroom recorded';
    return branch.name ? `${branch.code || branch.id} · ${branch.name}` : String(branch.code || branch.id);
};
const loadFailure = (fallback) => (error) => { throw new Error(getApiErrorMessage(error, fallback)); };
/* ?type= is a csv of type keys: a merged tab writes all of its types. */
const typeList = (value) => [...new Set(String(value || '').split(',').map((item) => item.trim()).filter(Boolean))];
const typesText = (types) => types.join(',');
const tabDomId = (key) => String(key).replace(/[^a-z0-9_-]/gi, '-');
/* The tab that holds every named type, or null. */
const tabHolding = (tabs, types) => (types.length
    ? tabs.find((tab) => types.every((type) => tab.types.includes(type))) || null
    : null);

/* Order-line facts (row.line): 'Not recorded' wherever the server has none. */
const NOT_RECORDED = 'Not recorded';
const pcsText = (value) => `${fullN(value)} pcs`;
const recordRef = (row) => {
    const ref = row.entity.ref || (row.order ? row.order.ref || `Order ${row.order.id}` : `${ENTITY_LABELS[row.entity.kind] || 'Record'} ${row.entity.id ?? ''}`.trim());
    return row.line?.line_no != null ? `${ref} · L${row.line.line_no}` : ref;
};
const linesNote = (line) => (line?.line_count > 1 ? `First of ${fullN(line.line_count)} lines` : null);
/* What the exception does to the showroom's norm arithmetic, in the canvas's
   words ('6 pcs still in SC incoming · norm 24'). A cap rejection states what
   was asked and allowed; a line without a commitment is not counted as
   incoming at all. */
const effectText = (row) => {
    const line = row.line || {};
    const code = row.branch?.code || (row.branch ? String(row.branch.id) : null);
    const parts = [];
    if (row.type === 'cap_rejection') {
        parts.push(line.requested_pcs != null ? `${pcsText(line.requested_pcs)} asked` : `Asked: ${NOT_RECORDED}`);
        parts.push(line.allowance_pcs != null ? `${fullN(line.allowance_pcs)} allowed` : `Allowed: ${NOT_RECORDED}`);
    }
    if (row.type === 'legacy_commitment_missing') {
        parts.push(row.impact_pcs != null ? `${pcsText(row.impact_pcs)} not counted as incoming` : `Incoming: ${NOT_RECORDED}`);
    } else {
        parts.push(line.incoming_pcs != null && code ? `${pcsText(line.incoming_pcs)} still in ${code} incoming` : `Incoming: ${NOT_RECORDED}`);
    }
    parts.push(line.norm_pcs != null ? `norm ${fullN(line.norm_pcs)}` : `Norm: ${NOT_RECORDED}`);
    return parts.join(' · ');
};

/* ─── Layout (tokens only; no page stylesheet) ──────────────────────── */

const stack = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 };
const pageStack = { display: 'flex', flexDirection: 'column', gap: 'var(--space-4)', minWidth: 0 };
const note = { margin: 0, color: 'var(--color-text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 'var(--line-height-body)' };
const strongNote = { ...note, color: 'var(--color-text)' };
const cellStack = { display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 };
/* The reason wraps to about two lines inside a bounded measure (canvas wrapcell). */
const reasonCell = { ...cellStack, whiteSpace: 'normal', overflowWrap: 'anywhere', inlineSize: 'calc(var(--space-12) * 4.5)', maxInlineSize: '100%' };
/* Order-line tabs add Product · slab and Effect (VO-8), so the reason and the
   effect share the width the reason alone had. */
const lineReasonCell = { ...reasonCell, inlineSize: 'calc(var(--space-12) * 2.75)' };
const caption = { color: 'var(--color-text-muted)', fontSize: 'var(--fs-caption)', lineHeight: 'var(--line-height-body)' };
const effectCell = { ...caption, display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere', inlineSize: 'calc(var(--space-12) * 2.25)', maxInlineSize: '100%' };
/* A missing showroom wraps under the SHOWROOM heading rather than widening the column. */
const missingShowroom = { display: 'inline-block', whiteSpace: 'normal', maxInlineSize: 'calc(var(--space-12) * 1.75)' };
/* The product at the 13px table size, the slab as a muted caption under it. */
const productName = { color: 'var(--color-text)', fontSize: 'var(--fs-table-cell-compact)', whiteSpace: 'nowrap' };
const slabCaption = { ...caption, whiteSpace: 'nowrap' };
/* A long slab ('16.000 to under 24.000 g') may wrap once rather than widen the table. */
const slabWrap = { ...caption, display: 'block', whiteSpace: 'normal', maxInlineSize: 'calc(var(--space-12) * 2.5)' };
const oneLine = { display: 'inline-block', whiteSpace: 'nowrap' };
const strong = { color: 'var(--color-text)', fontWeight: 'var(--font-weight-label)' };
const overdue = { color: 'var(--color-danger)', fontWeight: 'var(--font-weight-label)' };
const actionRow = { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' };
const codeChip = {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '0 var(--space-2)',
    background: 'var(--color-surface-inset)',
    border: 'var(--app-border-width) solid var(--color-border)',
    borderRadius: 'var(--r-control)',
    fontSize: 'var(--fs-caption)',
    fontWeight: 'var(--font-weight-label)',
    lineHeight: 'var(--line-height-body)',
    whiteSpace: 'nowrap',
};
const AGE_TONES = {
    danger: { color: 'var(--color-danger)', background: 'var(--color-danger-soft)' },
    warning: { color: 'var(--color-warning)', background: 'var(--color-warning-soft)' },
    neutral: { color: 'var(--color-text-muted)', background: 'var(--color-surface-inset)' },
};
const ageChip = {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '0 var(--space-2)',
    borderRadius: 'var(--r-pill)',
    fontSize: 'var(--fs-caption)',
    fontWeight: 'var(--font-weight-label)',
    lineHeight: 'var(--line-height-body)',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
};
/* Tab strip (the Capacity Review pattern): wraps on phones, 44px targets. A
   long type name may wrap inside its tab rather than widen a 360px page. The
   active underline uses --color-text-strong, which the dark theme redefines
   (--ink stays near-black there and would vanish on the dark surface). */
const tabStrip = { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)', minWidth: 0 };
const tabButton = { minHeight: 'var(--touch-target)', maxWidth: '100%', whiteSpace: 'normal', textAlign: 'start', lineHeight: 'var(--line-height-body)' };
const tabActive = { ...tabButton, boxShadow: 'inset 0 -2px 0 var(--color-text-strong)' };
const tabCount = {
    marginInlineStart: 'var(--space-1)',
    padding: '0 var(--space-2)',
    borderRadius: 'var(--r-pill)',
    background: 'var(--color-surface-inset)',
    color: 'var(--color-text-muted)',
    fontSize: 'var(--fs-caption)',
    fontStyle: 'normal',
    fontVariantNumeric: 'tabular-nums',
};
const tabCountSkeleton = { ...tabCount, display: 'inline-block', inlineSize: 'var(--space-6)', blockSize: '1em', verticalAlign: 'middle' };
/* The selected type's note and the as-of line use the ice provenance trio
   (.dbx-scope-note, .topbar-page-label). */
const typeNote = {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 'var(--space-2)',
    margin: 0,
    padding: 'var(--space-2) var(--space-3)',
    background: 'var(--color-provenance-soft)',
    border: 'var(--app-border-width) solid var(--color-provenance-border)',
    borderRadius: 'var(--r-control)',
    color: 'var(--color-text)',
    fontSize: 'var(--fs-sm)',
    lineHeight: 'var(--line-height-body)',
};
const typeNoteIcon = { flex: '0 0 auto', marginBlockStart: 'var(--space-1)', color: 'var(--color-provenance)' };
const provenanceLine = { margin: 0, color: 'var(--color-provenance)', fontSize: 'var(--fs-sm)', overflowWrap: 'anywhere' };
const heatCell = {
    display: 'block',
    padding: 'var(--space-1) var(--space-2)',
    borderRadius: 'var(--r-control)',
    textAlign: 'right',
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
};

/* ─── Small parts ───────────────────────────────────────────────────── */

/* Age tone: overdue by the server's row.sla first, else by age bucket. */
const ageTone = (row) => {
    if (row.sla?.overdue) return 'danger';
    const days = Number(row.age_days);
    if (days > 30) return 'danger';
    if (days > 15) return 'warning';
    return 'neutral';
};
const ageReading = (row) => {
    const step = SLA_STEP[row.type] ? `${SLA_STEP[row.type]} ` : '';
    const sla = row.sla
        ? (row.sla.overdue
            ? `overdue past the ${fullN(row.sla.days)}-day ${step}deadline`
            : `within the ${fullN(row.sla.days)}-day ${step}deadline`)
        : 'no owner deadline';
    return `${daysText(row.age_days)} · ${sla}`;
};

/** Compact age chip ("32 d"); the full reading is its title and its
 *  screen-reader text. An unknown age stays the words "Not known". */
const AgeChip = ({ row }) => {
    const slaState = row.sla ? (row.sla.overdue ? 'overdue' : 'within') : 'none';
    if (row.age_days == null) {
        return <span style={oneLine} data-sla={slaState} data-age-tone="unknown" title={`Age not known · ${slaText(row.sla).toLowerCase()}`}>Not known</span>;
    }
    const tone = ageTone(row);
    const reading = ageReading(row);
    return (
        <span style={{ ...ageChip, ...AGE_TONES[tone] }} title={reading} data-sla={slaState} data-age-tone={tone}>
            <span aria-hidden="true">{`${fullN(row.age_days)} d`}</span>
            <span className="sr-only">{reading}</span>
        </span>
    );
};

/** Showroom code chip; the full name is its title and its screen-reader text. */
const ShowroomChip = ({ branch }) => {
    if (!branch) return <span style={missingShowroom}>No showroom recorded</span>;
    const full = branchText(branch);
    return (
        <span style={codeChip} title={full} data-branch-chip={branch.code || branch.id}>
            <span aria-hidden="true">{branch.code || branch.id}</span>
            <span className="sr-only">{full}</span>
        </span>
    );
};

/** A tab's count pill: the count, "Not configured", "Unavailable" or a
 *  skeleton while the summary loads — never an invented 0. */
const tabPill = (tab, { loading, failed }) => {
    if (tab.count != null && tab.available !== false) return { text: fullN(tab.count), state: 'count' };
    if (tab.available === false) return { text: 'Not configured', state: 'not-configured' };
    if (loading) return { text: null, state: 'loading' };
    if (failed || tab.fromSummary) return { text: 'Unavailable', state: 'unavailable' };
    return { text: null, state: 'none' };
};

/* ─── Open pieces by vendor and age ─────────────────────────────────── */

/* Warning-token shading in four steps. The top step stops at 34%: the cell
   text (--color-text) keeps at least 4.5:1 on every step in both themes
   (dark: about 4.7:1 on the raised surface at 34%; light: about 9:1). */
const HEAT_MIX = [0, 8, 16, 25, 34];
const heatStyle = (pcs, max) => {
    if (!(Number(pcs) > 0) || !(max > 0)) return { level: 0, style: heatCell };
    const level = Math.min(4, Math.max(1, Math.ceil((Number(pcs) / max) * 4)));
    const mix = HEAT_MIX[level];
    return { level, style: { ...heatCell, background: `color-mix(in srgb, var(--color-warning) ${mix}%, var(--color-warning-soft))` } };
};
const pcsCell = (cell) => (cell?.pcs == null ? 'Not recorded' : fullN(cell.pcs));

/* The card's read. The page owns the query, so its Refresh button and the
   live order events refetch this card together with the queue. */
const loadOpenPieces = (filters) => vendorOrderApi.ageing({ group_by: 'vendor', view: 'open_pieces', ...filters })
    .catch(loadFailure('Open pieces by vendor and age could not be loaded.'))
    .then((data) => {
        /* An older server ignores view=open_pieces and answers the
           per-stage grid; that is not this card's figure. */
        if (data?.view !== 'open_pieces') throw new Error('This server does not report open pieces by vendor and age yet.');
        return data;
    });

const OpenPiecesByVendorAge = ({ query: ageingQ, filters, enabled }) => {
    const [page, setPage] = useState(1);
    const data = ageingQ.data;
    const groups = useMemo(() => data?.groups || [], [data]);
    const pages = Math.max(1, Math.ceil(groups.length / PAGINATION_PAGE_SIZE));
    useEffect(() => { setPage(1); }, [filters]);
    useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);
    const pageRows = groups.slice((page - 1) * PAGINATION_PAGE_SIZE, page * PAGINATION_PAGE_SIZE);
    /* One shading scale for every vendor, from the largest day-bucket cell. */
    const max = useMemo(() => groups.reduce((top, group) => OPEN_BUCKETS.reduce(
        (inner, bucket) => Math.max(inner, Number(group.buckets?.[bucket.key]?.pcs) || 0), top), 0), [groups]);

    const heat = (cell, key) => {
        const { level, style } = heatStyle(cell?.pcs, max);
        return <span style={style} data-heat={level} data-bucket={key}>{pcsCell(cell)}</span>;
    };
    const columns = [
        { key: 'vendor', header: 'Vendor', render: (row) => <span style={oneLine}>{row.name || 'Vendor not recorded'}</span> },
        ...OPEN_BUCKETS.map((bucket) => ({
            key: bucket.key,
            header: bucket.label,
            align: 'right',
            render: (row) => heat(row.buckets?.[bucket.key], bucket.key),
        })),
        {
            key: 'undated',
            header: 'No date recorded',
            align: 'right',
            render: (row) => <span style={heatCell} data-bucket="undated">{pcsCell(row.buckets?.undated)}</span>,
        },
        { key: 'total', header: 'Total pcs', align: 'right', render: (row) => <strong style={strong}>{pcsCell(row.total)}</strong> },
        { key: 'lines', header: 'Lines', align: 'right', render: (row) => (row.total?.lines == null ? 'Not recorded' : fullN(row.total.lines)) },
    ];
    const totals = data?.totals;
    const summaryRow = totals ? {
        label: 'All vendors',
        title: 'Every vendor in these filters, not only this page',
        cells: {
            vendor: 'All vendors',
            ...Object.fromEntries(OPEN_BUCKETS.map((bucket) => [bucket.key, <span style={heatCell} key={bucket.key}>{pcsCell(totals.buckets?.[bucket.key])}</span>])),
            undated: <span style={heatCell}>{pcsCell(totals.buckets?.undated)}</span>,
            total: <strong style={strong}>{pcsCell(totals.total)}</strong>,
            lines: totals.total?.lines == null ? 'Not recorded' : fullN(totals.total.lines),
        },
        mobileCard: {
            title: 'All vendors',
            meta: `${pcsCell(totals.total)} pcs · ${totals.total?.lines == null ? 'Not recorded' : fullN(totals.total.lines)} lines`,
            fields: [
                ...OPEN_BUCKETS.map((bucket) => ({ key: bucket.key, label: bucket.label, value: pcsCell(totals.buckets?.[bucket.key]) })),
                { key: 'undated', label: 'No date recorded', value: pcsCell(totals.buckets?.undated) },
            ],
        },
    } : undefined;

    return (
        <SectionCard
            id="order-exceptions-open-pieces"
            title="Open pieces by vendor and age"
            sub={`Not yet verified into stock · every order state · ${data?.scope || 'all authorized showrooms'}`}
            loading={ageingQ.loading && enabled}
            error={ageingQ.error}
            errorTitle="Could not load open pieces by vendor and age"
            onRetry={() => ageingQ.refetch()}
            retrying={ageingQ.isFetching}
            backgroundError={ageingQ.backgroundError}
            updatedAt={ageingQ.updatedAt}
            empty={Boolean(data) && groups.length === 0}
            emptyTitle="No open pieces"
            emptyMessage="Every committed piece in these filters has been verified into stock."
        >
            <div style={stack}>
                <AppDataTable
                    caption="Open pieces by vendor and age"
                    columns={columns}
                    rows={pageRows}
                    getRowId={(row, index) => `vendor:${row.id ?? `none-${index}`}`}
                    refreshing={ageingQ.isFetching && Boolean(data)}
                    minRows={3}
                    summaryRow={summaryRow}
                    mobileCard={(row) => ({
                        title: row.name || 'Vendor not recorded',
                        meta: `${pcsCell(row.total)} pcs · ${row.total?.lines == null ? 'Not recorded' : fullN(row.total.lines)} lines`,
                        fields: [
                            ...OPEN_BUCKETS.map((bucket) => ({ key: bucket.key, label: bucket.label, value: pcsCell(row.buckets?.[bucket.key]) })),
                            { key: 'undated', label: 'No date recorded', value: pcsCell(row.buckets?.undated) },
                        ],
                    })}
                    pagination={data ? {
                        page,
                        pageCount: pages,
                        totalRecords: groups.length,
                        onChange: setPage,
                        ariaLabel: 'Open pieces by vendor pagination',
                    } : undefined}
                />
                <p style={note}>
                    Darker cells hold more pieces. Age is counted in days since the order was sent to the vendor
                    {data?.as_of ? `, as of ${istDateTime(data.as_of)}` : ''}; pieces with no sent date, including orders
                    still awaiting approval, are under No date recorded.
                    Committed order lines only: a line without a commitment has no known open pieces and is listed under
                    Old orders to review.
                </p>
            </div>
        </SectionCard>
    );
};

/* ─── Page ──────────────────────────────────────────────────────────── */

export const VendorOrderExceptions = () => {
    const { user } = useAuth();
    const approver = canApproveVendorOrders(user);
    const allowed = approver || isShowroomOrderRole(user);

    usePageHeaderSet({
        label: 'Vendors',
        title: 'Order Exceptions',
        tag: 'Everything stuck between an order and stock, oldest first, with the one action that clears it.',
    });

    const [params, setParams] = useSearchParams();
    /* The URL's ?type= types (a csv: a merged tab names each of its types). */
    const [types, setTypes] = useState(() => typeList(params.get('type')));
    const [branchIds, setBranchIds] = useState(() => (params.get('branch_id') || '').split(',').map((value) => value.trim()).filter((value) => /^\d+$/.test(value)));
    const [vendorId, setVendorId] = useState(() => (/^\d+$/.test(params.get('vendor_id') || '') ? params.get('vendor_id') : ''));
    const [ageMin, setAgeMin] = useState(() => (AGE_OPTIONS.some((option) => option.value && option.value === params.get('age_min_days')) ? params.get('age_min_days') : ''));
    const [overdueOnly, setOverdueOnly] = useState(() => params.get('overdue') === 'true');
    const [page, setPage] = useState(1);
    const [exporting, setExporting] = useState(false);
    const exportingRef = useRef(false);
    /* CLEANUP-R4-G1-FU2: the receipt register is a SECOND, separate export with
       its own busy state, so one download never blocks or mislabels the other. */
    const [exportingReceipts, setExportingReceipts] = useState(false);
    const exportingReceiptsRef = useRef(false);
    const tabRefs = useRef(new Map());

    /* The summary deliberately drops the type filter. The server maps its
       response over exactly the types it was asked for, so sending the chosen
       type would return that one type alone and every other tab would lose
       its count. Read without it, every tab keeps its own count under the
       showroom, vendor and age filters on screen. */
    const summaryFilters = useMemo(() => ({
        branch_id: branchIds.length ? branchIds.join(',') : undefined,
        vendor_id: vendorId || undefined,
        age_min_days: ageMin || undefined,
        overdue: overdueOnly ? 'true' : undefined,
    }), [branchIds, vendorId, ageMin, overdueOnly]);

    const summaryQ = useApiQuery(
        ['vendors', 'order-exceptions', 'summary', summaryFilters],
        () => vendorOrderApi.exceptionsSummary(summaryFilters).catch(loadFailure('The exception counts could not be loaded.')),
        { enabled: allowed, retry: false },
    );
    const summary = summaryQ.data;

    /* Tabs: the summary's tabs (label, types, counts and availability, all
       from the server) once it has loaded, else the fixed list for this view.
       An older summary without tabs keeps one tab per fixed definition and
       takes a count only from a single-type tab: the screen never adds
       counts. Types named in the URL that no tab of this view holds (a
       shared link) still get their own tab. */
    const tabs = useMemo(() => {
        const fixed = overdueOnly ? OVERDUE_TABS : DEFAULT_TABS;
        let base;
        if (summary?.tabs?.length) {
            base = summary.tabs.map((item) => ({ ...item, label: item.label || TYPE_LABELS[item.types?.[0]] || item.key, fromSummary: true }));
        } else if (summary?.types?.length) {
            const byType = new Map(summary.types.map((item) => [item.type, item]));
            base = fixed.filter((tab) => tab.types.some((key) => byType.has(key))).map((tab) => {
                const members = tab.types.filter((key) => byType.has(key)).map((key) => byType.get(key));
                const single = members.length === 1 ? members[0] : null;
                return {
                    ...tab,
                    types: members.map((item) => item.type),
                    available: members.some((item) => item.available !== false),
                    count: single && single.available !== false ? single.count : null,
                    overdue: single ? single.overdue : null,
                    sla_days: single ? single.sla_days : null,
                    window_days: members.find((item) => item.window_days)?.window_days ?? null,
                    fromSummary: true,
                };
            });
        } else {
            base = fixed;
        }
        if (types.length && !tabHolding(base, types) && types.every((key) => TYPE_LABELS[key])) {
            return [...base, { key: `extra:${typesText(types)}`, label: [...new Set(types.map((key) => TYPE_LABELS[key]))].join(', '), types, extra: true }];
        }
        return base;
    }, [summary, overdueOnly, types]);
    const selectableTabs = tabs.filter((item) => item.available !== false);
    /* With no ?type= (or types no selectable tab holds), the first tab is selected. */
    const urlTab = tabHolding(selectableTabs, types);
    const selectedTab = urlTab || selectableTabs[0] || tabs[0] || null;
    const selectedKey = selectedTab?.key || '';
    const selectedTypes = selectedTab ? typesText(selectedTab.types) : '';
    /* The order-line columns (VO-8) show on a tab whose every type is about order lines. */
    const lineTab = Boolean(selectedTab?.types?.length) && selectedTab.types.every((key) => LINE_TYPES.includes(key));

    /* The queue and its export share every filter, so the table total and the
       exported rows always describe the same records. */
    const filters = useMemo(() => ({
        type: selectedTypes || undefined,
        branch_id: branchIds.length ? branchIds.join(',') : undefined,
        vendor_id: vendorId || undefined,
        age_min_days: ageMin || undefined,
        overdue: overdueOnly ? 'true' : undefined,
    }), [selectedTypes, branchIds, vendorId, ageMin, overdueOnly]);
    const openPiecesFilters = useMemo(() => ({
        branch_id: branchIds.length ? branchIds.join(',') : undefined,
        vendor_id: vendorId || undefined,
    }), [branchIds, vendorId]);
    /* The receipt register takes only the filters the server accepts
       (stockReceipt.service.js normalizeReceiptRegisterFilters): state,
       branch_id, vendor_id, date_from, date_to and q — and branch_id is ONE
       showroom, not a list. The queue's `type` and `age_min_days` are exception
       filters the register does not know, so they are never sent: a filter the
       server would ignore would make the button lie about its scope. With more
       than one showroom picked the register covers every showroom in reach, and
       the button's title says so. */
    const oneBranchId = branchIds.length === 1 ? branchIds[0] : null;
    const receiptFilters = useMemo(() => ({
        branch_id: oneBranchId ?? undefined,
        vendor_id: vendorId || undefined,
    }), [oneBranchId, vendorId]);
    const openPiecesQ = useApiQuery(
        ['vendors', 'order-exceptions', 'open-pieces', openPiecesFilters],
        () => loadOpenPieces(openPiecesFilters),
        { enabled: allowed, retry: false },
    );

    /* The URL carries the filters so a drill-through link, a refresh and the
       browser Back button all land on the same queue. Written from the change
       handlers, never from an effect: setSearchParams changes identity on every
       navigation, so an effect that writes it would re-run itself. */
    const update = (patch) => {
        const next = { types, branchIds, vendorId, ageMin, overdueOnly, ...patch };
        /* Switching the view keeps the tab only when the new view lists it. */
        if (patch.overdueOnly !== undefined && patch.overdueOnly !== overdueOnly && patch.types === undefined) {
            const kept = tabHolding(next.overdueOnly ? OVERDUE_TABS : DEFAULT_TABS, next.types);
            next.types = kept ? kept.types.filter((key) => next.types.includes(key)) : [];
        }
        setTypes(next.types);
        setBranchIds(next.branchIds);
        setVendorId(next.vendorId);
        setAgeMin(next.ageMin);
        setOverdueOnly(next.overdueOnly);
        setPage(1);
        const search = new URLSearchParams();
        if (next.types.length) search.set('type', typesText(next.types));
        if (next.branchIds.length) search.set('branch_id', next.branchIds.join(','));
        if (next.vendorId) search.set('vendor_id', next.vendorId);
        if (next.ageMin) search.set('age_min_days', next.ageMin);
        if (next.overdueOnly) search.set('overdue', 'true');
        setParams(search, { replace: true });
    };

    const listQ = useApiQuery(
        ['vendors', 'order-exceptions', 'list', { ...filters, page }],
        () => vendorOrderApi.exceptions({ ...filters, page }).catch(loadFailure('The exception queue could not be loaded.')),
        { enabled: allowed && Boolean(selectedTypes), retry: false, placeholderData: (previous) => previous },
    );
    const vendorsQ = useApiQuery(['vendors', 'lookup'], () => vendorApi.lookup(), { enabled: allowed });
    const branchesQ = useApiQuery(['org', 'branches', 'lookup'], () => orgApi.branchesLookup(), { enabled: allowed });

    const queue = listQ.data;
    const rows = queue?.data || [];
    const scope = queue?.scope || summary?.scope || null;
    const readOnly = (queue ?? summary)?.read_only === true;
    const generatedAt = queue?.generated_at || summary?.generated_at || null;
    /* From the summary, which covers every type of this view. */
    const unavailable = summary?.unavailable_types || queue?.unavailable_types || [];

    /* The server clamps the page; follow it rather than keeping a page that
       no longer exists after a filter change. */
    useEffect(() => {
        if (!queue || listQ.isFetching) return;
        const served = Number(queue.pagination?.page) || 1;
        if (served !== page) setPage(served);
    }, [queue, listQ.isFetching, page]);

    const typeLabels = useMemo(
        () => new Map([...Object.entries(TYPE_LABELS), ...tabs.flatMap((item) => (item.types || []).map((key) => [key, item.label]))]),
        [tabs],
    );
    const branchOptions = useMemo(() => (branchesQ.data || []).map((branch) => ({
        value: String(branch.id),
        label: branch.name ? `${branch.code} · ${branch.name}` : branch.code,
    })), [branchesQ.data]);
    const vendorOptions = useMemo(() => [
        { value: '', label: 'All vendors' },
        ...(vendorsQ.data?.data || []).map((vendor) => ({ value: String(vendor.id), label: vendor.vendor_name })),
    ], [vendorsQ.data]);

    const selectTab = (tab, { focus = false } = {}) => {
        if (tab.key !== selectedKey || typesText(types) !== typesText(tab.types)) update({ types: tab.types });
        if (focus) requestAnimationFrame(() => tabRefs.current.get(tab.key)?.focus());
    };
    /* Arrow keys move between the tabs that can be chosen (roving tabindex). */
    const onTabKeyDown = (event) => {
        const index = selectableTabs.findIndex((item) => item.key === selectedKey);
        let nextIndex = null;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % selectableTabs.length;
        if (event.key === 'ArrowLeft') nextIndex = (index - 1 + selectableTabs.length) % selectableTabs.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = selectableTabs.length - 1;
        if (nextIndex == null || !selectableTabs[nextIndex]) return;
        event.preventDefault();
        selectTab(selectableTabs[nextIndex], { focus: true });
    };
    const setBranchFilter = (value) => update({ branchIds: value });
    const setVendorFilter = (value) => update({ vendorId: value });
    const setAgeFilter = (value) => update({ ageMin: value });
    const setViewFilter = (value) => update({ overdueOnly: value === 'overdue' });

    /* The type is a tab, not a filter chip; the chips are the filters (U071). */
    const activeFilters = [
        ...branchIds.map((id) => ({
            key: `branch-${id}`,
            label: branchOptions.find((option) => option.value === id)?.label || `Showroom ${id}`,
            onRemove: () => setBranchFilter(branchIds.filter((value) => value !== id)),
        })),
        vendorId ? {
            key: 'vendor',
            label: vendorOptions.find((option) => option.value === vendorId)?.label || `Vendor ${vendorId}`,
            onRemove: () => setVendorFilter(''),
        } : null,
        ageMin ? {
            key: 'age',
            label: AGE_OPTIONS.find((option) => option.value === ageMin)?.label || `${ageMin} days and older`,
            onRemove: () => setAgeFilter(''),
        } : null,
        overdueOnly ? {
            key: 'overdue',
            label: 'Overdue (owner deadline)',
            onRemove: () => setViewFilter(''),
        } : null,
    ].filter(Boolean);

    const resetFilters = () => update({ branchIds: [], vendorId: '', ageMin: '', overdueOnly: false });

    const refresh = useCallback(
        () => Promise.allSettled([summaryQ.refetch(), listQ.refetch(), openPiecesQ.refetch()]),
        [summaryQ.refetch, listQ.refetch, openPiecesQ.refetch],
    );
    /* A vendor confirming, dispatching or a cancellation request changes the
       queue and the open pieces: refresh the counts, the rows and the ageing
       card together when one happens, so the two cards never drift apart. */
    useRealTimeEvents(allowed ? LIVE_EVENTS : [], refresh);

    /* The receipt register XLSX (approvers only; the server refuses anyone
       else with RECEIPT_REGISTER_PERMISSION_REQUIRED). It writes the register,
       not the queue on screen, so it is a separate action with its own label. */
    const exportReceiptRegister = async () => {
        if (exportingReceiptsRef.current) return;
        exportingReceiptsRef.current = true;
        setExportingReceipts(true);
        const toastId = toast.loading('Preparing the receipt register…');
        try {
            const blob = await vendorOrderApi.exportReceipts(receiptFilters);
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `receipt-register-${istDay.format(new Date())}.xlsx`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
            toast.success('Receipt register downloaded.', { id: toastId });
        } catch (error) {
            /* GAP-11: the refusal arrives as a Blob body; decode it so the server's own reason shows. */
            toast.error(getApiErrorMessage(await readBlobError(error), 'Could not export the receipt register. Try again.'), { id: toastId });
        } finally {
            exportingReceiptsRef.current = false;
            setExportingReceipts(false);
        }
    };

    /* One export sequence at a time: the ref refuses a second click that
       lands before React re-renders the button as busy. */
    const exportQueue = async () => {
        if (exportingRef.current) return;
        exportingRef.current = true;
        setExporting(true);
        const toastId = toast.loading('Preparing the exception export…');
        try {
            const blob = await vendorOrderApi.exportExceptions(filters);
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `order-exceptions-${istDay.format(new Date())}.xlsx`;
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
            toast.success('Exception export downloaded.', { id: toastId });
        } catch (error) {
            /* GAP-11: the refusal arrives as a Blob body; decode it so the server's own reason shows. */
            toast.error(getApiErrorMessage(await readBlobError(error), 'Could not export the exception queue. Try again.'), { id: toastId });
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    };

    const total = queue?.pagination?.total;
    /* The export states the size of the queue it writes (canvas 'Export all
       5'), only while that size is the settled total of these filters: a
       loading, refetching or failed queue reads plain 'Export'. */
    const exportTotal = total != null && !listQ.error && !listQ.isFetching ? total : null;
    const windowDays = selectedTab?.window_days ?? null;
    const notes = (selectedTab?.types || []).map((key) => TYPE_NOTES[key]).filter(Boolean);
    const selectedNote = notes.length
        ? `${notes.join(' ')}${windowDays ? ` Covers the last ${fullN(windowDays)} days.` : ''}`
        : null;
    const scopeText = scope ? `${scope}${readOnly && !/read[- ]only/i.test(scope) ? ' · read only' : ''}` : null;

    /* Order-line tabs (owner answer D-Order-exceptions-VendorO-8) add Product ·
       slab and Effect, and the record names the first affected line
       ('VO-26-00733 · L1'). Rows keep their grouping (an order, or one refusal
       reason), so the Record and Pieces headings stay: 'Order · line' and
       'Open pcs' would not be true of every row. */
    const recordCell = (row) => {
        const ref = recordRef(row);
        const link = row.order?.id
            ? <Link to={`/vendors/orders/${row.order.id}`} style={oneLine}>{ref}</Link>
            : <strong style={{ ...strong, ...oneLine }}>{ref}</strong>;
        const lines = linesNote(row.line);
        return lines ? <span style={cellStack}>{link}<span style={slabCaption}>{lines}</span></span> : link;
    };
    const productCell = (row) => (
        <span style={cellStack} data-line-product>
            <span style={productName}>{row.line?.product_name || NOT_RECORDED}</span>
            <span style={slabWrap}>{row.line?.slab_label || `Slab: ${NOT_RECORDED}`}</span>
        </span>
    );
    const columns = [
        { key: 'record', header: 'Record', render: recordCell },
        { key: 'branch', header: 'Showroom', render: (row) => <ShowroomChip branch={row.branch} /> },
        { key: 'vendor', header: 'Vendor', render: (row) => <span style={oneLine}>{row.vendor?.name || 'Not recorded'}</span> },
        ...(lineTab ? [{ key: 'product', header: 'Product · slab', render: productCell }] : []),
        {
            key: 'impact',
            header: 'Pieces',
            align: 'right',
            render: (row) => <span style={oneLine}>{row.impact_pcs == null ? 'Not recorded' : `${fullN(row.impact_pcs)} pcs`}</span>,
        },
        {
            key: 'reason',
            header: 'Why it is here',
            render: (row) => (
                <span style={lineTab ? lineReasonCell : reasonCell}>
                    <span>{row.reason_label || row.reason_code}</span>
                    <span style={note}>
                        {row.attempts > 1 ? `${fullN(row.attempts)} attempts · ` : ''}
                        {istDateTime(row.occurred_at)}
                    </span>
                </span>
            ),
        },
        ...(lineTab ? [{ key: 'effect', header: 'Effect', render: (row) => <span style={effectCell} data-line-effect>{effectText(row)}</span> }] : []),
        { key: 'age', header: 'Age', align: 'right', render: (row) => <AgeChip row={row} /> },
        { key: 'team', header: 'Handling team', render: (row) => <span style={oneLine}>{teamText(row.owner_role)}</span> },
    ];

    /* The corrective action is a navigation, so it is a link: it can be opened
       in a new tab and read as a link by assistive technology. A row whose
       action belongs to head office says so instead of offering a dead
       control. */
    const rowActions = (row) => {
        if (!row.action?.path || row.action.allowed === false) {
            return <span style={note}>{teamText(row.owner_role)} acts on this</span>;
        }
        return (
            <Link
                className="app-button app-button--secondary app-button--sm"
                to={row.action.path}
                aria-label={`${row.action.label}: ${row.entity.ref || row.type_label}`}
            >
                <span className="app-button__label">{row.action.label}</span>
            </Link>
        );
    };

    if (!allowed) return <Navigate to="/unauthorized" replace />;

    const summaryFailed = Boolean(summaryQ.error) && !summary;
    /* The server's overdue_total (U246), across every type of this view. It
       adds each deadline type's overdue count, so it is shown only when every
       type with an owner deadline was counted: an unconfigured one would make
       the total silently low. The overdue view's rows already are that total. */
    const deadlineTypes = (summary?.types || []).filter((item) => item.sla_days != null);
    const overdueTotal = !overdueOnly && summary?.overdue_total != null && deadlineTypes.length > 0
        && deadlineTypes.every((item) => item.available !== false && item.overdue != null)
        ? summary.overdue_total
        : null;
    const queueSub = [
        total != null ? `${fullN(total)} row${total === 1 ? '' : 's'}${overdueOnly ? ' past the owner deadline' : ''} · oldest first` : null,
        overdueTotal != null ? `${fullN(overdueTotal)} past the owner deadline across all types` : null,
    ].filter(Boolean).join(' · ') || undefined;
    const pillFor = (tab) => {
        /* The extra tab of a shared link has no summary entry: its count is
           the queue's own total once that has loaded. */
        if (tab.extra) {
            return tab.key === selectedKey && total != null
                ? { text: fullN(total), state: 'count' }
                : { text: null, state: listQ.loading ? 'loading' : 'none' };
        }
        return tabPill(tab, { loading: summaryQ.loading, failed: summaryFailed });
    };

    return (
        <PageContainer className="vendor-order-exceptions">
            <div style={pageStack}>
                <SectionCard
                    id="order-exceptions-queue"
                    title="Exception queue"
                    sub={queueSub}
                >
                    <div style={stack}>
                        <div role="tablist" aria-label="Exception types" style={tabStrip}>
                            {tabs.map((tab) => {
                                const active = tab.key === selectedKey;
                                const disabled = tab.available === false;
                                const pill = pillFor(tab);
                                const overdueNote = tab.overdue > 0
                                    ? `${fullN(tab.overdue)} overdue${tab.sla_days != null ? ` past the ${fullN(tab.sla_days)}-day owner deadline` : ''}`
                                    : null;
                                const title = disabled
                                    ? 'Not configured on this database, so it cannot filter the queue.'
                                    : [pill.state === 'count' ? `${pill.text} open` : null, overdueNote,
                                        tab.window_days ? `last ${fullN(tab.window_days)} days` : null].filter(Boolean).join(' · ') || undefined;
                                return (
                                    <AppButton
                                        key={tab.key}
                                        ref={(node) => { if (node) tabRefs.current.set(tab.key, node); else tabRefs.current.delete(tab.key); }}
                                        id={`order-exceptions-tab-${tabDomId(tab.key)}`}
                                        role="tab"
                                        aria-selected={active}
                                        aria-controls="order-exceptions-panel"
                                        tabIndex={active ? 0 : -1}
                                        variant={active ? 'secondary' : 'ghost'}
                                        size="sm"
                                        className={active ? 'is-active' : ''}
                                        style={active ? tabActive : tabButton}
                                        disabled={disabled}
                                        title={title}
                                        data-tab={tab.key}
                                        data-types={typesText(tab.types || [])}
                                        data-count-state={pill.state}
                                        onKeyDown={onTabKeyDown}
                                        onClick={() => selectTab(tab)}
                                    >
                                        {tab.label}
                                        {pill.state === 'loading' && (
                                            <>{' '}<em className="sk-cell" style={tabCountSkeleton} aria-hidden="true" /><span className="sr-only">count loading</span></>
                                        )}
                                        {pill.text != null && <>{' '}<em style={tabCount}>{pill.text}</em></>}
                                        {overdueNote && <span className="sr-only">{`, ${overdueNote}`}</span>}
                                    </AppButton>
                                );
                            })}
                        </div>
                        {summaryFailed && (
                            <p role="status" style={strongNote}>
                                {summaryQ.error} The tab counts are unavailable; the queue below still loads.{' '}
                                <AppButton variant="ghost" size="sm" loading={summaryQ.isFetching} onClick={() => summaryQ.refetch()}>Try again</AppButton>
                            </p>
                        )}

                        <div id="order-exceptions-panel" role="tabpanel" aria-labelledby={selectedKey ? `order-exceptions-tab-${tabDomId(selectedKey)}` : undefined} style={stack}>
                            <AppFilterBar
                                activeFilters={activeFilters}
                                onReset={resetFilters}
                                onApply={() => setPage(1)}
                                mobileTitle="Exception filters"
                                actions={(
                                    <div style={actionRow}>
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            icon={<IconDownload size={13} />}
                                            loading={exporting}
                                            onClick={exportQueue}
                                            data-export-total={exportTotal ?? undefined}
                                        >
                                            {exportTotal != null ? `Export all ${fullN(exportTotal)}` : 'Export'}
                                        </AppButton>
                                        {approver && (
                                            <AppButton
                                                variant="secondary"
                                                size="sm"
                                                icon={<IconDownload size={13} />}
                                                loading={exportingReceipts}
                                                onClick={exportReceiptRegister}
                                                title={`Receipts recorded against orders${oneBranchId ? ' for the selected showroom' : ' for every showroom in your reach'}${vendorId ? ' and the selected vendor' : ''}. Not the exception queue on screen.`}
                                            >
                                                Export receipt register
                                            </AppButton>
                                        )}
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            icon={<IconRefresh size={13} />}
                                            loading={listQ.isFetching || summaryQ.isFetching || openPiecesQ.isFetching}
                                            onClick={refresh}
                                        >
                                            Refresh
                                        </AppButton>
                                    </div>
                                )}
                            >
                                <AppDropdown
                                    label="View"
                                    searchable={false}
                                    value={overdueOnly ? 'overdue' : ''}
                                    onChange={(value) => setViewFilter(value == null ? '' : String(value))}
                                    options={VIEW_OPTIONS}
                                    allowClear={false}
                                    placeholder="All open exceptions"
                                />
                                <AppDropdown
                                    label="Showrooms"
                                    multiple
                                    value={branchIds}
                                    onChange={(value) => setBranchFilter(Array.isArray(value) ? value.map(String) : [])}
                                    options={branchOptions}
                                    loading={branchesQ.loading}
                                    placeholder={branchesQ.error ? 'Showroom list unavailable' : 'All authorized showrooms'}
                                />
                                <AppDropdown
                                    label="Vendor"
                                    value={vendorId}
                                    onChange={(value) => setVendorFilter(value == null ? '' : String(value))}
                                    options={vendorOptions}
                                    allowClear={false}
                                    loading={vendorsQ.loading}
                                    placeholder="All vendors"
                                />
                                <AppDropdown
                                    label="Age"
                                    searchable={false}
                                    value={ageMin}
                                    onChange={(value) => setAgeFilter(value == null ? '' : String(value))}
                                    options={AGE_OPTIONS}
                                    allowClear={false}
                                    placeholder="Any age"
                                />
                            </AppFilterBar>

                            {(generatedAt || scopeText) && (
                                <p style={provenanceLine} data-provenance="order-exceptions">
                                    {[generatedAt ? `As of ${istDateTime(generatedAt)}` : null, scopeText].filter(Boolean).join(' · ')}
                                </p>
                            )}
                            {selectedNote && (
                                <div role="note" style={typeNote}>
                                    <IconInfo size={14} style={typeNoteIcon} aria-hidden="true" />
                                    <span>{selectedNote}</span>
                                </div>
                            )}
                            {unavailable.length > 0 && (
                                <p role="status" style={strongNote}>
                                    Not configured on this database, so not counted here:{' '}
                                    {[...new Set(unavailable.map((item) => typeLabels.get(item) || item))].join(', ')}.
                                </p>
                            )}
                            {listQ.backgroundError && (
                                <p role="status" style={strongNote}>Refresh failed. The rows below are the last ones loaded.</p>
                            )}

                            <AppDataTable
                                caption={selectedTab ? `${selectedTab.label} exceptions` : 'Order and receipt exceptions'}
                                columns={columns}
                                rows={rows}
                                getRowId={(row, index) => `${row.type}:${row.entity.id ?? index}:${row.reason_code ?? ''}`}
                                loading={(listQ.loading || !selectedTypes) && !listQ.error}
                                refreshing={listQ.isFetching && Boolean(queue)}
                                error={listQ.error}
                                onRetry={() => listQ.refetch()}
                                emptyTitle={overdueOnly ? 'Nothing past its owner deadline' : 'No exceptions in this view'}
                                emptyMessage={overdueOnly
                                    ? 'No order or receipt in these filters has passed its confirm, dispatch or verify deadline.'
                                    : 'Nothing of this type is waiting between an order and stock for these filters.'}
                                actions={rowActions}
                                stickyActions
                                mobileCard={(row) => ({
                                    title: recordRef(row),
                                    meta: <AgeChip row={row} />,
                                    fields: [
                                        { key: 'branch', label: 'Showroom', value: branchText(row.branch) },
                                        { key: 'vendor', label: 'Vendor', value: row.vendor?.name || 'Not recorded' },
                                        ...(lineTab && row.line ? [{
                                            key: 'product',
                                            label: 'Product · slab',
                                            value: [row.line.product_name || NOT_RECORDED, row.line.slab_label || `Slab: ${NOT_RECORDED}`, linesNote(row.line)].filter(Boolean).join(' · '),
                                        }] : []),
                                        { key: 'impact', label: 'Pieces', value: row.impact_pcs == null ? 'Not recorded' : `${fullN(row.impact_pcs)} pcs` },
                                        { key: 'reason', label: 'Why it is here', value: row.reason_label || row.reason_code },
                                        ...(lineTab && row.line ? [{ key: 'effect', label: 'Effect', value: effectText(row) }] : []),
                                        { key: 'deadline', label: 'Deadline', value: <span style={row.sla?.overdue ? overdue : undefined}>{slaText(row.sla)}</span> },
                                        { key: 'team', label: 'Handling team', value: teamText(row.owner_role) },
                                    ],
                                })}
                                /* No pager until the queue has loaded: an unknown count
                                   never reads "Records: 0". */
                                pagination={queue && !listQ.error ? {
                                    page: queue.pagination?.page ?? page,
                                    pageCount: queue.pagination?.pages ?? 0,
                                    totalRecords: queue.pagination?.total ?? 0,
                                    onChange: setPage,
                                    ariaLabel: 'Exception queue pagination',
                                } : undefined}
                            />
                        </div>
                    </div>
                </SectionCard>

                <OpenPiecesByVendorAge query={openPiecesQ} filters={openPiecesFilters} enabled={allowed} />
            </div>
        </PageContainer>
    );
};

export default VendorOrderExceptions;
