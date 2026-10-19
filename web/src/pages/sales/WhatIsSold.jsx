import { PageHeader, Section, Surface, Tools } from "../../anvatrix/Chrome.jsx";import { Stat, Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';import { SelectField, TextField} from "../../anvatrix/Fields.jsx";import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../anvatrix/Button.jsx';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { canApproveVendorOrders } from '../../utils/permissions.js';
import { WhatIsSoldPhotos } from './components/WhatIsSoldPhotos.jsx';
import {
  ResponsiveGrid } from
'../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import {
  IconCheck,
  IconCheckCircle,
  IconClock,
  IconDownload,
  IconEye,
  IconRefresh,
  IconReturn,
  IconSend,
  IconShield,
  IconStore,
  IconTags,
  IconX } from
'../../components/ui/Icons.jsx';




function AxBulkBar({ selected, totalAvailable, onClear, actions = [], children }) {
  const count = selected instanceof Set ? selected.size : (Array.isArray(selected) ? selected.length : 0);
  if (count <= 0) return null;
  const ids = selected instanceof Set ? [...selected] : (Array.isArray(selected) ? selected : []);
  return (
    <div className="bulk-action-bar bulk-action-bar--bottom is-visible" role="region" aria-label={`${count} selected`}>
      <div className="bulk-action-bar__inner">
        <div className="bulk-action-bar__lead">
          <span className="bulk-action-bar__count">
            <strong>{count}</strong>
            {typeof totalAvailable === 'number' ? ` of ${totalAvailable} selected` : ' selected'}
          </span>
          {onClear ? <Button label="Clear" variant="ghost" size="sm" onClick={onClear} aria-label="Clear selection" /> : null}
        </div>
        {children ? <div className="bulk-action-bar__slot">{children}</div> : null}
        <div className="bulk-action-bar__actions">
          {actions.map((a) => (
            <Button
              key={a.key}
              label={a.label}
              variant={a.variant || 'secondary'}
              size="sm"
              loading={Boolean(a.loading)}
              disabled={Boolean(a.disabled)}
              onClick={() => a.onClick?.(ids)}
              title={a.title || a.label}
              icon={a.icon}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

const TIME_ZONE = 'Asia/Kolkata';
const COMPACT_COUNT_FORMATTER = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 2
});

const ymdInIndia = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(date);
const yesterdayYmd = () => ymdInIndia(new Date(Date.now() - 86_400_000));

const CATEGORY_OPTIONS = [
{ value: 'all', label: 'All eligible categories' },
{ value: 'diamond-jewellery', label: 'Diamond Jewellery' },
{ value: 'pjws', label: 'PJWS Jewellery' }];


const STATUS_OPTIONS = [
{ value: 'open', label: 'Open Queue' },
{ value: 'ready', label: 'Ready to send' },
{ value: 'blocked', label: 'Blocked' },
{ value: 'sent', label: 'Sent to vendor' },
{ value: 'confirmed', label: 'Vendor confirmed' },
{ value: 'dispatched', label: 'Dispatched by vendor' },
{ value: 'rejected', label: 'Vendor rejected' },
{ value: 'cancelled', label: 'Cancelled' },
{ value: 'completed', label: 'Completed' },
{ value: 'manual_ordered', label: 'Manual order (legacy)' },
{ value: 'skipped', label: 'Skipped' },
{ value: 'attention', label: 'Attention' },
{ value: 'all', label: 'All statuses' }];


const SORT_OPTIONS = [
{ value: 'vendor', label: 'Vendor, showroom, tag' },
{ value: 'showroom', label: 'Showroom' },
{ value: 'sale_date_desc', label: 'Sale date: newest first' },
{ value: 'sale_date_asc', label: 'Sale date: oldest first' },
{ value: 'age_desc', label: 'Age: highest first' },
{ value: 'age_asc', label: 'Age: lowest first' },
{ value: 'ho_age_desc', label: 'HO age: highest first' },
{ value: 'ho_age_asc', label: 'HO age: lowest first' }];


const sourceId = (row) => {
  const key = row?.sourceKey || row || {};
  return [key.saleDate, key.branchCode, key.invoiceNo, key.tagId].
  map((value) => String(value ?? '').trim().toUpperCase()).
  join('::');
};

const toSourceItem = (row) => ({
  saleDate: row.sourceKey?.saleDate || row.saleDate,
  branchCode: row.sourceKey?.branchCode || row.branchCode,
  invoiceNo: row.sourceKey?.invoiceNo || row.invoiceNo,
  tagId: row.sourceKey?.tagId || row.tagId
});

/* A row is one design: the pieces of one showroom and recipient with the same
   vendor tag id (owner, 18-Oct-2026). pieceKeys names every piece, the row's
   own first. Only the row's own piece is ever shown; every piece goes to the
   server, which makes one line of quantity 1 per design. A row without
   pieceKeys is its own only piece. */
const rowPieces = (row) => Array.isArray(row?.pieceKeys) && row.pieceKeys.length ?
row.pieceKeys :
[toSourceItem(row)];

const rowId = (row) => sourceId(rowPieces(row)[0]);

const pieceItemsOf = (rows, toItem) => {
  const seen = new Set();
  return rows.flatMap((row) => rowPieces(row).map((piece) => toItem(piece, row))).filter((item) => {
    const id = sourceId(item);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

const sourceItemsOf = (rows) => pieceItemsOf(rows, (piece) => toSourceItem(piece));

const sendItemsOf = (rows) => pieceItemsOf(rows, (piece, row) => ({
  ...toSourceItem(piece),
  expectedPortalVendorId: Number(row.portalVendorId)
}));

/* The design each piece of a server reply belongs to. */
const rowsByPiece = (rows) => {
  const map = new Map();
  rows.forEach((row) => rowPieces(row).forEach((piece) => map.set(sourceId(piece), row)));
  return map;
};

/* Reply items folded to one entry per design, in reply order. */
const itemsByDesign = (items, rowByPiece) => {
  const entries = new Map();
  items.forEach((item) => {
    const row = rowByPiece.get(sourceId(item));
    const key = row ? rowId(row) : sourceId(item);
    if (!entries.has(key)) entries.set(key, { key, row, items: [] });
    entries.get(key).items.push(item);
  });
  return [...entries.values()];
};

/* What a saved send keeps of each row: enough to show the drawer again, so
   a send of many designs still fits browser storage. */
const SAVED_ROW_FIELDS = ['sourceKey', 'pieceKeys', 'saleDate', 'branchCode', 'invoiceNo', 'tagId',
'showroomName', 'category', 'categoryLabel', 'productName', 'vendorName', 'vendorTagId', 'vendorProductCode',
'diamondCarat', 'portalVendorId', 'portalVendorName', 'queueStatus', 'readyToSend', 'currentEligible'];

const savedRow = (row) => Object.fromEntries(SAVED_ROW_FIELDS.filter((key) => row?.[key] !== undefined).map((key) => [key, row[key]]));

/* The server takes at most 2000 pieces per request (MAX_REQUEST_PIECES in
   whatIsSold.service.js). Staff never see piece counts, so the limit is told
   in designs. */
const MAX_REQUEST_PIECES = 2000;
const TOO_MANY_DESIGNS_TEXT = 'Too many designs in one send. Send fewer, for example one vendor at a time.';
const tooManyPieces = (rows) => sendItemsOf(rows).length > MAX_REQUEST_PIECES;

/* The selected designs whose pieces include any of these pieces. */
const withoutPieces = (selection, pieceIds) => {
  const next = new Map();
  selection.forEach((row, id) => {
    if (!rowPieces(row).some((piece) => pieceIds.has(sourceId(piece)))) next.set(id, row);
  });
  return next.size === selection.size ? selection : next;
};

const formatDate = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!match) return '-';
  const date = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00+05:30`);
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', timeZone: TIME_ZONE
  }).format(date);
};

const formatDateTime = (value) => {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TIME_ZONE
  }).format(date);
};

const formatNumber = (value, maximumFractionDigits = 3) => {
  if (value == null || value === '') return 'No data';
  const number = Number(value);
  if (!Number.isFinite(number)) return 'No data';
  return number.toLocaleString('en-IN', { maximumFractionDigits });
};

const formatMeasurement = (value, unit, digits = 3) => {
  const formatted = formatNumber(value, digits);
  return formatted === 'No data' ? formatted : `${formatted} ${unit}`;
};

const formatCompactCount = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return 'No data';
  if (Math.abs(number) < 1000) return number.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  return COMPACT_COUNT_FORMATTER.format(number);
};

const statusLabel = (status) => ({
  open: 'Open Queue',
  ready: 'Ready',
  blocked: 'Blocked',
  sent: 'Sent',
  confirmed: 'Confirmed',
  dispatched: 'Dispatched',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  completed: 'Completed',
  manual_ordered: 'Manual Order',
  skipped: 'Skipped',
  pending: 'Ready',
  ordered: 'Manual Order'
})[status] || status || 'Ready';

const rowQueueStatus = (row) => row?.queueStatus || (
row?.status === 'ordered' ? 'manual_ordered' : row?.status === 'pending' ? 'ready' : row?.status) ||
'ready';

const vendorProductCode = (row) => row?.vendorProductCode || row?.vendorTagId || '';

const isPortalTracked = (status) => ['sent', 'confirmed', 'dispatched', 'rejected', 'cancelled', 'completed'].includes(status);

const VENDOR_MAPPING_BLOCK_CODES = new Set([
'VENDOR_NOT_MAPPED',
'VENDOR_MAPPING_INACTIVE',
'VENDOR_ACCOUNT_INACTIVE',
'VENDOR_MAPPING_AMBIGUOUS']
);

const canResolveWithVendorMapping = (row) => VENDOR_MAPPING_BLOCK_CODES.has(row?.blockReasonCode);

/* A piece still to be sent can have its vendor changed whenever it has a
   recipient (owner request 4-Oct-2026), and mapped when a vendor block stops it. */
const canChangeVendor = (row, queueStatus) => Boolean(row?.vendorName) && (
  queueStatus === 'blocked' && canResolveWithVendorMapping(row) ||
  ['ready', 'blocked'].includes(queueStatus) && Boolean(row?.portalVendorId));

/* How the recipient was found. No account number is shown (owner request
   4-Oct-2026); "matched by name" when no mapping was saved and the one
   active account of the vendor's name is used. */
const recipientNote = (row) => (row?.mappingSource === 'exact_name' ? 'matched by name' : '');

const portalQueueStatus = (status) => ({
  sent_to_vendor: 'sent',
  confirmed_by_vendor: 'confirmed',
  dispatched: 'dispatched',
  rejected_by_vendor: 'rejected',
  cancelled_by_manager: 'cancelled',
  completed: 'completed'
})[status] || status;

const portalStatusLabel = (row) => row?.portalOrderStatusLabel || (
row?.portalOrderStatus ? statusLabel(portalQueueStatus(row.portalOrderStatus)) : '');

const portalStatusAt = (row) => {
  const status = portalQueueStatus(row?.portalOrderStatus);
  return {
    sent: row?.portalSentAt,
    confirmed: row?.portalConfirmedAt,
    dispatched: row?.portalDispatchedAt,
    rejected: row?.portalRejectedAt,
    cancelled: row?.portalCancelledAt,
    completed: row?.portalCompletedAt
  }[status] || row?.portalSentAt;
};

const isPositiveIntegerId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0;
};

const isReadyRow = (row) => rowQueueStatus(row) === 'ready' &&
row?.currentEligible !== false &&
row?.readyToSend !== false &&
isPositiveIntegerId(row?.portalVendorId);

const orderGroupKey = (row) => [row?.portalVendorId, row?.branchCode].
map((value) => String(value ?? '').trim().toUpperCase()).
join('::');

const actionLabel = (action, count) => {
  if (action === 'skipped') return count > 1 ? `Skip ${count} Designs` : 'Skip Replacement';
  return 'Reopen Replacement';
};

/* Norm, stock, incoming and allowance exactly as reported: absent is "no data", never 0. */
const capacityPcs = (value) => {
  if (value == null) return 'no data';
  const formatted = formatNumber(value, 0);
  return formatted === 'No data' ? 'no data' : `${formatted} pcs`;
};

/* A usable preview carries a decision for at least one piece. An empty items
   array is NOT a pass: without it, { ready: true, items: [] } rendered as a
   ready result (CLEANUP-R1-G8-FU1). Both an absent and an empty items array
   fall to the "returned no piece decisions" notice, where Send stays allowed (U075). */
const isCapacityPreviewResult = (value) => Boolean(value) &&
typeof value.ready === 'boolean' &&
Array.isArray(value.items) &&
value.items.length > 0;

/* A design is named by its own piece, never by its other pieces. */
const designLabel = (row, item) => {
  const code = row ? vendorProductCode(row) : '';
  return `${row?.productName || 'Sold piece'}${code ? ` (${code})` : ''} · Internal tag ${row?.tagId || item?.tagId || '-'} · Invoice ${row?.invoiceNo || item?.invoiceNo || '-'}`;
};

/* Diamond is ordered by carat, PJWS and gold by net weight (owner, 4-Oct-2026),
   so that measure comes first wherever a piece is described. */
const measuredByCarat = (piece) => (piece?.category ? piece.category === 'diamond-jewellery' : piece?.diamondCarat != null);

/* What the vendor reads on a line. Gross and net weight never reach the vendor
   on a What Is Sold order (owner, 18-Oct-2026); the diamond carat does, as the
   vendor's order shows it whenever the line has a carat above 0. */
const vendorLineSpecs = (line) => [
{ label: 'Qty', value: line.quantity },
/* Its own row, so a long category never breaks into lines beside the carat. */
{ label: 'Category', value: line.categoryLabel, wide: true },
...(measuredByCarat(line) || Number(line.diamondCarat) > 0 ?
[{ label: 'Diamond', value: formatMeasurement(line.diamondCarat, 'ct') }] :
[])];

const pieceMeasureFields = (row) => {
  const net = {
    key: 'netWeight', label: 'NET WT (G)',
    value: <span title={formatMeasurement(row.netWeight, 'g')}>{formatNumber(row.netWeight)}</span>
  };
  const gross = {
    key: 'grossWeight', label: 'GROSS WT (G)',
    value: <span title={formatMeasurement(row.grossWeight, 'g')}>{formatNumber(row.grossWeight)}</span>
  };
  const diamond = {
    key: 'diamond', label: 'DIAMOND (CT)',
    value: <span title={formatMeasurement(row.diamondCarat, 'ct')}>{formatNumber(row.diamondCarat)}</span>
  };
  return measuredByCarat(row) ? [diamond, net, gross] : [net, gross, diamond];
};

/* Why a piece has no norm figures, in plain words. */
const NORM_GAP_TEXT = {
  PRODUCT_MAPPING_MISSING: 'This design is not linked to a norm product.',
  LEGACY_COMMITMENTS_UNRECONCILED: 'Old orders of this norm are not reconciled yet.',
  NORM_MISSING: 'No norm is set for this showroom.',
  CAPACITY_SCOPE_NOT_REVIEWED: 'The stock source of this norm is not reviewed yet.'
};

/* The piece's norm figures, beside what is ordered. They are information only:
   a What Is Sold order is not limited by the norm (owner decision 4-Oct-2026,
   OWNER_DECISIONS batch 25). Absent figures say why; they are never 0. */
const NormFacts = ({ check, checking }) => {
  if (!check && !checking) return null;
  const hasFigures = Boolean(check) && ['norm', 'stock', 'commitments', 'allowance'].some((key) => check[key] != null);
  return (
    <div className="wis-order-line__norm">
      <span className="wis-order-line__norm-head">NORM</span>
      {checking ? <small>Checking…</small> : hasFigures ?
      <>
          <div className="wis-order-line__specs">
            <span>Norm <strong>{capacityPcs(check.norm)}</strong></span>
            <span>Stock <strong>{capacityPcs(check.stock)}</strong></span>
            <span>Incoming <strong>{capacityPcs(check.commitments)}</strong></span>
            <span>Allowance <strong>{capacityPcs(check.allowance)}</strong></span>
          </div>
          {check.normCode === 'NORM_CAP_EXCEEDED' && <small className="wis-order-line__over">Above norm. It is still ordered.</small>}
        </> :
      <small>{NORM_GAP_TEXT[check.normCode] || 'Norm figures are not available for this piece.'}</small>
      }
    </div>);

};

/* The check shown before Send. The norm never blocks a What Is Sold order, so
   it only looks for pieces the send would refuse (the queue changed, details
   are missing). Those open in a dialog, so the drawer stays one line long. */
const SendCheckNotice = ({ preview, rowByPiece, onRetry, retryDisabled, onLeaveOut }) => {
  const [showIssues, setShowIssues] = useState(false);
  if (preview.status === 'idle' || preview.status === 'loading') {
    return <p className="wis-send-check" role="status" aria-live="polite">Checking the designs…</p>;
  }
  if (preview.status === 'ready') {
    return (
      <p className="wis-send-check" role="status" aria-live="polite">
        The norm limit does not apply to What Is Sold orders. Norm figures are shown for information.
      </p>);

  }
  if (preview.status === 'blocked') {
    /* Counted by design: every piece of a design carries its design's answer. */
    const designs = itemsByDesign(preview.result.items, rowByPiece);
    const issues = designs.flatMap((entry) => {
      const refused = entry.items.find((item) => !item.ready);
      return refused ? [{ ...entry, refused }] : [];
    });
    const total = designs.length;
    /* A design that left the queue, changed recipient or is blocked stops the
       whole send; leaving it out sends the rest (it stays in the queue). */
    const leaveOutIds = issues.filter((entry) => entry.row).map((entry) => entry.key);
    return (
      <>
        <div className="wis-send-check wis-send-check--error" role="alert">
          <span>{issues.length} of {total} design{total === 1 ? '' : 's'} cannot be sent.</span>
          <span className="wis-send-check__actions">
            {leaveOutIds.length > 0 &&
            <Button label="Leave these out" variant="secondary" size="sm" onClick={() => onLeaveOut(leaveOutIds)} disabled={retryDisabled} />
            }
            <Button label="See why" variant="secondary" size="sm" onClick={() => setShowIssues(true)} />
          </span>
        </div>
        <ConfirmDialog
          open={showIssues}
          title={`${issues.length} design${issues.length === 1 ? '' : 's'} cannot be sent`}
          message={
          <ul className="wis-issue-list">
              {issues.map((entry) =>
            <li key={entry.key}>
                  <strong>{designLabel(entry.row, entry.refused)}</strong>
                  <span>{entry.refused.message || 'This design is not ready to send.'}</span>
                </li>
            )}
            </ul>
          }
          cancelLabel="Close"
          confirmLabel="Check again"
          tone="primary"
          onCancel={() => setShowIssues(false)}
          onConfirm={() => {setShowIssues(false);onRetry();}} />

      </>);

  }
  const refused = preview.status === 'refused';
  return (
    <div className={`wis-send-check${refused ? ' wis-send-check--error' : ''}`} role={refused ? 'alert' : 'status'}>
      <span>{refused ? preview.message : `${preview.message} You can still send: the send checks every piece again.`}</span>
      <Button label="Check again" variant="secondary" size="sm" onClick={onRetry} disabled={retryDisabled} />
    </div>);

};

export const WhatIsSold = () => {
  const navigate = useNavigate();
  const { user } = useAuth();
  const requestSlot = user ? `sunaar.replacement-request:${user.account_type}:${user.id}:${user.role}:${[...(user.branch_ids || [])].map(String).sort().join('-')}` : null;

  const yesterday = useMemo(yesterdayYmd, []);
  const actionFocusRef = useRef(null);
  const sendingActionRef = useRef(false);
  const stablePageFocusRef = useRef(null);
  const historyRequestRef = useRef(0);

  const [from, setFrom] = useState(yesterday);
  const [to, setTo] = useState(yesterday);
  const [category, setCategory] = useState('all');
  const [branch, setBranch] = useState('');
  const [vendor, setVendor] = useState('');
  const [status, setStatus] = useState('open');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState('vendor');
  const [page, setPage] = useState(1);
  const perPage = PAGINATION_PAGE_SIZE;
  /* Selected designs by row id, with the row itself: a selection spans pages
     (owner, 18-Oct-2026: a vendor's designs go together), so a selected row
     need not be on screen. */
  const [selected, setSelected] = useState(() => new Map());
  /* The last "Select all ready": which rows it chose and whether the server cut the list. */
  const [allReady, setAllReady] = useState(null);
  const [allReadyLoading, setAllReadyLoading] = useState(false);
  const allReadyRequestRef = useRef(0);
  const [vendorSendRowId, setVendorSendRowId] = useState(null);
  const vendorSendRequestRef = useRef(0);
  /* The latest re-check of selected designs on other pages. */
  const selectionCheckRef = useRef(0);
  const [exporting, setExporting] = useState(false);

  const [actionDrawer, setActionDrawer] = useState(null);
  const [vendorInstructions, setVendorInstructions] = useState('');
  const [internalNote, setInternalNote] = useState('');
  const [reason, setReason] = useState('');
  const [instructionsError, setInstructionsError] = useState('');
  const [note, setNote] = useState('');
  const [reasonError, setReasonError] = useState('');
  const [actionError, setActionError] = useState('');
  const [savingAction, setSavingAction] = useState(false);
  const [sendResult, setSendResult] = useState(null);
  const [pendingSend, setPendingSend] = useState(null);
  const [capacityPreview, setCapacityPreview] = useState({ status: 'idle' });
  const previewRequestRef = useRef(0);

  useEffect(() => {
    setPendingSend(null);
    setActionDrawer(null);
    if (!requestSlot) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(requestSlot) || 'null');
      if (!saved?.key || !saved?.payload?.items?.length || !saved?.rows?.length) return;
      setPendingSend(saved);
      setActionDrawer({ action: 'send', items: saved.rows });
      setVendorInstructions(saved.payload.vendorInstructions);
      setInternalNote(saved.payload.internalNote || '');
      setActionError('The previous send has no confirmed result. Check it using the same request before starting another send.');
    } catch {/* Unreadable local drafts cannot authorize a request. */}
  }, [requestSlot]);

  const runCapacityPreview = useCallback(async (items) => {
    const requestId = ++previewRequestRef.current;
    if (tooManyPieces(items)) {
      setCapacityPreview({ status: 'refused', code: 'TOO_MANY_ITEMS', message: TOO_MANY_DESIGNS_TEXT });
      return;
    }
    setCapacityPreview({ status: 'loading' });
    try {
      /* Dry run of the send. The server always rolls it back. */
      const result = await salesApi.whatIsSoldCapacityPreview({ items: sendItemsOf(items) });
      if (requestId !== previewRequestRef.current) return;
      if (!isCapacityPreviewResult(result)) {
        setCapacityPreview({ status: 'unavailable', message: 'The capacity check returned no piece decisions.' });
        return;
      }
      setCapacityPreview({ status: result.ready ? 'ready' : 'blocked', result });
    } catch (error) {
      if (requestId !== previewRequestRef.current) return;
      const httpStatus = error?.response?.status;
      /* A 4xx is the server's answer (sync not ready, access, input); anything else is an outage. */
      const refused = httpStatus >= 400 && httpStatus < 500 && ![408, 429].includes(httpStatus);
      const code = error?.response?.data?.code || null;
      setCapacityPreview({
        status: refused ? 'refused' : 'unavailable',
        code,
        message: code === 'TOO_MANY_ITEMS' ? TOO_MANY_DESIGNS_TEXT : getApiErrorMessage(error, 'The capacity check did not respond.')
      });
    }
  }, []);

  /* Every new send review, and every definite send refusal (which clears the
   * pending request), re-checks capacity. An unconfirmed send never does: its
   * result must be checked with the same request first. */
  useEffect(() => {
    if (actionDrawer?.action !== 'send' || pendingSend || sendResult) {
      previewRequestRef.current += 1;
      setCapacityPreview({ status: 'idle' });
      return;
    }
    runCapacityPreview(actionDrawer.items);
  }, [actionDrawer, pendingSend, sendResult, runCapacityPreview]);

  /* Send waits for the check and stays off while a piece would be refused or
   * the server refused the check. The norm never blocks a What Is Sold order
   * (owner decision 4-Oct-2026, OWNER_DECISIONS batch 25), so the norm
   * drawer's ordering-readiness gate does not apply here. If the check itself
   * is unavailable, Send stays available: the send re-validates every piece
   * and is all-or-nothing. */
  const sendAwaitsCapacity = actionDrawer?.action === 'send' && !pendingSend && !sendResult &&
  ['idle', 'loading', 'blocked', 'refused'].includes(capacityPreview.status);

  const drawerRowByPiece = useMemo(
    () => rowsByPiece(actionDrawer?.items || []),
    [actionDrawer]
  );

  /* One check per design, under the row's own key: its own piece's figures,
     ready only when every piece of it is. */
  const capacityByDesign = useMemo(() => {
    const byPiece = new Map((capacityPreview.result?.items || []).map((item) => [sourceId(item), item]));
    const checks = new Map();
    (actionDrawer?.items || []).forEach((row) => {
      const found = rowPieces(row).map((piece) => byPiece.get(sourceId(piece))).filter(Boolean);
      if (found.length) checks.set(rowId(row), { ...found[0], ready: found.every((item) => item.ready) });
    });
    return checks;
  }, [capacityPreview, actionDrawer]);

  /* The opened piece. Only it mounts its photos, so a page of rows reads
     no photos until one is opened (RecordList keeps every row body). */
  const [openRowId, setOpenRowId] = useState(null);
  const [mappingRow, setMappingRow] = useState(null);
  const [mappingVendorId, setMappingVendorId] = useState('');
  const [mappingError, setMappingError] = useState('');
  const [savingMapping, setSavingMapping] = useState(false);

  const [historyRow, setHistoryRow] = useState(null);
  const [history, setHistory] = useState([]);
  const [historyReady, setHistoryReady] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
    setSelected(new Map());
    /* A ready list still loading belongs to the old filters. */
    allReadyRequestRef.current += 1;
    vendorSendRequestRef.current += 1;
    selectionCheckRef.current += 1;
    setAllReady(null);
    setAllReadyLoading(false);
    setVendorSendRowId(null);
  }, [from, to, category, branch, vendor, status, debouncedSearch, sortBy]);

  const queryArgs = useMemo(() => ({
    from, to, category, branch, vendor, status,
    q: debouncedSearch, page, perPage, sortBy
  }), [from, to, category, branch, vendor, status, debouncedSearch, page, perPage, sortBy]);

  /* The ready list reads the list's filters on every page; status and page do not apply. */
  const readyRowsArgs = useMemo(() => ({
    from, to, category, branch, vendor, q: debouncedSearch, sortBy
  }), [from, to, category, branch, vendor, debouncedSearch, sortBy]);

  const listQuery = useApiQuery(
    ['sales', 'what-is-sold', queryArgs],
    () => salesApi.whatIsSold(queryArgs),
    { staleTime: 0, placeholderData: (previous) => previous }
  );

  const data = listQuery.data;
  const rows = data?.rows || [];
  const pagination = data?.pagination || { page, perPage, total: 0, pages: 1 };
  const summary = data?.summary || {};
  const freshness = data?.freshness || {};
  const isReady = freshness.ready !== false;
  const actionsReady = isReady && !listQuery.isFetching;
  const firstLoad = listQuery.loading && !data;
  const summaryFailed = !!listQuery.error && !data;

  /* Mutations can remove the final item on the final page. Wait until the
   * request for the controlled page has settled, then move to the new last
   * page and let React Query fetch it. This avoids treating placeholder data
   * from the previous page as the current response. */
  useEffect(() => {
    if (!data || listQuery.isFetching) return;
    const responsePage = Math.max(1, Number.parseInt(pagination.page, 10) || 1);
    const lastPage = Math.max(1, Number.parseInt(pagination.pages, 10) || 1);
    const validPage = Math.min(responsePage, lastPage);
    if (page !== validPage) {
      setPage(validPage);
      setSelected(new Map());
    }
  }, [data, listQuery.isFetching, page, pagination.page, pagination.pages]);

  /* A selected design on the page just loaded takes that row as it now is
     (found by any of its pieces), and leaves the selection once it is no
     longer ready. Selected designs on other pages stay: the send checks them. */
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const pageRowByPiece = rowsByPiece(rows);
      let changed = false;
      /* Rebuilt in the same order, so the drawer keeps the order of selection. */
      const next = new Map();
      current.forEach((stored, id) => {
        const fresh = rowPieces(stored).map((piece) => pageRowByPiece.get(sourceId(piece))).find(Boolean);
        if (!fresh || fresh === stored) {
          if (!next.has(id)) next.set(id, stored);
          return;
        }
        changed = true;
        if (isReadyRow(fresh) && !next.has(rowId(fresh))) next.set(rowId(fresh), fresh);
      });
      return changed ? next : current;
    });
  }, [rows]);

  const selectedRows = useMemo(() => [...selected.values()], [selected]);

  /* What a reply that arrives later must see: the selection, the page's rows
     and whether a drawer is open now. */
  const selectedRef = useRef(selected);
  const rowsRef = useRef(rows);
  const drawerOpenRef = useRef(false);
  useEffect(() => {selectedRef.current = selected;}, [selected]);
  useEffect(() => {rowsRef.current = rows;}, [rows]);
  useEffect(() => {
    drawerOpenRef.current = Boolean(actionDrawer || mappingRow || historyRow);
  }, [actionDrawer, mappingRow, historyRow]);

  /* A row's Send order still reading its vendor's designs gives way to
     whatever the user opens next. */
  const cancelVendorLoad = () => {
    vendorSendRequestRef.current += 1;
    setVendorSendRowId(null);
  };

  /* Selected designs on other pages are copies from when they were selected.
     On every list refresh they are read again from the ready list (matched by
     any of their pieces), so a design that left the queue elsewhere drops out
     of the selection instead of stopping the whole send. */
  const recheckSelection = async () => {
    const current = selectedRef.current;
    if (!current.size) return;
    const onPage = rowsByPiece(rowsRef.current);
    if ([...current.values()].every((row) => rowPieces(row).some((piece) => onPage.has(sourceId(piece))))) return;
    const requestId = ++selectionCheckRef.current;
    const checked = new Set(current.keys());
    try {
      const result = await salesApi.whatIsSoldReadyRows(readyRowsArgs);
      if (requestId !== selectionCheckRef.current) return;
      const readyByPiece = rowsByPiece((result?.rows || []).filter(isReadyRow));
      /* A cut list may stop before a selected design: it stays, and the send checks it. */
      const truncated = Boolean(result?.truncated);
      const next = new Map();
      const renamed = new Map();
      let dropped = 0;
      selectedRef.current.forEach((row, id) => {
        if (!checked.has(id)) {
          if (!next.has(id)) next.set(id, row);
          return;
        }
        const fresh = rowPieces(row).map((piece) => readyByPiece.get(sourceId(piece))).find(Boolean);
        if (fresh) {
          renamed.set(id, rowId(fresh));
          if (!next.has(rowId(fresh))) next.set(rowId(fresh), fresh);
        } else if (truncated) {
          if (!next.has(id)) next.set(id, row);
        } else {
          dropped += 1;
        }
      });
      setSelected(next);
      setAllReady((previous) => previous && {
        ...previous,
        ids: new Set([...previous.ids].map((id) => renamed.get(id) || id).filter((id) => next.has(id)))
      });
      if (dropped) {
        toast(`${dropped} selected design${dropped === 1 ? ' is' : 's are'} no longer ready and left out of the selection.`);
      }
    } catch (error) {
      if (requestId !== selectionCheckRef.current) return;
      toast.error(getApiErrorMessage(error, 'Could not check the selected designs on other pages again. The send checks them.'));
    }
  };

  /* recheck: false only where the selection was just cleared. */
  const refreshList = ({ recheck = true } = {}) => {
    if (recheck) recheckSelection();
    return listQuery.refetch();
  };

  const rowSelectable = (row) => actionsReady && isReadyRow(row);

  const selectedOrderGroups = useMemo(() => {
    const groups = new Map();
    selectedRows.forEach((row) => {
      const key = orderGroupKey(row);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    });
    return [...groups.values()];
  }, [selectedRows]);

  const resetFilters = () => {
    setFrom(yesterday);
    setTo(yesterday);
    setCategory('all');
    setBranch('');
    setVendor('');
    setStatus('open');
    setSearch('');
    setSortBy('vendor');
  };

  const activeFilters = useMemo(() => {
    const filters = [];
    if (from !== yesterday || to !== yesterday) {
      filters.push({
        key: 'date',
        label: from === to ? `Date: ${formatDate(from)}` : `${formatDate(from)} – ${formatDate(to)}`,
        onRemove: () => {setFrom(yesterday);setTo(yesterday);}
      });
    }
    if (category !== 'all') {
      filters.push({
        key: 'category',
        label: CATEGORY_OPTIONS.find((item) => item.value === category)?.label,
        onRemove: () => setCategory('all')
      });
    }
    if (branch) {
      const showroom = data?.facets?.showrooms?.find((item) => item.code === branch);
      filters.push({ key: 'branch', label: showroom?.name || branch, onRemove: () => setBranch('') });
    }
    if (vendor) filters.push({ key: 'vendor', label: vendor, onRemove: () => setVendor('') });
    if (status !== 'open') {
      filters.push({
        key: 'status',
        label: STATUS_OPTIONS.find((item) => item.value === status)?.label,
        onRemove: () => setStatus('open')
      });
    }
    if (search) filters.push({ key: 'search', label: `Search: ${search}`, onRemove: () => setSearch('') });
    return filters;
  }, [from, to, yesterday, category, branch, vendor, status, search, data?.facets?.showrooms]);

  const showroomOptions = useMemo(() => [
  { value: '', label: 'All showrooms' },
  ...(data?.facets?.showrooms || []).map((item) => ({
    value: item.code,
    label: item.name && item.name !== item.code ? `${item.name} (${item.code})` : item.code
  }))],
  [data?.facets?.showrooms]);

  const vendorOptions = useMemo(() => [
  { value: '', label: 'All vendors' },
  ...(data?.facets?.vendors || []).map((name) => ({ value: name, label: name }))],
  [data?.facets?.vendors]);

  /* Vendor names only (owner request 4-Oct-2026). An account number is added
     only when two accounts read the same, by the rule of the backend's name
     match (vendorNameKeySql: case, spaces and punctuation do not count), so
     the right one can still be chosen. */
  const portalVendorOptions = useMemo(() => {
    const vendors = data?.facets?.portalVendors || [];
    const nameKey = (item) => String(item?.name || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
    const nameCount = new Map();
    vendors.forEach((item) => nameCount.set(nameKey(item), (nameCount.get(nameKey(item)) || 0) + 1));
    return vendors.map((item) => ({
      value: String(item.id),
      label: nameCount.get(nameKey(item)) > 1 ? `${item.name} (#${item.id})` : item.name
    }));
  }, [data?.facets?.portalVendors]);

  const openAction = (items, action) => {
    cancelVendorLoad();
    if (!actionsReady) return;
    if (pendingSend) {
      setActionDrawer({ action: 'send', items: pendingSend.rows });
      setVendorInstructions(pendingSend.payload.vendorInstructions);
      setInternalNote(pendingSend.payload.internalNote || '');
      setActionError('Check the previous send result before starting another action.');
      return;
    }
    const list = Array.isArray(items) ? items : [items];
    if (list.length === 0) return;
    if (action === 'send' && list.some((row) => !isReadyRow(row))) {
      toast.error('Only mapped, ready designs can be sent to the vendor portal.');
      return;
    }
    setVendorInstructions('Please replenish the sold designs listed in this order.');
    setInternalNote('');
    setReason('');
    setNote('');
    setInstructionsError('');
    setReasonError('');
    setActionError('');
    setSendResult(null);
    setActionDrawer({ action, items: list });
  };

  const closeAction = () => {
    if (savingAction) return;
    setActionDrawer(null);
    setSendResult(null);
    setInstructionsError('');
    setReasonError('');
    setActionError('');
  };

  /* Every ready design of the current filters, on all pages (owner,
     18-Oct-2026: one vendor's designs go together, like a catalog order). */
  const selectAllReady = async () => {
    cancelVendorLoad();
    if (!actionsReady) return;
    const requestId = ++allReadyRequestRef.current;
    selectionCheckRef.current += 1;
    setAllReadyLoading(true);
    try {
      const result = await salesApi.whatIsSoldReadyRows(readyRowsArgs);
      if (requestId !== allReadyRequestRef.current) return;
      const next = new Map();
      (result?.rows || []).filter(isReadyRow).forEach((row) => next.set(rowId(row), row));
      const truncated = Boolean(result?.truncated);
      const total = Math.max(Number(result?.total) || 0, next.size);
      setSelected(next);
      setAllReady({ ids: new Set(next.keys()), total, truncated });
      if (next.size === 0) toast.error('No design is ready to send in these filters.');else
      if (truncated) toast(`Selected the first ${formatNumber(next.size, 0)} of ${formatNumber(total, 0)} ready designs.`);
    } catch (error) {
      if (requestId !== allReadyRequestRef.current) return;
      toast.error(getApiErrorMessage(error, 'Could not load the ready designs. Nothing was selected.'));
    } finally {
      if (requestId === allReadyRequestRef.current) setAllReadyLoading(false);
    }
  };

  const clearSelection = () => {
    allReadyRequestRef.current += 1;
    selectionCheckRef.current += 1;
    setAllReadyLoading(false);
    setSelected(new Map());
    setAllReady(null);
  };

  /* A row's Send order brings every ready design of that portal vendor in the
     current filters, so they go in one order per showroom. The server keeps
     that vendor's designs before its row limit; the same filter runs here as
     a safety net. If the list cannot be read, nothing opens and nothing is
     sent. Opening anything else meanwhile cancels it (cancelVendorLoad), and
     the reply never opens over another drawer. */
  const sendVendorOrder = async (row) => {
    if (!actionsReady) return;
    if (pendingSend || !isReadyRow(row)) {
      openAction(row, 'send');
      return;
    }
    const id = rowId(row);
    const requestId = ++vendorSendRequestRef.current;
    setVendorSendRowId(id);
    try {
      const vendorId = Number(row.portalVendorId);
      const result = await salesApi.whatIsSoldReadyRows({ ...readyRowsArgs, portalVendorId: vendorId });
      if (requestId !== vendorSendRequestRef.current || drawerOpenRef.current) return;
      const vendorRows = (result?.rows || []).filter((item) => isReadyRow(item) && Number(item.portalVendorId) === vendorId);
      const ownPieces = new Set(rowPieces(row).map(sourceId));
      const own = vendorRows.find((item) => rowPieces(item).some((piece) => ownPieces.has(sourceId(piece))));
      if (!own && !result?.truncated) {
        toast.error('This design is no longer ready to send. The list has been refreshed.');
        refreshList();
        return;
      }
      /* A cut list may stop before this row: it is still sent, first. */
      openAction(own ? vendorRows : [row, ...vendorRows], 'send');
    } catch (error) {
      if (requestId !== vendorSendRequestRef.current) return;
      toast.error(getApiErrorMessage(error, "Could not load this vendor's ready designs. Nothing was sent."));
    } finally {
      if (requestId === vendorSendRequestRef.current) setVendorSendRowId(null);
    }
  };

  /* Designs the check refused leave this send and the selection; they stay
     in the queue, and the rest is checked again (the drawer's items change). */
  const leaveOutDesigns = (ids) => {
    if (actionDrawer?.action !== 'send' || pendingSend || savingAction) return;
    const out = new Set(ids);
    const left = actionDrawer.items.filter((row) => out.has(rowId(row)));
    if (!left.length) return;
    const remaining = actionDrawer.items.filter((row) => !out.has(rowId(row)));
    const leftPieces = new Set(left.flatMap((row) => rowPieces(row).map(sourceId)));
    setSelected((current) => withoutPieces(current, leftPieces));
    setAllReady((previous) => previous && { ...previous, ids: new Set([...previous.ids].filter((id) => !out.has(id))) });
    setActionError('');
    if (!remaining.length) {
      setActionDrawer(null);
      toast(`Left out ${left.length} design${left.length === 1 ? '' : 's'}. Nothing was sent.`);
      return;
    }
    setActionDrawer({ ...actionDrawer, items: remaining });
  };

  const submitAction = async () => {
    if (!actionDrawer || sendingActionRef.current || sendAwaitsCapacity) return;
    if (actionDrawer.action === 'send' && !pendingSend && tooManyPieces(actionDrawer.items)) {
      setActionError(TOO_MANY_DESIGNS_TEXT);
      return;
    }
    if (actionDrawer.action === 'skipped' && !reason.trim()) {
      setReasonError('Enter a reason for skipping replacement');
      actionFocusRef.current?.focus();
      return;
    }
    if (actionDrawer.action === 'send' && !vendorInstructions.trim()) {
      setInstructionsError('Enter the instruction the vendor will see');
      actionFocusRef.current?.focus();
      return;
    }

    sendingActionRef.current = true;
    setSavingAction(true);
    setActionError('');
    try {
      if (actionDrawer.action === 'send') {
        const identity = pendingSend || {
          key: crypto.randomUUID(), rows: actionDrawer.items.map(savedRow),
          payload: {
            items: sendItemsOf(actionDrawer.items),
            vendorInstructions: vendorInstructions.trim(),
            internalNote: internalNote.trim() || undefined
          }
        };
        try {
          if (!requestSlot) throw new Error('No signed-in actor');
          sessionStorage.setItem(requestSlot, JSON.stringify(identity));
        } catch {
          throw Object.assign(new Error('The send request could not be saved for safe retries. Enable browser storage and try again.'), { code: 'REQUEST_STORAGE_UNAVAILABLE' });
        }
        setPendingSend(identity);
        const result = await salesApi.whatIsSoldSendToVendor(identity.payload, identity.key);
        sessionStorage.removeItem(requestSlot);
        setPendingSend(null);
        setSendResult(result);
        const orderCount = result.orders?.length || 0;
        toast.success(`${orderCount} portal order${orderCount === 1 ? '' : 's'} sent to vendor portal.`);
      } else {
        await salesApi.whatIsSoldAction({
          items: sourceItemsOf(actionDrawer.items),
          action: actionDrawer.action,
          reason: actionDrawer.action === 'skipped' ? reason.trim() : undefined,
          note: note.trim() || undefined
        });
        /* Designs, not the server's piece count: a design's other pieces are never shown. */
        const designs = actionDrawer.items.length;
        toast.success(`${designs} design${designs === 1 ? '' : 's'} updated.`);
        /* Only these designs leave the selection; the rest of it, on any page, stays. */
        const done = new Set(actionDrawer.items.flatMap((row) => rowPieces(row).map(sourceId)));
        const doneIds = new Set(actionDrawer.items.map(rowId));
        setSelected((current) => withoutPieces(current, done));
        setAllReady((previous) => previous && { ...previous, ids: new Set([...previous.ids].filter((id) => !doneIds.has(id))) });
        setActionDrawer(null);
      }
      if (actionDrawer.action === 'send') {
        selectionCheckRef.current += 1;
        setSelected(new Map());
        setAllReady(null);
      }
      refreshList({ recheck: actionDrawer.action !== 'send' });
    } catch (error) {
      const code = error?.response?.data?.code;
      const definiteFailure = error?.response?.status >= 400 && error?.response?.status < 500 && error?.response?.status !== 408 ||
      error?.code === 'REQUEST_STORAGE_UNAVAILABLE';
      if (actionDrawer.action === 'send' && definiteFailure) {
        if (requestSlot) sessionStorage.removeItem(requestSlot);
        setPendingSend(null);
      }
      if (actionDrawer.action === 'send' && definiteFailure && ['STALE_ITEMS', 'INVALID_TRANSITION', 'VENDOR_MAPPING_CHANGED'].includes(code)) {
        /* The drawer stays: with the saved request cleared the check runs
           again and offers to leave out the designs that changed. */
        setActionError('Some designs changed after this list loaded. Nothing was sent. Leave out the designs that cannot be sent, then send again.');
        refreshList();
      } else if (code === 'TOO_MANY_ITEMS') {
        setActionError(TOO_MANY_DESIGNS_TEXT);
      } else if (code === 'STALE_ITEMS') {
        toast.error('Some designs changed after this list loaded. The list has been refreshed.');
        setActionDrawer(null);
        refreshList();
      } else if (code === 'SYNC_NOT_READY') {
        setActionError('The closed-day sales sync is not ready. Refresh after the sync completes.');
        refreshList();
      } else if (code === 'VENDOR_MAPPING_CHANGED') {
        toast.error('The portal recipient changed after this list loaded. Review the refreshed recipient before sending again.');
        setActionDrawer(null);
        refreshList();
      } else if (['ORDER_BLOCKED', 'NOT_READY_TO_SEND', 'VENDOR_MAPPING_REQUIRED', 'PRODUCT_MAPPING_REQUIRED'].includes(code)) {
        const blockedReasons = [...new Set((error?.response?.data?.items || []).
        map((item) => item.blockReason).
        filter(Boolean))];
        setActionError(blockedReasons.length ?
        `Order blocked: ${blockedReasons.join(' ')}` :
        getApiErrorMessage(error, 'One or more pieces are blocked. Close this drawer and resolve the highlighted issue.'));
        refreshList();
      } else {
        const details = error?.response?.data?.details;
        const allowance = details && ['norm', 'stock', 'commitments', 'allowance'].every((key) => Number.isFinite(details[key])) ?
        ` Norm ${details.norm} pcs · Stock ${details.stock} pcs · Incoming ${details.commitments} pcs · Allowance ${details.allowance} pcs.` : '';
        /* A capacity refusal names the sold pieces it applies to, shown by design. */
        const affectedDesigns = itemsByDesign(Array.isArray(details?.items) ? details.items : [], drawerRowByPiece);
        const affected = affectedDesigns.length ?
        ` ${code ? `${code} · ` : ''}Affected design${affectedDesigns.length === 1 ? '' : 's'}: ${affectedDesigns.map((entry) => designLabel(entry.row, entry.items[0])).join('; ')}.` :
        '';
        setActionError(actionDrawer.action === 'send' && !definiteFailure ?
        'The send result could not be confirmed. Check the same request again; it may already have created orders.' :
        `${getApiErrorMessage(error, actionDrawer.action === 'send' ? 'The order was not accepted. Review the reason and try again.' : 'Could not update these designs. Try again.')}${allowance}${affected}`);
      }
    } finally {
      sendingActionRef.current = false;
      setSavingAction(false);
    }
  };

  const openMapping = (row) => {
    cancelVendorLoad();
    if (!actionsReady) return;
    setMappingRow(row);
    setMappingVendorId(row.portalVendorId ?
    String(row.portalVendorId) :
    row.suggestedPortalVendorId ? String(row.suggestedPortalVendorId) : '');
    setMappingError('');
  };

  const closeMapping = () => {
    if (savingMapping) return;
    setMappingRow(null);
    setMappingError('');
  };

  const submitMapping = async () => {
    if (!mappingRow) return;
    if (!mappingVendorId) {
      setMappingError('Select the vendor portal account that owns this design');
      return;
    }
    setSavingMapping(true);
    setMappingError('');
    try {
      await salesApi.whatIsSoldVendorMapping({
        sourceVendorName: mappingRow.vendorName,
        vendorAccountId: Number(mappingVendorId)
      });
      toast.success('Vendor portal account mapped.');
      setMappingRow(null);
      refreshList();
    } catch (error) {
      setMappingError(getApiErrorMessage(error, 'Could not save the vendor mapping. Try again.'));
    } finally {
      setSavingMapping(false);
    }
  };

  const openPortalOrder = (rowOrOrder) => {
    const id = rowOrOrder?.portalOrderId || rowOrOrder?.id;
    if (id) navigate(`/vendors/orders/${id}`);
  };

  const openHistory = async (row) => {
    cancelVendorLoad();
    const requestId = ++historyRequestRef.current;
    setHistoryRow(row);
    setHistory([]);
    setHistoryReady(false);
    setHistoryBusy(true);
    setHistoryError('');
    try {
      const result = await salesApi.whatIsSoldHistory(toSourceItem(row));
      if (requestId !== historyRequestRef.current) return;
      setHistory(result.history || []);
    } catch (error) {
      if (requestId !== historyRequestRef.current) return;
      setHistoryError(getApiErrorMessage(error, 'Could not load action history.'));
    } finally {
      if (requestId === historyRequestRef.current) {
        setHistoryReady(true);
        setHistoryBusy(false);
      }
    }
  };

  const closeHistory = () => {
    historyRequestRef.current += 1;
    setHistoryRow(null);
    setHistoryBusy(false);
  };

  const exportReport = async () => {
    if (!isReady) return;
    setExporting(true);
    try {
      const blob = await salesApi.whatIsSoldExportXlsx({
        from, to, category, branch, vendor, status, q: debouncedSearch, sortBy
      });
      if (!blob || typeof blob.size === 'number' && blob.size === 0) {
        toast.error('There are no eligible pieces to export.');
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `what-is-sold-${from}${from === to ? '' : `-to-${to}`}.xlsx`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      toast.success('Excel report downloaded.');
    } catch (error) {
      toast.error(getApiErrorMessage(error, 'Could not download the Excel report.'));
    } finally {
      setExporting(false);
    }
  };

  const rowActions = (row) => {
    const queueStatus = rowQueueStatus(row);
    const loadingVendor = vendorSendRowId === rowId(row);
    return (
      <>
                {queueStatus === 'ready' &&
        <Button variant="secondary" size="sm" onClick={() => sendVendorOrder(row)}
        loading={loadingVendor} disabled={!actionsReady || !isReadyRow(row)}>
                        {/* Both labels hold the width, so the row never shifts while the vendor's designs load. */}
                        <span className="wis-btn-swap">
                            <span className={loadingVendor ? 'is-hidden' : undefined}>Send order</span>
                            <span className={loadingVendor ? undefined : 'is-hidden'}>Loading…</span>
                        </span>
                    </Button>
        }
                {canChangeVendor(row, queueStatus) && <Button label={

        row.portalVendorId ? 'Change vendor' : 'Map vendor'} variant="secondary" size="sm" onClick={() => openMapping(row)} disabled={!actionsReady} />

        }
                {isPortalTracked(queueStatus) && row.portalOrderId && <Button label="View order" variant="secondary"
        size="sm" onClick={() => openPortalOrder(row)} />


        }
                {['ready', 'blocked'].includes(queueStatus) && <Button label="Skip" variant="ghost"
        size="sm" onClick={() => openAction(row, 'skipped')} disabled={!actionsReady} />


        }
                {['skipped', 'manual_ordered', 'rejected', 'cancelled'].includes(queueStatus) && row.currentEligible !== false && <Button label="Reopen" variant="secondary"
        size="sm" onClick={() => openAction(row, 'pending')} disabled={!actionsReady} />


        }
                <Button label="History" variant="ghost" size="sm" onClick={() => openHistory(row)} />

        
            </>);

  };

  const columns = useMemo(() => [
  {
    key: 'saleDate', header: 'SALE DATE',
    render: (row) => <span className="wis-date" title={formatDate(row.saleDate)}>{formatDate(row.saleDate)}</span>
  },
  { key: 'showroomName', header: 'SHOWROOM', render: (row) => <span title={row.showroomName || row.branchCode}>{row.showroomName || row.branchCode || '-'}</span> },
  {
    key: 'productName', header: 'PRODUCT',
    render: (row) =>
    <span className="wis-cell-stack">
                    <strong title={row.productName}>{row.productName || '-'}</strong>
                    <small>{row.categoryLabel || (row.category === 'pjws' ? 'PJWS Jewellery' : 'Diamond Jewellery')}</small>
                </span>

  },
  { key: 'vendorName', header: 'SALES VENDOR', render: (row) => <span title={row.vendorName}>{row.vendorName || '-'}</span> },
  { key: 'vendorProductCode', header: 'VENDOR PRODUCT CODE', render: (row) => <strong className="wis-code" title={vendorProductCode(row)}>{vendorProductCode(row) || '-'}</strong> },
  {
    key: 'portalRecipient', header: 'PORTAL RECIPIENT',
    render: (row) =>
    <span className="wis-cell-stack">
                    <strong title={row.portalVendorName || row.suggestedPortalVendorName || row.vendorName}>
                        {row.portalVendorName || (
        row.suggestedPortalVendorName ? `Suggested: ${row.suggestedPortalVendorName}` : 'Not mapped')}
                    </strong>
                    <small>{row.portalVendorId ?
        recipientNote(row) || `Source: ${row.vendorName || '-'}` :
        row.suggestedPortalVendorId ?
        'Suggested · Save mapping' :
        `Source: ${row.vendorName || '-'}`}</small>
                </span>

  },
  { key: 'invoiceNo', header: 'INVOICE', render: (row) => <span title={row.invoiceNo}>{row.invoiceNo || '-'}</span> },
  { key: 'tagId', header: 'INTERNAL TAG', render: (row) => <span title="ERP tag — never sent to vendor">{row.tagId || '-'}</span> },
  {
    key: 'age', header: 'AGE (D)', align: 'right',
    render: (row) => <span title={formatMeasurement(row.age, 'd', 0)}>{formatNumber(row.age, 0)}</span>
  },
  {
    key: 'ageInHo', header: 'HO AGE (D)', align: 'right',
    render: (row) => <span title={formatMeasurement(row.ageInHo, 'd', 0)}>{formatNumber(row.ageInHo, 0)}</span>
  },
  {
    key: 'netWeight', header: 'NET WT (G)', align: 'right',
    render: (row) => <span title={formatMeasurement(row.netWeight, 'g')}>{formatNumber(row.netWeight)}</span>
  },
  {
    key: 'grossWeight', header: 'GROSS WT (G)', align: 'right',
    render: (row) => <span title={formatMeasurement(row.grossWeight, 'g')}>{formatNumber(row.grossWeight)}</span>
  },
  {
    key: 'diamondCarat', header: 'DIAMOND (CT)', align: 'right',
    render: (row) => <span title={formatMeasurement(row.diamondCarat, 'ct')}>{formatNumber(row.diamondCarat)}</span>
  },
  {
    key: 'portalOrderNo', header: 'PORTAL ORDER',
    render: (row) =>
    <span className="wis-cell-stack">
                    <strong className="wis-code">{row.portalOrderNo || '-'}</strong>
                    {row.portalOrderNo && portalStatusLabel(row) &&
      <small title={portalStatusLabel(row)}>
                            {portalStatusLabel(row)}{portalStatusAt(row) ? ` · ${formatDateTime(portalStatusAt(row))}` : ''}
                        </small>
      }
                    {row.portalOrderNo && row.portalDispatchReference &&
      <small title={`Dispatch reference ${row.portalDispatchReference}`}>Ref {row.portalDispatchReference}</small>
      }
                </span>

  },
  {
    key: 'status', header: 'STATUS',
    render: (row) => {
      const queueStatus = rowQueueStatus(row);
      return (
        <span className="wis-cell-stack wis-cell-stack--status">
                        <span className={`wis-status wis-status--${queueStatus}`} title={statusLabel(queueStatus)}>
                            {statusLabel(queueStatus)}
                        </span>
                        {row.attention &&
          <small className="wis-attention-note" title={row.attentionReason || 'Needs attention'}>
                                Attention: {row.attentionReason || 'Needs review'}
                            </small>
          }
                        {queueStatus === 'blocked' && row.blockReason && <small title={row.blockReason}>{row.blockReason}</small>}
                    </span>);

    }
  }],
  []);

  const mobileCard = (row) => {
    const queueStatus = rowQueueStatus(row);
    return {
      title: row.productName || '-',
      className: `wis-mobile-card wis-mobile-card--${queueStatus}`,
      meta: `${vendorProductCode(row) || 'No vendor product code'} · ${row.showroomName || row.branchCode || '-'}`,
      fields: [
      {
        key: 'status', label: 'STATUS',
        value: <span className={`wis-status wis-status--${queueStatus}`}>{statusLabel(queueStatus)}</span>
      },
      ...(row.attention ? [{ key: 'attention', label: 'ATTENTION', value: row.attentionReason || 'Needs review' }] : []),
      { key: 'salesVendor', label: 'SALES VENDOR', value: row.vendorName || '-' },
      {
        key: 'recipient', label: 'PORTAL RECIPIENT',
        value: row.portalVendorName ?
        `${row.portalVendorName}${recipientNote(row) ? ` · ${recipientNote(row)}` : ''}` :
        row.suggestedPortalVendorName ?
        `Suggested: ${row.suggestedPortalVendorName} · Save mapping` :
        'Not mapped'
      },
      ...(queueStatus === 'blocked' ? [{ key: 'blockReason', label: 'BLOCKED BY', value: row.blockReason || 'Vendor or product mapping is incomplete' }] : []),
      ...(row.portalOrderNo ? [{
        key: 'order', label: 'PORTAL ORDER',
        value: `${row.portalOrderNo}${portalStatusLabel(row) ? ` · ${portalStatusLabel(row)}` : ''}`
      }] : []),
      { key: 'vendorTag', label: 'VENDOR TAG ID', value: vendorProductCode(row) || '-' },
      { key: 'internalTag', label: 'INTERNAL TAG', value: row.tagId || '-' },
      { key: 'sale', label: 'SALE', value: `${formatDate(row.saleDate)} · Invoice ${row.invoiceNo || '-'}` },
      {
        key: 'age', label: 'AGE (D)',
        value: <span title={formatMeasurement(row.age, 'd', 0)}>{formatNumber(row.age, 0)}</span>
      },
      {
        key: 'ageInHo', label: 'HO AGE (D)',
        value: <span title={formatMeasurement(row.ageInHo, 'd', 0)}>{formatNumber(row.ageInHo, 0)}</span>
      },
      ...pieceMeasureFields(row)]

    };
  };

  const summaryItems = [
  {
    key: 'eligible', label: 'Eligible', value: data ? summary.eligible ?? 0 : null,
    accent: 'indigo', icon: <IconTags size={16} />, sub: 'Rule-matched designs'
  },
  {
    key: 'ready', label: 'Ready', value: data ? summary.ready ?? summary.pending ?? 0 : null,
    accent: 'emerald', icon: <IconSend size={16} />, sub: 'Mapped and orderable'
  },
  {
    key: 'blocked', label: 'Blocked', value: data ? summary.blocked ?? 0 : null,
    accent: 'rose', icon: <IconShield size={16} />, sub: 'Recipient, branch or specs'
  },
  {
    key: 'sent', label: 'Sent', value: data ? summary.sent ?? summary.ordered ?? 0 : null,
    accent: 'indigo', icon: <IconCheckCircle size={16} />, sub: 'Designs sent to the portal'
  },
  {
    key: 'attention', label: 'Attention', value: data ? summary.attention ?? 0 : null,
    accent: summary.attention > 0 ? 'rose' : 'teal', icon: <IconReturn size={16} />,
    sub: 'Rejected or returned'
  }];


  const readyCount = Number(summary.ready ?? summary.pending) || 0;
  /* Offered where the status filter shows ready designs. */
  const showSelectAllReady = readyCount > 0 && ['open', 'ready', 'all'].includes(status);
  const allReadySelected = Boolean(allReady?.ids.size) && [...allReady.ids].every((id) => selected.has(id));

  const bulkActions = [
  {
    key: 'send',
    label: selectedOrderGroups.length > 1 ? `Send ${selectedOrderGroups.length} orders` : 'Send portal order',
    variant: 'primary',
    icon: <IconSend size={13} />,
    disabled: !actionsReady || selectedRows.length === 0,
    onClick: () => openAction(selectedRows, 'send')
  }];


  const drawerOrderGroups = useMemo(() => {
    if (actionDrawer?.action !== 'send') return [];
    const groups = new Map();
    actionDrawer.items.forEach((row) => {
      const key = orderGroupKey(row);
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          portalVendorId: row.portalVendorId,
          portalVendorName: row.portalVendorName,
          branchCode: row.branchCode,
          showroomName: row.showroomName || row.branchCode,
          lines: []
        });
      }
      /* One line per design, quantity 1, as the vendor receives it. */
      groups.get(key).lines.push({
        key: rowId(row),
        productName: row.productName,
        productCode: vendorProductCode(row),
        categoryLabel: row.categoryLabel || (row.category === 'pjws' ? 'PJWS Jewellery' : 'Diamond Jewellery'),
        category: row.category,
        diamondCarat: row.diamondCarat,
        quantity: 1
      });
    });
    return [...groups.values()];
  }, [actionDrawer]);

  const queueActions = null;


  return (
    <Surface className="wis-page" themeControl={false}>
            <PageHeader
              title="What Is Sold"
              subtitle="Send eligible sold designs to the mapped vendor portal for next-day replenishment."
              primary={
                <Button label="Export Excel" variant="secondary" size="sm"
                  onClick={exportReport} disabled={!isReady || !pagination.total || exporting} />
              }
              secondary={
                <Button label="Refresh" variant="ghost" size="sm" onClick={() => refreshList()} disabled={listQuery.isFetching} />
              }
            />
            <section className="wis-command" aria-label="Replacement eligibility">
                <div className="wis-command__head">
                    <div className="wis-command__title">
                        <span>ELIGIBILITY</span>
                        <strong>Replacement window</strong>
                    </div>
                    <div className="wis-command__rules" aria-label="Eligibility rules">
                        <span className="wis-rule">
                            <strong>Diamond</strong>
                            <span>Age + HO Age 0–90 days</span>
                        </span>
                        <span className="wis-rule">
                            <strong>PJWS / Antique</strong>
                            <span>Age + HO Age 0–120 days</span>
                        </span>
                        <span className="wis-command__note">Both age checks must pass.</span>
                    </div>
                </div>
            </section>

            <Tools
        search={search}
        onSearch={setSearch}
        searchLabel="Search"
        searchPlaceholder="Product, vendor code, portal order or invoice"
        sort={sortBy}
        onSort={setSortBy}
        sortOptions={SORT_OPTIONS}
        filters={[
        {
          type: 'date',
          key: 'from',
          label: 'FROM',
          value: from,
          max: to || yesterday,
          onChange: (value) => value && setFrom(value)
        },
        {
          type: 'date',
          key: 'to',
          label: 'TO',
          value: to,
          min: from,
          max: yesterday,
          onChange: (value) => value && setTo(value)
        },
        {
          key: 'category',
          label: 'CATEGORY',
          value: category,
          options: CATEGORY_OPTIONS,
          onChange: setCategory
        },
        {
          key: 'status',
          label: 'STATUS',
          value: status,
          options: STATUS_OPTIONS,
          onChange: setStatus
        },
        {
          key: 'branch',
          label: 'SHOWROOM',
          value: branch,
          options: showroomOptions,
          onChange: setBranch
        },
        {
          key: 'vendor',
          label: 'VENDOR',
          value: vendor,
          options: vendorOptions,
          onChange: setVendor
        }]
        } />


            <ResponsiveGrid mobile={2} tablet={3} desktop={4} className="wis-summary" aria-label="Queue summary">
                {summaryItems.map((item) =>
        <Stat
          key={item.key}
          label={item.label}
          caption={item.sub}
          value={summaryFailed ? null : item.value == null ?
          <span className="wis-summary__skeleton" aria-hidden /> :
          <span title={Number(item.value).toLocaleString('en-IN')}>{formatCompactCount(item.value)}</span>}
          missing={summaryFailed ? 'Unavailable' : undefined} />
        )}
            </ResponsiveGrid>

            <div className="wis-results">
                <Section
          id="wis-replacement-queue"
          toggleRef={stablePageFocusRef}
          title="Daily Replacement Orders"
          sub={data ?
          `${formatNumber(pagination.total, 0)} design${pagination.total === 1 ? '' : 's'} in current filters` :
          listQuery.error ? 'Count unavailable' : 'Loading sold pieces…'}
          right={
          <div className="wis-queue-actions">
                            {listQuery.isFetching && data && <span className="wis-refreshing" role="status">Refreshing…</span>}
                            {queueActions}
                        </div>
          }>
          
                    {data &&
          <div className={`wis-freshness ${isReady ? 'is-ready' : 'is-warning'} ${listQuery.backgroundError ? 'is-error' : ''}`} role="status" aria-live="polite">
                            <span className="wis-freshness__indicator" aria-hidden />
                            <strong>{listQuery.backgroundError ? 'Refresh failed — showing last result' : isReady ? 'Sales sync ready' : 'Closed-day sync not ready'}</strong>
                            <span className="wis-freshness__detail">
                                {freshness.selectedThrough ? `Selected through ${formatDate(freshness.selectedThrough)}` : 'Waiting for sync status'}
                                {freshness.lastSuccessfulSyncAt ? ` · Last sync ${formatDateTime(freshness.lastSuccessfulSyncAt)}` : ''}
                                {!isReady && freshness.missingMonths?.length ?
              ` · Missing ${freshness.missingMonths.map((item) => item.monthKey).join(', ')}` :
              ''}
                            </span>
                            {(data.dataQuality?.invalidAgeCount || 0) > 0 &&
            <span className="wis-freshness__quality">
                                    {formatNumber(data.dataQuality.invalidAgeCount, 0)} invalid-age record{data.dataQuality.invalidAgeCount === 1 ? '' : 's'} excluded
                                </span>
            }
                        </div>
          }

                    {firstLoad ? <SkeletonRows count={5} /> : null}
                    {listQuery.error && !data ? (
                      <Banner tone="danger" title="Could not load eligible sold pieces." action={<Button label="Retry" variant="ghost" onClick={() => refreshList()} />} />
                    ) : null}
                    {!firstLoad && !listQuery.error && !rows.length ? (
                      <EmptyState
                        title={status === 'open' ? 'Open queue is clear' : 'No replacements match these filters'}
                        body={status === 'open'
                          ? 'There are no ready or blocked designs for the selected closed dates.'
                          : 'Choose another status or clear filters to review the queue.'}
                        action={<Button label="Reset filters" variant="secondary" size="sm" onClick={resetFilters} />}
                      />
                    ) : null}
                    {rows.length > 0 ? (
                      <>
                        <div className="wis-select-all" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                          <label className="ax-check ax-check-inline">
                            <span className="ax-check-box">
                              <input
                                type="checkbox"
                                checked={rows.some(rowSelectable) && rows.filter(rowSelectable).every((row) => selected.has(rowId(row)))}
                                onChange={(event) => {
                                  const next = new Map(selected);
                                  if (event.target.checked) {
                                    rows.filter(rowSelectable).forEach((row) => next.set(rowId(row), row));
                                  } else {
                                    rows.filter(rowSelectable).forEach((row) => next.delete(rowId(row)));
                                  }
                                  setSelected(next);
                                }}
                              />
                              <span className="ax-check-mark" aria-hidden="true">✓</span>
                            </span>
                            <span className="ax-check-text">Select ready on this page</span>
                          </label>
                          {showSelectAllReady ? (
                            <label className="ax-check ax-check-inline" aria-busy={allReadyLoading || undefined}>
                              <span className="ax-check-box">
                                <input
                                  type="checkbox"
                                  checked={allReadySelected}
                                  disabled={!actionsReady || allReadyLoading}
                                  onChange={(event) => {
                                    if (event.target.checked) selectAllReady();else clearSelection();
                                  }}
                                />
                                <span className="ax-check-mark" aria-hidden="true">✓</span>
                              </span>
                              <span className="ax-check-text">Select all ready ({formatNumber(readyCount, 0)})</span>
                            </label>
                          ) : null}
                        </div>
                        <RecordList
                          openId={openRowId}
                          onOpenChange={(next) => setOpenRowId(next)}
                          items={rows.map((row) => {
                            const id = rowId(row);
                            const card = mobileCard(row);
                            const selectable = rowSelectable(row);
                            return {
                              id,
                              selected: selected.has(id),
                              title: card.title,
                              meta: card.meta,
                              figure: statusLabel(rowQueueStatus(row)),
                              facts: (card.fields || []).map((f) => ({ k: f.label, v: f.value })),
                              /* Up to 5 photos of the piece; the vendor sees them on the order (owner request 4-Oct-2026). */
                              detail: openRowId === id ? <WhatIsSoldPhotos piece={row} canEdit={canApproveVendorOrders(user)} /> : null,
                              actions: (
                                <>
                                  {selectable ? (
                                    <label className="ax-check ax-check-inline">
                                      <span className="ax-check-box">
                                        <input
                                          type="checkbox"
                                          checked={selected.has(id)}
                                          onChange={(event) => {
                                            const next = new Map(selected);
                                            if (event.target.checked) next.set(id, row); else next.delete(id);
                                            setSelected(next);
                                          }}
                                        />
                                        <span className="ax-check-mark" aria-hidden="true">✓</span>
                                      </span>
                                      <span className="ax-check-text">Select</span>
                                    </label>
                                  ) : null}
                                  {rowActions(row)}
                                </>
                              ),
                            };
                          })}
                        />
                        <Pager
                          page={data ? pagination.page : page}
                          pages={data ? pagination.pages : 0}
                          records={data ? pagination.total : 0}
                          recordLabel="Designs"
                          onGo={setPage}
                        />
                      </>
                    ) : null}
          
                </Section>
            </div>

            <AxBulkBar
        selected={selectedRows}
        totalAvailable={pagination.total}
        actions={bulkActions}
        onClear={clearSelection}>

                <span className="wis-bulk-vendor">
                    {selectedRows.length} design{selectedRows.length === 1 ? '' : 's'} → {selectedOrderGroups.length} portal order{selectedOrderGroups.length === 1 ? '' : 's'}
                    {allReadySelected && allReady.truncated ?
          ` · first ${formatNumber(allReady.ids.size, 0)} of ${formatNumber(allReady.total, 0)} ready` :
          ''}
                </span>
            </AxBulkBar>

            <FormDrawer
        open={!!actionDrawer}
        title={!actionDrawer ?
        'Update Replacement' :
        sendResult ?
        'Portal Orders Sent' :
        actionDrawer.action === 'send' ?
        `Send ${drawerOrderGroups.length} Portal Order${drawerOrderGroups.length === 1 ? '' : 's'}` :
        actionLabel(actionDrawer.action, actionDrawer.items.length)}
        sub={actionDrawer ?
        `${actionDrawer.items.length} design${actionDrawer.items.length === 1 ? '' : 's'}${actionDrawer.action === 'send' ? ` · ${drawerOrderGroups.length} vendor and showroom group${drawerOrderGroups.length === 1 ? '' : 's'}` : ''}` :
        ''}
        onClose={closeAction}
        width="var(--drawer-w-responsive)"
        initialFocusRef={actionFocusRef}
        fallbackFocusRef={stablePageFocusRef}
        footer={actionDrawer && (sendResult ?
        <div className="wis-drawer-actions">
                        <Button label="Close confirmation" variant="primary" onClick={closeAction} />
                    </div> :

        <div className="wis-drawer-actions">
                        <Button label="Cancel" variant="ghost" onClick={closeAction} disabled={savingAction} />
                        <Button aria-label={actionDrawer.action === 'send' && pendingSend ? 'Check result of send' : undefined} label={actionDrawer.action === 'send' ? pendingSend ? 'Check result' : `Create & Send ${drawerOrderGroups.length} Order${drawerOrderGroups.length === 1 ? '' : 's'}` : actionLabel(actionDrawer.action, actionDrawer.items.length)} variant="primary"




          onClick={submitAction} disabled={sendAwaitsCapacity || savingAction} />





          
                    </div>)
        }>
        
                {actionDrawer && (sendResult ?
        <div className="wis-send-success" role="status" aria-live="polite">
                        <div className="wis-send-success__head">
                            <IconCheckCircle size={20} />
                            <div>
                                <strong>{sendResult.orders?.length || 0} portal order{sendResult.orders?.length === 1 ? '' : 's'} sent to vendor portal</strong>
                                <span>The vendor can now review and confirm each order in the portal.</span>
                            </div>
                        </div>
                        <div className="wis-send-success__orders">
                            {(sendResult.orders || []).map((order) =>
            <div className="wis-confirmed-order" key={order.id || order.orderNo}>
                                    <div>
                                        <strong>{order.orderNo || `Order #${order.id}`}</strong>
                                        <span>{order.vendorName || 'Portal vendor'} · {statusLabel(portalQueueStatus(order.status))}</span>
                                    </div>
                                    <Button label="View order" variant="secondary" size="sm" onClick={() => openPortalOrder(order)} />

              
                                </div>
            )}
                        </div>
                    </div> :

        <form className="wis-action-form" onSubmit={(event) => {event.preventDefault();submitAction();}} noValidate>
                        <div className="wis-action-summary">
                            <span>{actionDrawer.action === 'send' ? 'VENDOR PORTAL' : 'INTERNAL WORKFLOW'}</span>
                            <strong>{actionDrawer.items.length} design{actionDrawer.items.length === 1 ? '' : 's'}</strong>
                            <small>{actionDrawer.action === 'send' ?
              `${drawerOrderGroups.length} order${drawerOrderGroups.length === 1 ? '' : 's'} will be created by vendor and destination showroom` :
              `Internal tag ${actionDrawer.items[0]?.tagId || '-'}`}</small>
                        </div>
                        {actionDrawer.action === 'send' &&
          <>
                                <div className="wis-portal-boundary">
                                    <IconShield size={16} />
                                    <div>
                                        <strong>Vendor-facing preview</strong>
                                        <span>Only product, Vendor Product Code, category, quantity, diamond carat, destination and the instruction below are sent. Gross and net weight are not sent. Internal Tag, invoice, age and internal note stay inside Sunaar.</span>
                                    </div>
                                </div>
                                {!pendingSend &&
            <SendCheckNotice
              preview={capacityPreview}
              rowByPiece={drawerRowByPiece}
              onRetry={() => runCapacityPreview(actionDrawer.items)}
              onLeaveOut={leaveOutDesigns}
              retryDisabled={savingAction || capacityPreview.status === 'loading'} />

            }
                                <div className="wis-order-groups">
                                    {drawerOrderGroups.map((group) =>
              <fieldset className="wis-order-group" key={group.key}>
                                            <legend>{group.portalVendorName || 'Portal vendor'}</legend>
                                            <div className="wis-order-group__destination">
                                                <span>DESTINATION</span>
                                                <strong>{group.showroomName || group.branchCode || '-'}</strong>
                                                <small>{group.lines.length} design{group.lines.length === 1 ? '' : 's'}</small>
                                            </div>
                                            <div className="wis-order-lines" role="list" aria-label={`Order lines for ${group.portalVendorName || 'vendor'}`}>
                                                {group.lines.map((line) => {
                    const check = pendingSend ? null : capacityByDesign.get(line.key);
                    const checking = !pendingSend && ['idle', 'loading'].includes(capacityPreview.status);
                    return (
                      <div className="wis-order-line" role="listitem" key={line.key}>
                          <div className="wis-order-line__item">
                              <strong title={line.productName}>{line.productName || '-'}</strong>
                              <span className="wis-code">{line.productCode || 'No vendor product code'}</span>
                              <div className="wis-order-line__specs wis-order-line__specs--vendor">
                                  {vendorLineSpecs(line).map((spec) =>
                            <span key={spec.label} className={spec.wide ? 'wis-order-line__spec--wide' : undefined}
                            title={spec.wide ? `${spec.label} ${spec.value}` : undefined}>{spec.label} <strong>{spec.value}</strong></span>
                            )}
                              </div>
                              {check && !check.ready &&
                          <span className="wis-form-error">Cannot be sent. See why above.</span>
                          }
                          </div>
                          <NormFacts check={check} checking={checking} />
                      </div>);

                  })}
                                            </div>
                                        </fieldset>
              )}
                                </div>
                                <TextField multiline
              inputRef={actionFocusRef}
              label="VENDOR INSTRUCTIONS"
              value={vendorInstructions}
              onChange={(value) => {setVendorInstructions(value);setInstructionsError('');}}
              error={instructionsError}
              help="Visible to the vendor in the portal"
              placeholder="Tell the vendor what to replenish"
              required
              disabled={savingAction || Boolean(pendingSend)}
              autoFocus />
            
                                <TextField multiline
              label="INTERNAL NOTE"
              value={internalNote}
              onChange={setInternalNote}
              help="Staff-only; never shown in the vendor portal"
              placeholder="Optional internal follow-up"
              disabled={savingAction || Boolean(pendingSend)} />
            
                            </>
          }
                        {actionDrawer.action === 'skipped' &&
          <TextField multiline
            inputRef={actionFocusRef}
            label="SKIP REASON"
            value={reason}
            onChange={(value) => {setReason(value);setReasonError('');}}
            error={reasonError}
            placeholder="Why should these pieces not be reordered?"
            required
            disabled={savingAction}
            autoFocus />

          }
                        {actionDrawer.action !== 'send' &&
          <TextField multiline
            inputRef={actionDrawer.action === 'pending' ? actionFocusRef : undefined}
            label="INTERNAL NOTE"
            value={note}
            onChange={setNote}
            help="Staff-only; never shown in the vendor portal"
            placeholder="Optional internal follow-up"
            disabled={savingAction} />

          }
                        {actionError &&
          <p className="wis-form-error" role="alert">{actionError}</p>
          }
                    </form>)
        }
            </FormDrawer>

            <FormDrawer
        open={!!mappingRow}
        title={mappingRow?.portalVendorId ? 'Change Vendor Mapping' : 'Map Vendor Portal Account'}
        sub={mappingRow ? `Source vendor: ${mappingRow.vendorName || 'Not available'}` : ''}
        onClose={closeMapping}
        width="var(--drawer-w-responsive)"
        fallbackFocusRef={stablePageFocusRef}
        footer={mappingRow &&
        <div className="wis-drawer-actions">
                        <Button label="Cancel" variant="ghost" onClick={closeMapping} disabled={savingMapping} />
                        <Button label="Save vendor mapping" variant="primary"




          onClick={submitMapping} disabled={!mappingVendorId || portalVendorOptions.length === 0 || !mappingRow.vendorName || savingMapping} />


          
                    </div>
        }>
        
                {mappingRow &&
        <form className="wis-action-form" onSubmit={(event) => {event.preventDefault();submitMapping();}} noValidate>
                        <div className="wis-action-summary">
                            <span>SOURCE SALES RECORD</span>
                            <strong>{mappingRow.vendorName || 'Vendor name not available'}</strong>
                            <small>{mappingRow.productName || '-'} · Vendor Product Code {vendorProductCode(mappingRow) || '-'}</small>
                        </div>
                        <div className="wis-portal-boundary">
                            <IconShield size={16} />
                            <div>
                                <strong>This mapping controls the portal recipient</strong>
                                <span>Future sold pieces with this source vendor name will use the selected active vendor account. Saving a vendor mapping does not send an order.</span>
                            </div>
                        </div>
                        {mappingRow.mappingSource === 'exact_name' &&
          <div className="wis-block-reason">
                                <span>MATCHED BY NAME</span>
                                <strong>{mappingRow.portalVendorName || 'Portal vendor'}</strong>
                                <small>This vendor's pieces go to the one active portal account of the same name, without a saved mapping. To send them elsewhere, choose another account and save.</small>
                            </div>
          }
                        {mappingRow.suggestedPortalVendorId && !mappingRow.portalVendorId &&
          <div className="wis-block-reason">
                                <span>EXACT-NAME SUGGESTION</span>
                                <strong>{mappingRow.suggestedPortalVendorName || 'Portal vendor'}</strong>
                                <small>Review this suggestion and choose Save vendor mapping. The piece stays blocked until the mapping is explicitly saved.</small>
                            </div>
          }
                        <SelectField
            label="PORTAL VENDOR ACCOUNT"
            value={mappingVendorId}
            onChange={(value) => {setMappingVendorId(value);setMappingError('');}}
            options={portalVendorOptions}
            placeholder="Select active vendor account"



            disabled={savingMapping}
            help="The portal recipient is shown by name" />
          
                        {portalVendorOptions.length === 0 &&
          <p className="wis-form-error" role="alert">No active vendor portal accounts are available.</p>
          }
                        {mappingRow.blockReason &&
          <div className="wis-block-reason">
                                <span>CURRENT BLOCK</span>
                                <strong>{mappingRow.blockReason}</strong>
                                <small>A missing Vendor Product Code, product name, required weight, or Diamond carat can keep this piece blocked after the account is mapped.</small>
                            </div>
          }
                        {mappingError && <p className="wis-form-error" role="alert">{mappingError}</p>}
                    </form>
        }
            </FormDrawer>

            <FormDrawer
        open={!!historyRow}
        title="Replacement History"
        sub={historyRow ? `${historyRow.productName || 'Sold piece'} · Internal tag ${historyRow.tagId || '-'}` : ''}
        onClose={closeHistory}
        width="var(--drawer-w-responsive)"
        fallbackFocusRef={stablePageFocusRef}
        footer={<Button label="Close history" variant="secondary" onClick={closeHistory} />}>
        
                <div className="wis-history-region" aria-busy={historyBusy || undefined}>
                    {!historyReady ? <SkeletonRows count={5} /> : null}
                    {historyReady && historyError ? (
                        <Banner
                            tone="danger"
                            title="Could not load action history"
                            body={historyError}
                            action={<Button label="Try again" variant="secondary" size="sm" onClick={() => openHistory(historyRow)} />}
                        />
                    ) : null}
                    {historyReady && !historyError && history.length === 0 ? (
                        <EmptyState
                            title="No actions recorded yet"
                            body="This piece is still in its initial ready or blocked state."
                        />
                    ) : null}
                    {historyReady && !historyError && history.length > 0 ? (
                        <ol className="wis-history-list">
                            {history.map((entry) => {
                                const entryStatus = entry.queueStatus || (
                                    entry.status === 'ordered' ? 'manual_ordered' : entry.status);
                                const entryLabel = entry.status === 'ordered' && !entry.portalOrderId ?
                                    'Manual Order Recorded' :
                                    statusLabel(entryStatus);
                                return (
                                    <li key={entry.id || `${entry.batchId}-${entry.actedAt}`}>
                                        <div className="wis-history-list__head">
                                            <span className={`wis-status wis-status--${entryStatus}`}>{entryLabel}</span>
                                            <time dateTime={entry.actedAt}>{formatDateTime(entry.actedAt)}</time>
                                        </div>
                                        <strong>{entry.actorName || 'System user'}</strong>
                                        {entry.portalOrderNo &&
                                            <div className="wis-history-order">
                                                <span>
                                                    Portal order <strong>{entry.portalOrderNo}</strong>
                                                    {entry.portalOrderStatusLabel ?
                                                        ` · ${entry.portalOrderStatusLabel}` :
                                                        entry.portalOrderStatus ? ` · ${statusLabel(portalQueueStatus(entry.portalOrderStatus))}` : ''}
                                                </span>
                                                {entry.portalVendorName && <small>{entry.portalVendorName}</small>}
                                                {entry.portalOrderId && <Button label="View order" variant="secondary"
                                                    size="sm" onClick={() => openPortalOrder(entry)} />
                                                }
                                            </div>
                                        }
                                        {entry.orderReference && !entry.portalOrderNo && <span>Manual reference: {entry.orderReference}</span>}
                                        {entry.vendorInstructions && <span>Vendor instructions: {entry.vendorInstructions}</span>}
                                        {entry.portalDispatchReference &&
                                            <span>
                                                Dispatch reference: {entry.portalDispatchReference}
                                                {entry.portalDispatchedAt ? ` · dispatched ${formatDateTime(entry.portalDispatchedAt)}` : ''}
                                            </span>
                                        }
                                        {entry.vendorRemarks && <span>Vendor reply: {entry.vendorRemarks}</span>}
                                        {entry.reason && <span>Skip reason: {entry.reason}</span>}
                                        {entry.note && <span>Internal note: {entry.note}</span>}
                                    </li>
                                );
                            })}
                        </ol>
                    ) : null}
                </div>
            </FormDrawer>
        </Surface>);

};

export default WhatIsSold;