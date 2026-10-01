import { SelectField, DateField, TextField } from "../../../anvatrix/Fields.jsx";import { useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { ConfirmDialog } from '../../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../../components/ui/ConfirmWithReasonDialog.jsx';
import { useClientPager } from '../../../components/shared/useClientPager.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { vendorOrderApi } from '../../../api/vendorOrder.api.js';
import { queryClient, invalidateOrderCapacityViews } from '../../../api/queryClient.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import { branchNotTradingHelp, isBranchNotTrading, loadFailureNotice } from '../../../utils/branchTrading.js';
import { prettyDate } from '../../../utils/numberFormat.js';

import { Drawer, Section } from '../../../anvatrix/Chrome.jsx';
import { Button } from '../../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../../anvatrix/Data.jsx';

/* Mirrors RECEIVABLE_ORDER_STATUSES in backend/src/services/vendorOrder.rules.js:
   pieces can arrive only once the vendor has the order (dispatched pieces are in transit). */
const RECEIVABLE_ORDER_STATUSES = ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed'];
const REUSE_CODE = 'RECEIPT_TAG_PREVIOUSLY_REVERSED';
/* A delivered item outside every reviewed scope is still recorded, with a description; it never fulfils the order. */
const UNSCOPED = '__not_in_reviewed_scopes__';
/* Optional receipt-time line totals; blank stays blank (never sent as zero). */
const MEASUREMENTS = [{ field: 'net_weight', key: 'received_net_weight_g', label: 'Received net weight · g', unit: 'g' }, { field: 'gross_weight', key: 'received_gross_weight_g', label: 'Received gross weight · g', unit: 'g gross' }, { field: 'diamond_carat', key: 'received_diamond_carat', label: 'Received diamond · ct', unit: 'ct' }];
const MEASUREMENT_PATTERN = /^\d+(\.\d{1,3})?$/;
const MEASUREMENT_ERROR = 'Use a non-negative number with at most 3 decimals, or leave blank.';
const measureId = (lineKey, field) => `${lineKey}:${field}`;
/* Screen copy of RECEIPT_STATE_LABELS on the server. represented_in_stock (U200 d, OWNER_DECISIONS batch 8) is the
   separate state for pieces a reviewer recorded as already in stock; it is never 'Reflected in stock'. */
const labels = { recorded: 'Awaiting verification', exception: 'Needs review', verified: 'Awaiting stock proof', reconciled: 'Reflected in stock', rejected: 'Receipt rejected', reversed: 'Receipt reversed', resolved: 'Exception resolved', represented_in_stock: 'Represented in stock' };
/* Semantic tones for the receipt states (ax-list-meta color when danger/success/warning/info). */
const STATE_TONE = { reconciled: 'success', represented_in_stock: 'success', exception: 'danger' };
const STATE_LABEL_COLOR = {
  success: 'var(--success)',
  danger: 'var(--danger)',
  warning: 'var(--warning)',
  info: 'var(--info)'
};
const stateLabelStyle = (tone) => {
  const color = STATE_LABEL_COLOR[tone];
  return color ? { color } : undefined;
};
/* Screen copy of RECEIPT_REASON_LABELS in backend/src/services/stockReceipt.service.js; keep the wording identical. */
const reasons = { RECEIPT_ITEM_UNMAPPED: 'An item outside the reviewed scopes was received; it cannot fulfil the order obligation.', RECEIPT_WRONG_SCOPE: 'The receiving branch or product does not match the order.', RECEIPT_CONDITION_EXCEPTION: 'Damaged or quarantined pieces need physical resolution.', RECEIPT_EXCESS: 'Received pieces exceed the remaining order quantity.', RECEIPT_TAG_ALREADY_CLAIMED: 'A stock tag already belongs to another verified or reflected receipt.',
  [REUSE_CODE]: 'These tags were reflected by a receipt that was later reversed. An approver must confirm reusing them.', RECEIPT_TAG_PREEXISTING: 'This tag moved in from another showroom, or was already in stock (a warehouse included) before the order was sent, so it is not a new vendor delivery.', RECEIPT_TAG_CUSTOMER_ORDER: 'This tag belongs to an active customer advance order.', RECEIPT_TRANSFER_EVIDENCE_UNAVAILABLE: 'Stock transfer history is unavailable, so this tag cannot yet be confirmed as a new delivery.',
  RECEIPT_STOCK_PROOF_PENDING: 'Waiting for fresh stock recorded after this receipt.', RECEIPT_TAG_NOT_IN_STOCK: 'The received tag has not appeared in stock.', RECEIPT_TAG_AMBIGUOUS: 'The stock tag appears more than once.', RECEIPT_STOCK_SCOPE_MISMATCH: 'The stock tag belongs to a different branch, product or slab.', RECEIPT_BASELINE_UNAVAILABLE: 'This older order needs independent receipt evidence; its starting stock identities are unknown.',
  RECEIPT_ARRIVAL_EVIDENCE_PENDING: 'Starting stock for this order was lost in a reviewed scope change, so the tag needs a recorded new arrival after the order date: at this showroom, or its first arrival at a warehouse after the order was sent.', RECEIPT_TAG_ALREADY_IN_BASELINE: 'This tag was already in stock when the order was placed.',
  RECEIPT_TAG_NOT_ELIGIBLE: 'The received tag is in stock but outside the scope’s reviewed norm-eligible stock basis, so it does not count as delivered yet.', STOCK_SOURCE_MAPPING_INVALID: 'The stock source mapping needs review.', STOCK_BASIS_INVALID: 'The scope’s reviewed stock basis needs review.' };
/* Receipt dispositions (W10-01, owner decision OQ-10): returns expect a replacement unless staff say otherwise, and only admin writes off.
   The three owner-confirmed rules (OWNER_DECISIONS batch 8, U200) mirror RECEIPT_DEFAULT_RULES on the server and are shown wherever they apply. */
const DISPOSITIONS = { accepted_against_order: 'Accept against the order', returned_to_vendor: 'Return to vendor', retained_unassigned: 'Keep as unassigned stock (not against the order)', written_off: 'Write off (admin only)' };
const WRITE_OFF_ROLES = ['admin', 'super_admin'];
const RULES = { excess: 'Extra pieces beyond the order are recorded as a discrepancy, kept unassigned and flagged; they are never accepted into the order obligation automatically.',
  untagged: 'A delivery without stock tags cannot be posted to stock until every piece has its own stock tag.',
  tolerance: 'Weights are not checked (no weight or carat tolerance); received totals are recorded for review.' };
/* U200 (e): a commitment without its own starting-stock baseline (never recorded, or lost in a reviewed scope change). */
const LEGACY_HINT = 'Starting stock for this order line is unknown, so its receipts need independent evidence.';
const LegacyChip = () => <span className="ax-list-meta" style={{ color: 'var(--warning)' }} title={LEGACY_HINT}>Legacy</span>;
const REFERENCE_LABELS = { returned_to_vendor: 'Return challan or vendor reference', retained_unassigned: 'Stock entry reference', written_off: 'Write-off reference' };
const blankResolutionLine = () => ({ disposition: '', tags: [], replacement: 'expected', reference: '' });
const validReference = (value) => {const text = String(value || '').trim();return text.length >= 3 && text.length <= 200;};
const quantity = (value) => value == null ? 'Not known' : Number(value).toLocaleString('en-IN');
/* '1 order line was …' / '3 order lines were …'. */
const orderLines = (count, one, many) => `${quantity(count)} ${Number(count) === 1 ? `order line ${one}` : `order lines ${many}`}`;
const date = (value) => new Date(value).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/* The first-arrival day is a calendar day (YYYY-MM-DD), not an instant, so it
   reads through the shared prettyDate (11-Sep-2026) with no clock and no
   timezone shift. */
const calendarDate = (value) => typeof value === 'string' ? prettyDate(value) : String(value);
const stamp = () => ({ date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()), time: new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date()) });
const blankLine = () => ({ key: crypto.randomUUID(), order_line_id: '', actual_scope_id: '', description: '', condition: 'accepted', tags: '', net_weight: '', gross_weight: '', diamond_carat: '' });
const lineDirty = (line) => Boolean(line.tags || line.order_line_id || line.description || MEASUREMENTS.some((measure) => line[measure.field]));
/* One line of the receipt detail naming what happened to it after resolution. */
const dispositionText = (line) => {
  const reference = line.disposition_reference ? ` · Ref ${line.disposition_reference}` : '';
  if (line.disposition === 'accepted_against_order') {
    const accepted = Number(line.disposition_quantity),excess = Number(line.quantity) - accepted;
    return `Accepted against the order: ${quantity(accepted)} pcs (${(line.accepted_stock_tag_ids || []).join(', ')})${excess > 0 ? ` · ${quantity(excess)} pcs excess kept unassigned, recorded as a discrepancy` : ''}${reference}`;
  }
  const cancelled = line.obligation_cancelled_pcs == null ? '' : ` · ${quantity(line.obligation_cancelled_pcs)} pcs cancelled from the order`;
  if (line.disposition === 'returned_to_vendor') return `Returned to vendor · ${line.replacement_expected ? 'replacement expected, obligation kept' : 'no replacement'}${cancelled}${reference}`;
  if (line.disposition === 'written_off') return `Written off · ${line.replacement_expected ? 'replacement expected, obligation kept' : 'no replacement'}${cancelled}${reference}`;
  if (line.disposition === 'retained_unassigned') return `Kept as unassigned stock, not against the order${reference}`;
  return '';
};
/* What a reversal did to the order obligation, from the count the server stores (reversal_cancelled_pcs). */
const reversalOutcome = (row) => {
  const cancelled = row.reversal_cancelled_pcs == null ? null : Number(row.reversal_cancelled_pcs);
  if (row.reversal_obligation === 'cancel') {
    if (cancelled == null) return 'the order obligation for these pieces was cancelled';
    return cancelled ? `${quantity(cancelled)} pcs cancelled from the order` : 'nothing was still owed on the order, so nothing was cancelled';
  }
  return cancelled ? `${quantity(cancelled)} pcs cancelled because the order is closed` : 'the pieces are owed again';
};

export const VendorOrderReceipts = ({ order, user, onChanged }) => {
  /* BRANCH_NOT_TRADING (the order's showroom has no opening date, or one still
     ahead) is not a fault a retry can clear. useApiQuery keeps only the
     sentence, so the refusal is thrown AS its explanation and recognised by it:
     it reads as information with the way forward, and offers no Try again. */
  const notTradingText = branchNotTradingHelp('Receipts for this order');
  const q = useApiQuery(['vendors', 'order-receipts', { id: order.id, actor: user?.id || user?.sub, type: user?.account_type }], () => vendorOrderApi.receipts(order.id).catch((error) => {throw new Error(isBranchNotTrading(error) ? notTradingText : getApiErrorMessage(error, 'Receipt status could not be loaded.'));}), { retry: false });
  const loadFailure = q.error ? loadFailureNotice({ notTrading: String(q.error) === notTradingText, message: String(q.error), title: 'Could not load receipts', what: 'Receipts for this order' }) : null;
  const [open, setOpen] = useState(false),[discard, setDiscard] = useState(false),[busy, setBusy] = useState(false),[error, setError] = useState(''),[review, setReview] = useState(null),[reuse, setReuse] = useState({});
  const [form, setForm] = useState(null),[measureErrors, setMeasureErrors] = useState({});const saving = useRef(false),firstField = useRef(null),measureRefs = useRef({});
  /* Resolve (W10-01) and reverse drawers: one open at a time, each with its own field errors and message. */
  const [resolution, setResolution] = useState(null),[reversal, setReversal] = useState(null),[fieldErrors, setFieldErrors] = useState({}),[panelError, setPanelError] = useState('');
  const resolveReason = useRef(null),reverseReason = useRef(null);
  const pager = useClientPager(q.data?.data || []);
  const legacyLineIds = new Set((q.data?.receipt_marks?.legacy?.order_line_ids || []).map(Number));
  const mayVerify = ['super_admin', 'admin', 'inventory'].includes(user?.role);
  const mayWriteOff = WRITE_OFF_ROLES.includes(user?.role);
  const commitments = q.data?.commitments || [],branches = q.data?.receiving_branches || [],scopes = q.data?.scope_options || [];
  const canRecord = commitments.length > 0 && RECEIVABLE_ORDER_STATUSES.includes(order.status);
  const expected = (lineId) => commitments.find((row) => Number(row.order_line_id) === Number(lineId));
  const scopeLabel = (scope) => `${scope.product_label} · ${scope.min_weight}–${scope.max_weight} ${scope.measurement_basis === 'diamond_carat' ? 'ct' : 'g'}`;
  const openForm = () => {setForm({ branch_id: String(order.branch_id), reference: '', ...stamp(), reason: '', lines: [blankLine()] });setError('');setMeasureErrors({});setOpen(true);};
  const clearMeasureError = (id) => {if (measureErrors[id]) setMeasureErrors((current) => {const next = { ...current };delete next[id];return next;});};
  const change = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const lineChange = (key, field, value) => setForm((current) => ({ ...current, lines: current.lines.map((line) => {
      if (line.key !== key) return line;
      const next = { ...line, [field]: value };
      if (field === 'order_line_id') {const commitment = expected(value);next.actual_scope_id = commitment && Number(commitment.branch_id) === Number(current.branch_id) ? String(commitment.scope_id) : '';}
      return next;
    }) }));
  /* Receipts move committed and reflected pieces, so the norm allowance and
     stock norm views are refreshed along with the order lists. */
  const refresh = () => {q.refetch();onChanged?.();queryClient.invalidateQueries({ queryKey: ['vendors', 'orders'] });queryClient.invalidateQueries({ queryKey: ['vendors', 'order-stats'] });invalidateOrderCapacityViews();};
  const close = () => {if (busy) return;if (form && (form.reference || form.reason || form.lines.some(lineDirty))) setDiscard(true);else setOpen(false);};
  const save = async () => {
    if (saving.current || !form) return;
    const invalidMeasures = form.lines.flatMap((line) => MEASUREMENTS.filter((measure) => {const value = String(line[measure.field]).trim();return Boolean(value) && !MEASUREMENT_PATTERN.test(value);}).map((measure) => measureId(line.key, measure.field)));
    const lines = form.lines.map((line) => {
      const unscoped = line.actual_scope_id === UNSCOPED;
      const payload = { order_line_id: Number(line.order_line_id), actual_scope_id: unscoped ? null : Number(line.actual_scope_id), condition: line.condition, stock_tag_ids: line.tags.split(/\r?\n/).map((tag) => tag.trim()).filter(Boolean) };
      if (unscoped) payload.actual_item_description = line.description.trim();
      for (const measure of MEASUREMENTS) {const value = String(line[measure.field]).trim();if (value) payload[measure.key] = value;}
      return { ...payload, quantity: payload.stock_tag_ids.length };
    });
    const allTags = lines.flatMap((line) => line.stock_tag_ids.map((tag) => tag.toUpperCase()));
    const receivedAt = new Date(`${form.date}T${form.time}+05:30`);
    if (form.reference.trim().length < 3 || form.reason.trim().length < 3 || !form.branch_id || lines.some((line) => !line.order_line_id || (line.actual_scope_id == null ? (line.actual_item_description || '').length < 3 : !line.actual_scope_id) || !line.quantity) || !Number.isFinite(receivedAt.getTime()) || receivedAt > new Date() || new Set(allTags).size !== allTags.length) {setError('Complete the receipt reference, date, reason and each received item. Describe any item outside the reviewed scopes. Enter each exact stock tag once.');firstField.current?.focus();return;}
    /* Each invalid weight or carat input gets its own error (aria-invalid), and focus moves to the first one. */
    if (invalidMeasures.length) {setMeasureErrors(Object.fromEntries(invalidMeasures.map((id) => [id, MEASUREMENT_ERROR])));setError('Enter received weights and carats as non-negative numbers with at most 3 decimals, or leave them blank.');measureRefs.current[invalidMeasures[0]]?.focus();return;}
    setMeasureErrors({});
    saving.current = true;setBusy(true);setError('');
    try {await vendorOrderApi.recordReceipt(order.id, { branch_id: Number(form.branch_id), source_reference: form.reference.trim(), received_at: receivedAt.toISOString(), reason: form.reason.trim(), lines });toast.success('Receipt recorded; order obligation retained.');setOpen(false);setForm(null);refresh();}
    catch (e) {setError(getApiErrorMessage(e, 'Receipt was not confirmed. Keep this reference and retry.'));} finally
    {saving.current = false;setBusy(false);}
  };
  /* Reusing tags from a reversed receipt is an explicit approver decision,
     sent with the verification itself so the server audits who approved it. */
  const reusing = (receipt) => receipt.exception_code === REUSE_CODE && reuse[receipt.id] === true;
  const act = async (receipt, action, reason) => {
    if (saving.current) return;saving.current = true;setBusy(true);setError('');
    try {const result = await vendorOrderApi.receiptAction(order.id, receipt.id, action, reason, action === 'verify' && reusing(receipt) ? { acknowledge_reused_tags: true } : {});
      const row = result.data;
      if (row.exception_code) toast(row.exception_details?.message || reasons[row.exception_code] || 'Receipt retained for stock review.');else
      toast.success(action === 'reconcile' ? `${quantity(row.newly_reflected_pcs || 0)} pieces reconciled with stock.` : labels[row.state] || 'Receipt updated.');
      setReuse((current) => ({ ...current, [receipt.id]: false }));setReview(null);refresh();
    } catch (e) {const message = getApiErrorMessage(e, 'Receipt action was not confirmed. Retry after checking its current state.');setError(message);toast.error(message);} finally
    {saving.current = false;setBusy(false);}
  };
  const reviewMessage = () => {
    if (!review) return '';
    const { row, action } = review;
    if (action === 'verify') return `${row.source_reference}: Confirm the actual branch, product, quantity and physical tag identities. The order obligation remains until stock inclusion is proven.${reusing(row) ? ` You are approving reuse of tags from a reversed receipt: ${(row.exception_details?.tags || []).join(', ')}.` : ''}`;
    return `${row.source_reference}: Keep the original order obligation. Record the correction or physical disposition of these pieces.`;
  };

  /* ─── Resolve an exception receipt: one disposition per received line ─── */
  const owedOn = (lineId) => {const row = expected(lineId);return row ? Math.max(0, Number(row.committed_pcs) - Number(row.cancelled_pcs) - Number(row.reflected_pcs)) : null;};
  /* The server repeats this: only saleable pieces of the ordered scope, received at the order's showroom, can count toward the order. */
  const acceptable = (receipt, line) => Number(receipt.branch_id) === Number(order.branch_id) && line.actual_scope_id != null && Number(line.actual_scope_id) === Number(line.expected_scope_id) && line.condition === 'accepted';
  const itemName = (line) => order.items?.find((item) => Number(item.id) === Number(line.order_line_id))?.snapshot_name || 'Order item';
  const openResolve = (row) => {setReview(null);setResolution({ row, reason: '', reuse: false, lines: Object.fromEntries(row.lines.map((line) => [line.id, blankResolutionLine()])) });setFieldErrors({});setPanelError('');};
  /* A corrected field drops its own error at once; the summary message goes with the last one. */
  const clearFieldErrors = (...keys) => {if (!keys.some((key) => fieldErrors[key])) return;const next = { ...fieldErrors };keys.forEach((key) => delete next[key]);setFieldErrors(next);if (!Object.keys(next).length) setPanelError('');};
  const resolutionLine = (lineId, patch) => {setResolution((current) => ({ ...current, lines: { ...current.lines, [lineId]: { ...current.lines[lineId], ...patch } } }));clearFieldErrors(...Object.keys(patch).map((key) => `${lineId}:${key}`));};
  const toggleTag = (lineId, tag, checked) => {setResolution((current) => {const entry = current.lines[lineId];
      return { ...current, lines: { ...current.lines, [lineId]: { ...entry, tags: checked ? [...new Set([...entry.tags, tag])] : entry.tags.filter((value) => value !== tag) } } };});clearFieldErrors(`${lineId}:tags`);};
  const resolutionDirty = Boolean(resolution && (resolution.reason.trim() || Object.values(resolution.lines).some((entry) => entry.disposition || entry.tags.length || entry.reference.trim())));
  const submitResolution = async () => {
    if (saving.current || !resolution) return;
    const { row } = resolution,errors = {};
    for (const line of row.lines) {
      const entry = resolution.lines[line.id];
      if (!entry.disposition) errors[`${line.id}:disposition`] = 'Choose what happened to these pieces.';else
      if (entry.disposition === 'accepted_against_order' && !entry.tags.length) errors[`${line.id}:tags`] = 'Tick each tag accepted against the order.';else
      if (entry.disposition !== 'accepted_against_order' && !validReference(entry.reference)) errors[`${line.id}:reference`] = 'Enter the reference in 3 to 200 characters.';
    }
    const reason = resolution.reason.trim();
    if (reason.length < 3 || reason.length > 1000) errors.reason = 'Enter a resolution reason of 3 to 1000 characters.';
    if (Object.keys(errors).length) {setFieldErrors(errors);setPanelError('Complete the highlighted fields before resolving the receipt.');if (errors.reason) resolveReason.current?.focus();return;}
    const lines = row.lines.map((line) => {
      const entry = resolution.lines[line.id],payload = { line_id: Number(line.id), disposition: entry.disposition };
      if (entry.disposition === 'accepted_against_order') payload.accepted_stock_tag_ids = entry.tags;else
      payload.reference = entry.reference.trim();
      /* Owner decision OQ-10: a return expects a replacement. Only an explicit "No replacement" cancels pieces; anything else keeps the obligation. */
      if (['returned_to_vendor', 'written_off'].includes(entry.disposition)) payload.replacement_expected = entry.replacement !== 'none';
      return payload;
    });
    setFieldErrors({});saving.current = true;setBusy(true);setPanelError('');
    try {
      const result = await vendorOrderApi.resolveReceipt(order.id, row.id, { reason, lines, ...(resolution.reuse ? { acknowledge_reused_tags: true } : {}) });
      const data = result.data || {};
      if (data.replayed) toast.success('This resolution was already recorded.');else
      {
        const cancelled = Number(data.obligation_cancelled_pcs) || 0,requested = Number(data.obligation_cancel_requested_pcs) || 0;
        /* Pieces beyond what the order still owes (other receipts already cover it) are recorded as returned, not cancelled. */
        const obligationText = requested > cancelled ? `${quantity(cancelled)} of ${quantity(requested)} returned pcs cancelled from the order; the rest were beyond what the order still owes.` :
        cancelled ? `${quantity(cancelled)} pcs cancelled from the order.` : null;
        toast.success([data.state === 'verified' ? 'Receipt resolved. Check stock proof for the accepted pieces.' : 'Receipt exception resolved.', obligationText].filter(Boolean).join(' '));
      }
      setResolution(null);refresh();
    } catch (e) {setPanelError(getApiErrorMessage(e, 'The resolution was not confirmed. Check the receipt and retry.'));} finally
    {saving.current = false;setBusy(false);}
  };

  /* ─── Reverse a verified or reflected receipt: restore or cancel the obligation ─── */
  const closedOrder = ['cancelled_by_manager', 'rejected_by_approver', 'rejected_by_vendor'].includes(order.status);
  const openReverse = (row) => {setReview(null);setReversal({ row, obligation: 'restore', reference: '', reason: '' });setFieldErrors({});setPanelError('');};
  const reversalDirty = Boolean(reversal && (reversal.obligation !== 'restore' || reversal.reference.trim() || reversal.reason.trim()));
  const submitReversal = async () => {
    if (saving.current || !reversal) return;
    const errors = {},reason = reversal.reason.trim(),cancel = reversal.obligation === 'cancel';
    if (cancel && !validReference(reversal.reference)) errors.reference = 'Enter the vendor reference in 3 to 200 characters.';
    if (reason.length < 3 || reason.length > 1000) errors.reason = 'Enter a reversal reason of 3 to 1000 characters.';
    if (Object.keys(errors).length) {setFieldErrors(errors);setPanelError('Complete the highlighted fields before reversing the receipt.');if (errors.reason) reverseReason.current?.focus();return;}
    setFieldErrors({});saving.current = true;setBusy(true);setPanelError('');
    try {
      const result = await vendorOrderApi.receiptAction(order.id, reversal.row.id, 'reverse', reason, { obligation: reversal.obligation, ...(cancel ? { reference: reversal.reference.trim() } : {}) });
      toast.success(`Receipt reversed; ${reversalOutcome(result?.data || {})}.`);
      setReversal(null);refresh();
    } catch (e) {setPanelError(getApiErrorMessage(e, 'The reversal was not confirmed. Check the receipt and retry.'));} finally
    {saving.current = false;setBusy(false);}
  };
  /* The expanded receipt's evidence: which tags need review and why, each line's legacy mark, disposition,
     received totals and stock proof (with the KHO first-arrival route when the server recorded one), and the
     approver's explicit reuse checkbox. Null when there is nothing beyond the facts. */
  const receiptDetail = (row) => {
    const reviewTags = row.exception_details?.tags || [],items = row.exception_details?.items || [];
    const reuseBox = mayVerify && ['recorded', 'exception'].includes(row.state) && row.exception_code === REUSE_CODE;
    const lineBlocks = row.lines.filter((line) => legacyLineIds.has(Number(line.order_line_id)) || (line.actual_scope_id == null && line.actual_item_description) || (line.disposition && line.disposition !== 'pending') || MEASUREMENTS.some((measure) => line[measure.key] != null) || (line.reconciliations || []).length);
    if (!reviewTags.length && !items.length && !lineBlocks.length && !reuseBox && row.state !== 'verified') return null;
    return <div className="order-receipts__detail">
        {reviewTags.length > 0 && <p>Tags needing review: {reviewTags.join(', ')}</p>}
        {items.map((item, index) => <p key={`${item.tag || item.line_id}:${index}`}>{item.tag ? `${item.tag}: ` : ''}{reasons[item.code] || 'Stock evidence needs review.'}</p>)}
        {lineBlocks.map((line) => <div key={line.id}><p><strong>{itemName(line)}</strong>{legacyLineIds.has(Number(line.order_line_id)) && <> <LegacyChip /></>}</p>
            {line.actual_scope_id == null && line.actual_item_description && <p>Not in reviewed scopes: {line.actual_item_description}</p>}
            {line.disposition && line.disposition !== 'pending' && <p>{dispositionText(line)}</p>}
            {MEASUREMENTS.some((measure) => line[measure.key] != null) && <p>Received totals: {MEASUREMENTS.filter((measure) => line[measure.key] != null).map((measure) => `${Number(line[measure.key]).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${measure.unit}`).join(' · ')}</p>}
            {(line.reconciliations || []).map((proof) => <p key={proof.id}>{proof.stock_tag_id} · {proof.stock_evidence?.measurement ?? 'Measurement not recorded'} {proof.stock_evidence?.basis === 'diamond_carat' ? 'ct' : 'g'} · {proof.state === 'reflected' ? 'Stock confirmed' : 'Reversed'} {date(proof.reconciled_at)}<br />Stock record: {proof.source_reference}{proof.stock_evidence?.delivery_route?.first_arrival_branch_code && proof.stock_evidence?.delivery_route?.first_arrival_date && <><br />{`First arrived at ${proof.stock_evidence.delivery_route.first_arrival_branch_code} on ${calendarDate(proof.stock_evidence.delivery_route.first_arrival_date)}`}</>}</p>)}
        </div>)}
        {reuseBox && <label className="order-receipts__check">
            <input type="checkbox" checked={reuse[row.id] === true} disabled={busy} onChange={(event) => {const checked = event.target.checked;setReuse((current) => ({ ...current, [row.id]: checked }));}} />
            Reuse tags from a reversed receipt
        </label>}
        {/* The second sentence names Check stock proof, which only a reviewer can see. */}
        {row.state === 'verified' && <p role="note" className="order-receipts__note">Each daily stock fetch checks this receipt against the showroom’s new stock on its own, so the delivered pieces stop counting as still on order without anyone opening it.{mayVerify ? ' Use Check stock proof only to look again now.' : ''}</p>}
    </div>;
  };
  const drawerFooter = (label, submit) => ({ requestClose }) => <><Button label="Cancel" variant="secondary" onClick={requestClose} disabled={busy} /><Button label={label} variant="primary" onClick={submit} disabled={busy} /></>;
  return <Section
    title="Receipt Verification"
    sub="Order completion keeps outstanding pieces reserved until their receipt is verified in stock."
    headingLevel={3}
    className="order-receipts"
    ariaLabel="Receipt Verification"
    actions={<Button label="Record receipt" variant="secondary" onClick={openForm} disabled={!canRecord || busy || q.isFetching} />}>
        
        {q.data && <p className="order-receipts__summary">{commitments.length ? `${quantity(commitments.reduce((sum, row) => sum + Number(row.committed_pcs) - Number(row.cancelled_pcs) - Number(row.reflected_pcs), 0))} pcs still committed · ${quantity(commitments.reduce((sum, row) => sum + Number(row.reflected_pcs), 0))} pcs reflected in stock` : 'Order commitments need review before receiving.'}</p>}
        {q.data?.receipt_marks?.represented_in_stock && <p className="order-receipts__summary"><span className="ax-list-meta" style={{ color: 'var(--success)' }}>{labels.represented_in_stock}</span>{' '}
            {q.data.receipt_marks.represented_in_stock.all_lines ? 'Every line of this order was recorded by a reviewer as already in stock.' : `${orderLines(q.data.receipt_marks.represented_in_stock.lines.length, 'was', 'were')} recorded by a reviewer as already in stock.`}</p>}
        {q.data?.receipt_marks?.legacy && <p className="order-receipts__summary"><LegacyChip />{' '}{`${orderLines(q.data.receipt_marks.legacy.order_line_ids.length, 'has', 'have')} no starting-stock baseline. ${LEGACY_HINT}`}</p>}
        {q.backgroundError && <p role="alert">Receipt status could not refresh. <Button label="Refresh status" variant="ghost" onClick={() => q.refetch()} /></p>}
        {error && !open && <p role="alert" className="order-receipts__error">{error}</p>}
        {q.loading && !q.error && !pager.pageRows.length ? <SkeletonRows count={3} /> : null}
        {loadFailure ? <Banner tone={loadFailure.tone} title={loadFailure.title} body={loadFailure.body} action={loadFailure.retry ? <Button label="Try again" variant="ghost" onClick={() => q.refetch()} /> : undefined} /> : null}
        {!q.error ?
    <>
                <RecordList
        items={pager.pageRows.map((row) => ({
          id: row.id,
          title: row.source_reference || 'Receipt not recorded',
          meta: (
          <>
                            {date(row.received_at)}
                            {' · '}
                            <span style={stateLabelStyle(STATE_TONE[row.state] || 'neutral')}>
                                {labels[row.state] || row.state || 'Status not recorded'}
                            </span>
                        </>
          ),
          figure: `${quantity(row.lines.reduce((sum, line) => sum + Number(line.quantity), 0))} / ${quantity(row.lines.reduce((sum, line) => sum + Number(line.receipt_reflected_pcs), 0))} pcs`,
          facts: [
          { k: 'Reason', v: row.reason || 'Not recorded' },
          ...(row.exception_details?.message ? [{ k: 'Review note', v: row.exception_details.message }] : []),
          ...(row.exception_code && reasons[row.exception_code] && reasons[row.exception_code] !== row.exception_details?.message ?
          [{ k: 'Exception', v: reasons[row.exception_code] }] : []),
          ...row.lines.map((line) => ({
            k: itemName(line),
            v: `${quantity(line.quantity)} pcs · ${line.condition || 'Condition not recorded'} · Tags: ${(line.stock_tag_ids || []).join(', ') || 'Not recorded'}`
          })),
          ...(row.state === 'reversed' && row.reversal_obligation ?
          [{ k: 'Reversal', v: `${reversalOutcome(row)}${row.reversal_obligation === 'cancel' && row.reversal_reference ? ` · Vendor reference ${row.reversal_reference}` : ''}` }] :
          [])],
          detail: receiptDetail(row),

          actions: mayVerify ?
          <>
                                {['recorded', 'exception'].includes(row.state) ?
            <>
                                        <Button label="Verify receipt" size="sm" onClick={() => setReview({ row, action: 'verify' })} />
                                        {row.state === 'exception' ? <Button label="Resolve receipt" variant="ghost" size="sm" onClick={() => openResolve(row)} /> : null}
                                        <Button label="Reject receipt" variant="ghost" size="sm" onClick={() => setReview({ row, action: 'reject' })} />
                                    </> :
            null}
                                {row.state === 'verified' ? <Button label="Check stock proof" size="sm" onClick={() => act(row, 'reconcile')} /> : null}
                                {['verified', 'reconciled'].includes(row.state) ? <Button label="Reverse receipt" variant="ghost" size="sm" onClick={() => openReverse(row)} /> : null}
                            </> :
          null
        }))}
        empty={<EmptyState
          title="No receipts recorded"
          body="Record the actual delivered pieces, then verify their stock tags. Commercial completion alone does not receive stock." />} />
                <Pager page={pager.page} pages={pager.pages} records={pager.total} recordLabel="Receipts" onGo={pager.setPage} />
            </> :
    null}
        <Drawer open={open} title="Record Receipt" sub={`Order ${order.order_no} · actual receiving details`} onClose={close} initialFocusRef={firstField}
    footer={<><Button label="Cancel" variant="secondary" onClick={close} disabled={busy} /><Button label="Record receipt" variant="primary" onClick={save} disabled={busy} /></>}>
            {form && <form noValidate className="order-receipts__form" onSubmit={(event) => {event.preventDefault();save();}}>
                <TextField inputRef={firstField} label="Receipt reference" value={form.reference} onChange={(value) => change('reference', value)} disabled={busy} required maxLength={200} help="Use the delivery document reference; retries keep the same receipt." />
                <p role="note" className="order-receipts__note">{RULES.untagged} {RULES.tolerance}</p>
                <SelectField label="Receiving branch" value={form.branch_id} onChange={(value) => setForm((current) => ({ ...current, branch_id: value, lines: current.lines.map((line) => ({ ...line, actual_scope_id: '' })) }))} options={branches.filter((branch) => branch.active_since && branch.active_since <= stamp().date).map((branch) => ({ value: String(branch.id), label: `${branch.code} · ${branch.name}` }))} disabled={busy} />
                <div className="order-receipts__pair"><DateField label="Received date · IST" value={form.date} onChange={(value) => change('date', value)} max={stamp().date} disabled={busy} /><TextField label="Received time · IST" type="time" step="1" value={form.time} onChange={(value) => change('time', value)} disabled={busy} required /></div>
                {form.lines.map((line, index) => <fieldset key={line.key} disabled={busy}><legend>Received item {index + 1}</legend>
                    <SelectField label="Expected order item" value={line.order_line_id} onChange={(value) => lineChange(line.key, 'order_line_id', value)} options={order.items?.filter((item) => expected(item.id)).map((item) => ({ value: String(item.id), label: item.snapshot_name })) || []} />
                    <SelectField label="Actual received product / slab" value={line.actual_scope_id} onChange={(value) => lineChange(line.key, 'actual_scope_id', value)} options={[...scopes.filter((scope) => Number(scope.branch_id) === Number(form.branch_id)).map((scope) => ({ value: String(scope.id), label: scopeLabel(scope) })), { value: UNSCOPED, label: 'Item not in reviewed scopes' }]} help="Choose what physically arrived, including any wrong item." />
                    {line.actual_scope_id === UNSCOPED && <TextField multiline label="Actual item description" value={line.description} onChange={(value) => lineChange(line.key, 'description', value)} required rows={2} maxLength={500} help="Describe the wrong item. It is recorded as a discrepancy and never fulfils the order." />}
                    <SelectField label="Condition" value={line.condition} onChange={(value) => lineChange(line.key, 'condition', value)} options={[{ value: 'accepted', label: 'Accepted / saleable' }, { value: 'damaged', label: 'Damaged' }, { value: 'quarantined', label: 'Quarantined' }]} />
                    <TextField multiline label="Actual stock tags" value={line.tags} onChange={(value) => lineChange(line.key, 'tags', value)} required rows={3} help={`${quantity(line.tags.split(/\r?\n/).filter((tag) => tag.trim()).length)} pcs · One exact tag per line`} />
                    <div className="order-receipts__pair">{MEASUREMENTS.map((measure) => {const id = measureId(line.key, measure.field);return <TextField key={measure.field} inputRef={(element) => {if (element) measureRefs.current[id] = element;else delete measureRefs.current[id];}} label={measure.label} type="text" inputMode="decimal" value={line[measure.field]} onChange={(value) => {lineChange(line.key, measure.field, value);clearMeasureError(id);}} error={measureErrors[id]} help="Optional line total" />;})}</div>
                    {form.lines.length > 1 && <Button label="Remove item" variant="ghost" onClick={() => change('lines', form.lines.filter((item) => item.key !== line.key))} />}
                </fieldset>)}
                <Button label="Add received item" variant="secondary" onClick={() => change('lines', [...form.lines, blankLine()])} disabled={busy || form.lines.length >= 100} />
                <TextField multiline label="Receipt note" value={form.reason} onChange={(value) => change('reason', value)} required maxLength={1000} disabled={busy} help="Record the delivery or discrepancy details for verification." />
                {error && <p className="order-receipts__error" role="alert">{error}</p>}
            </form>}
        </Drawer>
        <Drawer open={!!resolution} title="Resolve Receipt" sub={resolution ? `${resolution.row.source_reference} · choose what happened to each received item` : ''}
    onClose={() => {setResolution(null);setFieldErrors({});setPanelError('');}} isDirty={resolutionDirty} busy={busy} width="var(--drawer-w-responsive)"
    discardTitle="Discard Resolution?" discardMessage="Discard the dispositions chosen for this receipt?" discardConfirmLabel="Discard resolution"
    footer={drawerFooter('Resolve receipt', submitResolution)}>
            {resolution && <form noValidate className="order-receipts__form" onSubmit={(event) => {event.preventDefault();submitResolution();}}>
                <p role="status">{resolution.row.exception_details?.message || reasons[resolution.row.exception_code] || 'This receipt needs review.'}</p>
                <p role="note" className="order-receipts__note">Returned pieces expect a replacement unless you choose otherwise. Only an admin can write off pieces.</p>
                {resolution.row.lines.map((line, index) => {
          const entry = resolution.lines[line.id],owed = owedOn(line.order_line_id),eligible = acceptable(resolution.row, line);
          const options = [...(eligible ? ['accepted_against_order'] : []), 'returned_to_vendor', 'retained_unassigned', ...(mayWriteOff ? ['written_off'] : [])];
          const unticked = line.stock_tag_ids.length - entry.tags.length;
          return <fieldset key={line.id} disabled={busy}><legend>Received item {index + 1}: {itemName(line)} · {quantity(line.quantity)} pcs · {line.condition}</legend>
                        {line.actual_scope_id == null && line.actual_item_description && <p className="order-receipts__note">Not in reviewed scopes: {line.actual_item_description}</p>}
                        <SelectField label="What happened to these pieces" value={entry.disposition} onChange={(value) => resolutionLine(line.id, { disposition: value, tags: [] })} clearable={false}
            options={options.map((value) => ({ value, label: DISPOSITIONS[value] }))} error={fieldErrors[`${line.id}:disposition`]}
            help={eligible ? undefined : 'Only saleable pieces of the ordered product and slab, received at the order’s showroom, can be accepted against the order.'} />
                        {entry.disposition === 'accepted_against_order' && <>
                            <div role="group" aria-label={`Tags accepted against the order, received item ${index + 1}`} className="order-receipts__tags">
                                {line.stock_tag_ids.map((tag) => (
                                    <label key={tag} className="ax-check ax-check-inline" data-disabled={busy || undefined}>
                                        <span className="ax-check-box">
                                            <input
                                                type="checkbox"
                                                checked={entry.tags.includes(tag)}
                                                disabled={busy}
                                                onChange={(event) => toggleTag(line.id, tag, event.target.checked)}
                                            />
                                            <span className="ax-check-mark" aria-hidden="true">✓</span>
                                        </span>
                                        <span className="ax-check-text">{tag}</span>
                                    </label>
                                ))}
                            </div>
                            {/* FormDrawer portals outside .vnx, where only the shared ghost and secondary variants are styled. */}
                            {entry.tags.length < line.stock_tag_ids.length && <Button label={`Tick all ${quantity(line.stock_tag_ids.length)} tags`} variant="ghost" onClick={() => resolutionLine(line.id, { tags: [...line.stock_tag_ids] })} />}
                            <p className="order-receipts__note">{owed == null ? 'Pieces still owed on this order line are not known.' : `${quantity(owed)} pcs still owed on this order line.`}{unticked > 0 ? ` ${quantity(unticked)} unticked pcs will be kept unassigned, not against the order.` : ''} {RULES.excess}</p>
                            {fieldErrors[`${line.id}:tags`] && <p className="order-receipts__error" role="alert">{fieldErrors[`${line.id}:tags`]}</p>}
                        </>}
                        {['returned_to_vendor', 'written_off'].includes(entry.disposition) && <SelectField label="Order obligation" value={entry.replacement} onChange={(value) => resolutionLine(line.id, { replacement: value })} clearable={false}
            options={[{ value: 'expected', label: 'Replacement expected: keep the order obligation' }, { value: 'none', label: 'No replacement: cancel these pieces from the order' }]}
            help={entry.replacement === 'none' ? `Cancels up to ${owed == null ? 'the pieces' : `${quantity(owed)} pcs`} still owed on this order line, recorded with the reference below. Pieces other receipts still hold stay owed.` : 'The vendor still owes these pieces; the order obligation stays.'} />}
                        {entry.disposition && entry.disposition !== 'accepted_against_order' && <TextField label={REFERENCE_LABELS[entry.disposition]} value={entry.reference} onChange={(value) => resolutionLine(line.id, { reference: value })} required maxLength={200} error={fieldErrors[`${line.id}:reference`]} />}
                    </fieldset>;
        })}
                {resolution.row.exception_code === REUSE_CODE && Object.values(resolution.lines).some((entry) => entry.disposition === 'accepted_against_order') && (
                    <label className="ax-check" data-disabled={busy || undefined}>
                        <span className="ax-check-box">
                            <input
                                type="checkbox"
                                checked={resolution.reuse}
                                disabled={busy}
                                onChange={(event) => {
                                    const checked = event.target.checked;
                                    setResolution((current) => ({ ...current, reuse: checked }));
                                }}
                            />
                            <span className="ax-check-mark" aria-hidden="true">✓</span>
                        </span>
                        <span className="ax-check-text">Reuse tags from a reversed receipt</span>
                    </label>
                )}
                <TextField multiline inputRef={resolveReason} label="Resolution reason" value={resolution.reason} onChange={(value) => {setResolution((current) => ({ ...current, reason: value }));clearFieldErrors('reason');}} required rows={2} maxLength={1000} disabled={busy} error={fieldErrors.reason} help="Record the physical disposition agreed for these pieces." />
                {panelError && <p className="order-receipts__error" role="alert">{panelError}</p>}
            </form>}
        </Drawer>
        <Drawer open={!!reversal} title="Reverse Receipt" sub={reversal ? `${reversal.row.source_reference} · undo a verified receipt` : ''}
    onClose={() => {setReversal(null);setFieldErrors({});setPanelError('');}} isDirty={reversalDirty} busy={busy} width="var(--drawer-w-responsive)"
    discardTitle="Discard Reversal?" discardMessage="Discard this reversal without saving it?" discardConfirmLabel="Discard reversal"
    footer={drawerFooter('Reverse receipt', submitReversal)}>
            {reversal && <form noValidate className="order-receipts__form" onSubmit={(event) => {event.preventDefault();submitReversal();}}>
                <p>Reflected pieces leave stock proof, and each affected scope needs a fresh stock review. Record the source reversal or physical disposition.</p>
                {closedOrder && <p role="note" className="order-receipts__note">This order is closed, so reversed pieces are cancelled either way.</p>}
                <SelectField label="Order obligation" value={reversal.obligation} onChange={(value) => {setReversal((current) => ({ ...current, obligation: value }));clearFieldErrors('reference');}} disabled={busy} clearable={false}
        options={[{ value: 'restore', label: 'Restore: the pieces are owed again' }, { value: 'cancel', label: 'Cancel: the vendor will not re-supply' }]}
        help={reversal.obligation === 'cancel' ? 'Every piece of this receipt leaves the order, recorded with the vendor reference: reflected pieces move to cancelled, and pieces still awaiting stock proof stop being owed. Pieces other receipts hold stay owed.' : 'The reversed pieces return to the order obligation.'} />
                {reversal.obligation === 'cancel' && <TextField label="Vendor reference" value={reversal.reference} onChange={(value) => {setReversal((current) => ({ ...current, reference: value }));clearFieldErrors('reference');}} required maxLength={200} disabled={busy} error={fieldErrors.reference} help="Credit note, e-mail or call reference from the vendor." />}
                <TextField multiline inputRef={reverseReason} label="Reversal reason" value={reversal.reason} onChange={(value) => {setReversal((current) => ({ ...current, reason: value }));clearFieldErrors('reason');}} required rows={2} maxLength={1000} disabled={busy} error={fieldErrors.reason} />
                {panelError && <p className="order-receipts__error" role="alert">{panelError}</p>}
            </form>}
        </Drawer>
        <ConfirmDialog open={discard} title="Discard Receipt Draft?" message={`Discard unsaved receiving details for ${order.order_no}?`} confirmLabel="Discard draft" tone="danger" onCancel={() => setDiscard(false)} onConfirm={() => {setDiscard(false);setOpen(false);setForm(null);}} />
        <ConfirmWithReasonDialog open={!!review} title={review?.action === 'verify' ? 'Verify Receipt' : 'Reject Receipt'}
    message={reviewMessage()}
    confirmLabel={review?.action === 'verify' ? 'Verify receipt' : 'Reject receipt'} tone={review?.action === 'verify' ? 'primary' : 'danger'} busy={busy} onCancel={() => {if (!busy) setReview(null);}} onConfirm={(reason) => act(review.row, review.action, reason)} />
    </Section>;
};