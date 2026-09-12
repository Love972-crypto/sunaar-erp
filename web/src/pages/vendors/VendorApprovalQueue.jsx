/* ───────────────────────────────────────────────────────────────────────
   Vendor Approval Queue — staff queue of products awaiting approval.
   Page: /vendors/approval-queue. THE action page of the vendor module.

   .vnx redesign (vendors-pages.css):
     - KPI strip (Pending / Today / Avg wait / Top vendor) — shared KpiCard
     - Toolbar (AppSearchBar + filters + sort + reload + CSV)
     - SectionCard queue: card per product with photo thumb, vendor line,
       category chip (canonical palette), inline Approve / Reject / Delete
       (delete = admin/super_admin only) + keyboard shortcuts A / R / D
     - <BulkActionBar/> when ≥1 selected; ConfirmWithReasonDialog flows
     - ONE BrandLoader on first load; silent refetches dim the list

   Live updates: subscribes to product.submitted, product.bulk.submitted
   (queue grows) and product.approved / .rejected / .deleted_by_staff
   (concurrent staff actions reflect on screen). 100% of the original
   handlers, payloads and role gates are preserved.
   ─────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactN, fullN } from '../../utils/numberFormat.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import {
    CATEGORY_OPTIONS,
    catLabel,
} from '../../constants/categories.js';

import {
    AppButton, AppSearchBar, BrandLoader, BulkActionBar,
    AppPagination, EntityFilterPopover, EntityToolbar, KpiCard, SectionCard,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import ProductActivityTimeline from '../../components/vendor/ProductActivityTimeline.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import {
    IconBox, IconCheck, IconChevD, IconClock, IconDownload,
    IconRotate, IconShield, IconTrash, IconX,
} from '../../components/ui/Icons.jsx';

import '../../styles/vendors-pages.css';

/* ─── Constants ─────────────────────────────────────────────────────── */

const APPROVAL_ROLES_FE = ['super_admin', 'admin', 'inventory'];
const DELETE_ROLES_FE = ['super_admin', 'admin'];

const SORT_OPTIONS = [
    { value: 'oldest',  label: 'Oldest first (FIFO)' },
    { value: 'newest',  label: 'Newest first' },
    { value: 'vendor',  label: 'Vendor name' },
    { value: 'pieces',  label: 'Pieces (most first)' },
];

const REJECT_PRESETS = [
    'Photos are blurry or mis-cropped — please re-upload.',
    'Weight / specs look inconsistent with the photos.',
    'Vendor tag ID is incorrect or duplicated.',
    'Pricing is outside the agreed band.',
];
const DELETE_PRESETS = [
    'Duplicate submission — vendor already submitted this product.',
    'Product not aligned with our catalog policy.',
    'Vendor requested withdrawal off-platform.',
];

/* ─── Helpers ───────────────────────────────────────────────────────── */

const fmtRelative = (iso) => {
    if (!iso) return '';
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return '';
    const diff = Math.max(0, Date.now() - then);
    const sec = Math.floor(diff / 1000);
    if (sec < 45) return 'just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.floor(hr / 24);
    if (day < 30) return `${day}d ago`;
    const mo = Math.floor(day / 30);
    return `${mo}mo ago`;
};

const fmtWaitDuration = (ms) => {
    if (!Number.isFinite(ms) || ms <= 0) return '—';
    const hr = ms / 3_600_000;
    if (hr < 1) return `${Math.max(1, Math.round(ms / 60_000))}m`;
    if (hr < 48) return `${hr.toFixed(1)}h`;
    return `${(hr / 24).toFixed(1)}d`;
};

const isTodayYMD = (iso) => {
    if (!iso) return false;
    const d = new Date(iso);
    const n = new Date();
    return d.getFullYear() === n.getFullYear()
        && d.getMonth() === n.getMonth()
        && d.getDate() === n.getDate();
};

const createBulkOperationId = () => globalThis.crypto?.randomUUID?.() || null;

/* Compute summary KPIs from the rows we currently know about. When the
   queue spans multiple pages this only reflects the visible page — KPIs
   are deliberately marked "(this page)" so the user understands. The
   Pending tile uses `total` (which is full-queue accurate). */
const computeKpis = (rows, total) => {
    const now = Date.now();
    let today = 0;
    let waitSum = 0;
    let waitCount = 0;
    const byVendor = new Map();
    for (const r of rows) {
        if (isTodayYMD(r.submitted_at)) today += 1;
        if (r.submitted_at) {
            const ms = now - new Date(r.submitted_at).getTime();
            if (Number.isFinite(ms) && ms > 0) {
                waitSum += ms;
                waitCount += 1;
            }
        }
        const v = r.vendor_name || '—';
        byVendor.set(v, (byVendor.get(v) || 0) + 1);
    }
    let topVendor = null;
    let topCount = 0;
    for (const [v, c] of byVendor) {
        if (c > topCount) { topVendor = v; topCount = c; }
    }
    return {
        pending: total,
        today,
        avgWaitMs: waitCount ? waitSum / waitCount : 0,
        topVendor,
        topCount,
    };
};

/* ─── Approval card ─────────────────────────────────────────────────── */

const ApprovalCard = ({
    row, isOpen, onToggle, isSelected, onSelect,
    selectionDisabled,
    canDelete, busyAction, lastReason, actionDisabled,
    onApprove, onReject, onDelete, onOpenTimeline,
    onOpenPhoto,
}) => {
    const cardRef = useRef(null);
    /* Permission comes from the SERVER, per row. `canDelete` (the actor's role)
       is only a coarse pre-check so the control is hidden entirely for roles
       that can never delete; whether THIS product may be deleted is
       `row.can_delete`, which listAllVendorProducts already returns together
       with `delete_blocked_reason` (active order, already deleted, unknown
       status, stale order count). Never infer it from row presence or role. */
    const rowDeletable = row.can_delete === true;
    const deleteBlockedReason = row.delete_blocked_reason
        || (row.can_delete === undefined
            ? 'Delete availability is unavailable. Refresh the queue.'
            : 'This product cannot be deleted.');

    /* Keyboard shortcuts when the card is focused: A=approve, R=reject,
       D=delete. Skip when typing into an input/textarea. */
    const handleKey = (e) => {
        if (busyAction || actionDisabled) return;
        const target = e.target;
        const tag = (target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const k = (e.key || '').toLowerCase();
        if (k === 'a') { e.preventDefault(); onApprove(); }
        else if (k === 'r') { e.preventDefault(); onReject(); }
        else if (k === 'd' && canDelete && rowDeletable) { e.preventDefault(); onDelete(); }
    };

    const submittedRel = fmtRelative(row.submitted_at);
    const pcs = row.stock_pcs ?? 1;
    const wt = Number(row.net_weight || 0).toFixed(2);

    return (
        <motion.article
            layout
            ref={cardRef}
            tabIndex={0}
            onKeyDown={handleKey}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, x: 24, transition: { duration: 0.22 } }}
            transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
            className={`vaq-card${isOpen ? ' is-open' : ''}${isSelected ? ' is-selected' : ''}`}
            role="listitem"
        >
            <div className="vaq-card__head">
                <label className="vaq-checkbox" onClick={(e) => e.stopPropagation()}>
                    <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => onSelect(e.target.checked)}
                        disabled={selectionDisabled}
                        aria-label={`Select ${row.name}`}
                    />
                    <span aria-hidden />
                </label>

                <AppButton variant="ghost" contentLayout="grid"
                    type="button"
                    className="vaq-card__thumb"
                    onClick={() => row.primary_photo_url
                        ? onOpenPhoto(row.primary_photo_url, row.name)
                        : onToggle()}
                    aria-label={row.primary_photo_url ? 'Open photo' : 'Toggle details'}
                >
                    {row.primary_photo_url ? (
                        <SafeProductImg src={row.primary_photo_url} alt={row.name} />
                    ) : (
                        <span className="vaq-card__thumb-empty">No photo</span>
                    )}
                </AppButton>

                <AppButton variant="ghost" contentLayout="grid"
                    type="button"
                    className="vaq-card__main"
                    onClick={onToggle}
                    aria-expanded={isOpen}
                >
                    <span className="vaq-card__eyebrow">
                        {row.vendor_name || '—'} · submitted {submittedRel || 'recently'}
                    </span>
                    <strong title={row.name}>{row.name || '—'}</strong>
                    <span className="vaq-card__sub">
                        <span className="vnx-code vnx-code--soft">{row.vendor_tag_id || 'No tag'}</span>
                        <span className={`vnx-cat vnx-cat--${row.master_category}`}>
                            {catLabel(row.master_category)}
                        </span>
                        <span>{pcs} pcs</span>
                        <span>·</span>
                        <span>{wt} g</span>
                        {row.master_category === 'diamond-jewellery' && row.diamond_carat != null && (
                            <>
                                <span>·</span>
                                <span>{Number(row.diamond_carat).toFixed(2)} ct</span>
                            </>
                        )}
                    </span>
                </AppButton>

                <div className="vaq-card__actions" onClick={(e) => e.stopPropagation()}>
                    <AppButton
                        size="sm"
                        variant="primary"
                        icon={<IconCheck size={12} />}
                        loading={busyAction === 'approve'}
                        disabled={!!busyAction || actionDisabled}
                        onClick={onApprove}
                        title="Approve (A)"
                    >
                        Approve
                    </AppButton>
                    <AppButton
                        size="sm"
                        variant="secondary"
                        icon={<IconX size={12} />}
                        loading={busyAction === 'reject'}
                        disabled={!!busyAction || actionDisabled}
                        onClick={onReject}
                        title="Reject (R)"
                    >
                        Reject
                    </AppButton>
                    {canDelete && (
                        <AppButton
                            size="sm"
                            variant="ghost"
                            icon={<IconTrash size={12} />}
                            loading={busyAction === 'delete'}
                            disabled={!!busyAction || actionDisabled || !rowDeletable}
                            onClick={onDelete}
                            title={rowDeletable ? 'Delete (D)' : deleteBlockedReason}
                        >
                            Delete
                        </AppButton>
                    )}
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="vaq-card__chev"
                        onClick={onToggle}
                        aria-label={isOpen ? 'Collapse' : 'Expand'}
                    >
                        <IconChevD size={14} />
                    </AppButton>
                </div>
            </div>

            {lastReason && (
                <div className="vaq-card__last-reason" role="status">
                    “{lastReason}”
                </div>
            )}

            <AnimatePresence initial={false}>
                {isOpen && (
                    <motion.div
                        className="vaq-card__body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
                    >
                        <div className="vaq-card__body-inner">
                            <ExpandedDetails row={row} onOpenPhoto={onOpenPhoto} />
                            <div className="vaq-card__body-foot">
                                <AppButton
                                    size="sm"
                                    variant="ghost"
                                    icon={<IconClock size={12} />}
                                    onClick={() => onOpenTimeline(row.id)}
                                >
                                    View timeline
                                </AppButton>
                                <span className="vaq-card__kbd-hint">
                                    Shortcuts: <kbd>A</kbd> approve · <kbd>R</kbd> reject
                                    {canDelete && rowDeletable ? <> · <kbd>D</kbd> delete</> : null}
                                </span>
                            </div>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </motion.article>
    );
};

/* Expanded body — fetches full product on first open so we get the
   complete photo gallery + vendor contact. Falls back to the list row
   while loading so the panel never blanks out. */
const ExpandedDetails = ({ row, onOpenPhoto }) => {
    const [detail, setDetail] = useState(null);
    const [loading, setLoading] = useState(true);
    /* The catch used to be silent, so a FAILED detail fetch rendered
       "No photos uploaded" — telling the approver this product has no photos
       when the request simply failed. That is a decision-changing difference on
       an approval screen. `nonce` re-runs the effect for Retry. */
    const [failed, setFailed] = useState(false);
    const [nonce, setNonce] = useState(0);

    useEffect(() => {
        let alive = true;
        setLoading(true);
        setFailed(false);
        vendorProductApi.getOne(row.id)
            .then((res) => { if (alive) setDetail(res?.data || res); })
            .catch(() => { if (alive) setFailed(true); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
    }, [row.id, nonce]);

    const photos = detail?.photos || (row.primary_photo_url ? [{ id: 'p', url: row.primary_photo_url }] : []);
    const visiblePhotos = photos.slice(0, 6);

    return (
        <div className="vaq-card__details">
            <div className="vaq-card__photos">
                {visiblePhotos.length === 0 && (
                    loading ? (
                        <div className="vaq-card__photos-empty">Loading photos…</div>
                    ) : failed ? (
                        <div className="vaq-card__photos-empty vaq-card__photos-error" role="alert">
                            <span>Photos could not be loaded.</span>
                            <AppButton variant="secondary" size="sm" onClick={() => setNonce((n) => n + 1)}>
                                Retry
                            </AppButton>
                        </div>
                    ) : (
                        <div className="vaq-card__photos-empty">No photos uploaded</div>
                    )
                )}
                {visiblePhotos.map((p) => (
                    <AppButton variant="ghost" contentLayout="grid"
                        key={p.id}
                        type="button"
                        className="vaq-card__photo-thumb"
                        onClick={() => onOpenPhoto(p.url, row.name)}
                        aria-label="Open photo"
                    >
                        <img src={p.url} alt="" />
                    </AppButton>
                ))}
            </div>

            <div className="vaq-card__specs">
                <h4>Specifications</h4>
                <dl>
                    <Spec k="Gross weight" v={`${Number(row.gross_weight || 0).toFixed(3)} g`} />
                    <Spec k="Net weight"   v={`${Number(row.net_weight   || 0).toFixed(3)} g`} />
                    {row.master_category === 'diamond-jewellery' && row.diamond_carat != null && (
                        <Spec k="Diamond carat" v={`${Number(row.diamond_carat).toFixed(3)} ct`} />
                    )}
                    {row.master_category === 'diamond-jewellery' && row.diamond_color && (
                        <Spec k="Diamond color" v={row.diamond_color} />
                    )}
                    {row.master_category === 'diamond-jewellery' && row.diamond_clarity && (
                        <Spec k="Diamond clarity" v={row.diamond_clarity} />
                    )}
                    {row.master_category === 'pjws' && row.stone_weight != null && (
                        <Spec k="Stone weight" v={`${Number(row.stone_weight).toFixed(3)} g`} />
                    )}
                    <Spec k="Stock pieces" v={`${row.stock_pcs ?? 1}`} />
                </dl>
            </div>

            <div className="vaq-card__specs">
                <h4>Vendor</h4>
                <dl>
                    <Spec k="Vendor"  v={detail?.vendor_name || row.vendor_name} />
                    <Spec k="Contact" v={detail?.contact_person || row.contact_person || '—'} />
                    <Spec k="Email"   v={detail?.vendor_email || '—'} />
                    <Spec k="Mobile"  v={detail?.vendor_mobile || '—'} />
                </dl>
            </div>
        </div>
    );
};

const Spec = ({ k, v }) => (
    <div className="vaq-spec-row">
        <dt>{k}</dt>
        <dd>{v ?? '—'}</dd>
    </div>
);

/* ─── Page ──────────────────────────────────────────────────────────── */

export const VendorApprovalQueue = () => {
    const { user } = useAuth();
    const role = user?.role;
    const canApprove = APPROVAL_ROLES_FE.includes(role);
    const canDelete = DELETE_ROLES_FE.includes(role);

    usePageHeaderSet({
        label: 'Vendors',
        title: 'Approval Queue',
        tag: 'Vendor submissions waiting on your decision — approve, reject with a reason, or remove.',
    });

    /* ─── State ─── */
    const [q, setQ] = useState('');
    const [dQ, setDQ] = useState('');
    const [vendorF, setVendorF] = useState([]);
    const [catF, setCatF] = useState([]);
    const [sortBy, setSortBy] = useState('oldest');
    const [page, setPage] = useState(1);

    const [busyExport, setBusyExport] = useState(false);

    const [openCards, setOpenCards] = useState(() => new Set());
    const [selected, setSelected] = useState(() => new Set());
    const [selectionSnapshot, setSelectionSnapshot] = useState(null);
    const [selectingAll, setSelectingAll] = useState(false);
    const [bulkApproving, setBulkApproving] = useState(false);
    const [reasonBusy, setReasonBusy] = useState(false);
    const [reasonError, setReasonError] = useState('');
    const reasonMutationRef = useRef(false);
    const queueToggleRef = useRef(null);
    const [busyAction, setBusyAction] = useState({});   // { [id]: 'approve'|'reject'|'delete' }
    const [lastReason, setLastReason] = useState({});   // { [id]: 'reason text' }
    const [exitingIds, setExitingIds] = useState(() => new Set());

    /* Modal state */
    const [rejectOne, setRejectOne] = useState(null);     // product object
    const [deleteOne, setDeleteOne] = useState(null);
    const [approveConfirm, setApproveConfirm] = useState(null); // { ids, operationId }
    const [bulkConfirm, setBulkConfirm] = useState(null); // { kind: 'reject'|'delete', ids: [...] }
    const [timelineFor, setTimelineFor] = useState(null); // product id
    const [photoView, setPhotoView] = useState(null);     // { url, alt }

    /* ─── Debounce search ─── */
    useEffect(() => {
        const t = setTimeout(() => setDQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    /* ─── Vendor list for the filter (cached read) ─── */
    const vendorsQ = useApiQuery(
        ['vendors', 'lookup'],
        () => vendorApi.lookup(),
    );
    const vendors = vendorsQ.data?.data || [];

    /* ─── Load queue (React Query) ─── Status is omitted → backend defaults
       to ['submitted'] for approval roles. That IS the queue. Key carries
       every param so each variant caches independently; placeholderData
       keeps the page visible (and never null-flashed) during the silent
       refetches the SSE handler + mutations trigger below. */
    const queueQ = useApiQuery(
        ['vendors', 'approval-queue', {
            q: dQ,
            vendor_id: vendorF,
            master_category: catF,
            sort: sortBy,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }],
        () => vendorProductApi.listAll({
            q: dQ,
            vendor_id: vendorF,
            master_category: catF,
            sort: sortBy,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }),
        { placeholderData: (prev) => prev },
    );
    const data = queueQ.data ?? {
        data: [],
        pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    };
    const busy = queueQ.isFetching;
    const loadError = queueQ.error;
    /* All existing call sites (SSE handler, mutations, animateRemove, Retry)
       call load() to revalidate — React Query keeps the cached rows on
       screen meanwhile, so the old `{ silent: true }` behaviour is implicit. */
    const load = () => queueQ.refetch();
    const approvalSelectionFilters = useMemo(() => ({
        q: dQ,
        vendorIds: vendorF.map(Number).filter((id) => Number.isFinite(id) && id > 0),
        masterCategories: [...catF],
    }), [dQ, vendorF, catF]);
    const approvalSelectionKey = useMemo(() => JSON.stringify({
        q: q.trim(),
        resolvedQ: dQ,
        vendorIds: [...approvalSelectionFilters.vendorIds].sort((a, b) => a - b),
        masterCategories: [...catF].sort(),
    }), [approvalSelectionFilters.vendorIds, catF, dQ, q]);
    const approvalSelectionKeyRef = useRef(approvalSelectionKey);
    const searchSettling = q.trim() !== dQ;

    useEffect(() => {
        approvalSelectionKeyRef.current = approvalSelectionKey;
    }, [approvalSelectionKey]);

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (queueQ.error) toast.error(queueQ.error); }, [queueQ.error]);

    /* A search/filter edit changes the meaning of "all matching". Clear
       immediately so hidden selections cannot survive under new filter copy. */
    useEffect(() => {
        setSelected(new Set());
        setSelectionSnapshot(null);
    }, [q, dQ, vendorF, catF]);

    /* Filter change → snap back to page 1 (page is in the key,
       so the refetch itself is automatic). */
    useEffect(() => {
        setPage(1);
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [dQ, vendorF, catF]);

    /* A mutation or live update can remove the final row from the last page.
       Reconcile only after the response settles so placeholder data cannot
       redirect the controlled page while the next request is in flight. */
    useEffect(() => {
        if (!queueQ.data || queueQ.isFetching) return;
        const responsePage = Math.max(1, Number.parseInt(data.pagination?.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(data.pagination?.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [data.pagination?.page, data.pagination?.pages, page, queueQ.data, queueQ.isFetching]);

    /* ─── Live updates — refetch silently on any product.* event that
         affects the queue. */
    useRealTimeEvents([
        'product.submitted',
        'product.bulk.submitted',
        'product.approved',
        'product.rejected',
        'product.deleted_by_staff',
        'product.deleted_by_vendor',
        'product.bulk.deleted',
        'product.bulk.approved',
        'product.bulk.rejected',
    ], (envelope) => {
        const type = envelope?.type;
        if (type === 'product.submitted' && envelope?.payload?.vendor_id) {
            const vendorName = vendors.find((v) => v.id === envelope.payload.vendor_id)?.vendor_name;
            if (vendorName) toast(`New submission from ${vendorName}`, { duration: 2200 });
        }
        if (type === 'product.bulk.submitted' && envelope?.payload?.count) {
            toast(`${envelope.payload.count} new submissions`, { duration: 2200 });
        }
        load();
    });

    /* The server sorts the complete queue before pagination. Preserve that
       order, including its stable ID tie-break, on every page. */
    const sortedRows = useMemo(() => data.data || [], [data.data]);

    const total = data.pagination?.total ?? 0;
    const kpis = useMemo(() => computeKpis(data.data || [], total), [data.data, total]);

    /* ─── Selection helpers ─── */
    const pageSelectRef = useRef(null);
    const visiblePageIds = useMemo(
        () => sortedRows
            .filter((row) => !exitingIds.has(row.id))
            .map((row) => row.id),
        [sortedRows, exitingIds],
    );
    const selectablePageIds = useMemo(
        () => selectionSnapshot
            ? visiblePageIds.filter((id) => selectionSnapshot.ids.has(id))
            : visiblePageIds,
        [selectionSnapshot, visiblePageIds],
    );
    const selectedOnPage = useMemo(
        () => selectablePageIds.filter((id) => selected.has(id)).length,
        [selectablePageIds, selected],
    );
    const allOnPageSelected = selectablePageIds.length > 0
        && selectedOnPage === selectablePageIds.length;
    const someOnPageSelected = selectedOnPage > 0 && !allOnPageSelected;

    useEffect(() => {
        if (pageSelectRef.current) {
            pageSelectRef.current.indeterminate = someOnPageSelected;
        }
    }, [someOnPageSelected]);

    const toggleSelect = (id, checked) => {
        if (reasonMutationRef.current || bulkApproving) return;
        if (checked && selectionSnapshot && !selectionSnapshot.ids.has(id)) return;
        setSelected((cur) => {
            const next = new Set(cur);
            if (checked) next.add(id); else next.delete(id);
            return next;
        });
    };
    const togglePageSelection = (checked) => {
        if (reasonMutationRef.current || bulkApproving) return;
        setSelected((cur) => {
            const next = new Set(cur);
            for (const id of selectablePageIds) {
                if (checked) next.add(id);
                else next.delete(id);
            }
            return next;
        });
    };
    const clearSelection = () => {
        setSelected(new Set());
        setSelectionSnapshot(null);
    };

    useEffect(() => {
        if (selected.size === 0 && selectionSnapshot) {
            setSelectionSnapshot(null);
        }
    }, [selected.size, selectionSnapshot]);

    const selectAllMatching = async () => {
        if (!total || searchSettling || selectingAll || bulkApproving || reasonMutationRef.current) return;
        const requestedKey = approvalSelectionKey;
        setSelectingAll(true);
        try {
            const res = await vendorProductApi.resolveApprovalSelection(
                approvalSelectionFilters,
            );
            if (approvalSelectionKeyRef.current !== requestedKey) return;
            const ids = (res?.productIds || [])
                .map(Number)
                .filter((id) => Number.isFinite(id) && id > 0);
            const frozenIds = new Set(ids);
            if (!frozenIds.size) {
                clearSelection();
                toast.error('No matching approvals remain. Reload the queue.');
                return;
            }
            setSelected(frozenIds);
            setSelectionSnapshot({
                count: frozenIds.size,
                resolvedAt: res?.resolvedAt || null,
                ids: frozenIds,
            });
            toast.success(`${fullN(frozenIds.size)} matching approvals selected`);
        } catch (err) {
            toast.error(getApiErrorMessage(
                err,
                'Could not select all matching approvals. Try again.',
            ));
        } finally {
            setSelectingAll(false);
        }
    };

    const toggleCard = (id) => {
        setOpenCards((cur) => {
            const next = new Set(cur);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    };

    /* ─── Mutations (single) ─── */
    const setActionFor = (id, kind) => {
        setBusyAction((cur) => ({ ...cur, [id]: kind }));
    };
    const clearActionFor = (id) => {
        setBusyAction((cur) => { const next = { ...cur }; delete next[id]; return next; });
    };

    const animateRemove = (id) => {
        setExitingIds((cur) => new Set(cur).add(id));
        setSelected((cur) => {
            if (!cur.has(id)) return cur;
            const next = new Set(cur);
            next.delete(id);
            return next;
        });
        setTimeout(() => {
            setExitingIds((cur) => { const next = new Set(cur); next.delete(id); return next; });
            /* Approve/reject/delete removed an item — refresh the queue and
               let other vendor pages (counts/catalog) revalidate too. */
            queryClient.invalidateQueries({ queryKey: ['vendors', 'approval-queue'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'products'] });
        }, 260);
    };

    const doApprove = async (id) => {
        if (reasonMutationRef.current || bulkApproving || busyAction[id]) return;
        setActionFor(id, 'approve');
        try {
            await vendorProductApi.approve(id);
            toast.success('Approved.');
            animateRemove(id);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Approve failed.'));
            clearActionFor(id);
        }
    };

    const doReject = async (id, reason) => {
        if (reasonMutationRef.current || bulkApproving || busyAction[id]) return;
        reasonMutationRef.current = true;
        setReasonBusy(true); setReasonError('');
        setActionFor(id, 'reject');
        try {
            await vendorProductApi.reject(id, reason);
            setRejectOne(null);
            toast.success('Rejected.');
            setLastReason((cur) => ({ ...cur, [id]: reason }));
            setTimeout(() => {
                setLastReason((cur) => { const next = { ...cur }; delete next[id]; return next; });
            }, 800);
            setTimeout(() => animateRemove(id), 800);
        } catch (err) {
            setReasonError(getApiErrorMessage(err, 'Reject failed. Your reason is kept; try again.'));
            clearActionFor(id);
        } finally {
            reasonMutationRef.current = false;
            setReasonBusy(false);
        }
    };

    const doDelete = async (id, reason) => {
        if (reasonMutationRef.current || bulkApproving || busyAction[id]) return;
        reasonMutationRef.current = true;
        setReasonBusy(true); setReasonError('');
        setActionFor(id, 'delete');
        try {
            await vendorProductApi.deleteByStaff(id, reason);
            setDeleteOne(null);
            toast.success('Deleted.');
            animateRemove(id);
        } catch (err) {
            setReasonError(getApiErrorMessage(err, 'Delete failed. Your reason is kept; try again.'));
            clearActionFor(id);
        } finally {
            reasonMutationRef.current = false;
            setReasonBusy(false);
        }
    };

    /* ─── Bulk mutations ─── */
    const doBulkApprove = async (ids, operationId) => {
        if (!ids.length || bulkApproving || reasonMutationRef.current) return;
        setBulkApproving(true);
        const t = toast.loading(`Approving ${ids.length}…`);
        try {
            const res = await vendorProductApi.approveBulk(ids, operationId);
            const ok = res?.approved?.length ?? ids.length;
            const skipped = res?.skipped?.length ?? 0;
            toast.success(`${ok} approved${skipped ? ` · ${skipped} skipped` : ''}.`, { id: t });
            setApproveConfirm(null);
            clearSelection();
            queryClient.invalidateQueries({ queryKey: ['vendors', 'approval-queue'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'products'] });
        } catch (err) {
            toast.error(
                getApiErrorMessage(err, 'Could not approve selected products. Try again.'),
                { id: t },
            );
        } finally {
            setBulkApproving(false);
        }
    };

    const doBulkReasonAction = async (kind, ids, reason) => {
        if (!ids?.length || reasonMutationRef.current || bulkApproving) return;
        const requestedIds = [...ids];
        reasonMutationRef.current = true;
        setReasonBusy(true); setReasonError('');
        const verb = kind === 'delete' ? 'deleted' : 'rejected';
        try {
            const res = kind === 'delete'
                ? await vendorProductApi.deleteBulk(requestedIds, reason)
                : await vendorProductApi.rejectBulk(requestedIds, reason);
            const completed = new Set((res?.[verb] || []).map(Number)
                .filter((id) => requestedIds.includes(id)));
            const remaining = requestedIds.filter((id) => !completed.has(id));
            // Keep failed/skipped IDs and unrelated selections. A retry never repeats successes.
            setSelected((current) => new Set([...current].filter((id) => !completed.has(id))));
            queryClient.invalidateQueries({ queryKey: ['vendors', 'approval-queue'] });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'products'] });
            if (remaining.length) {
                setBulkConfirm((current) => current ? { ...current, ids: remaining } : current);
                const skipped = (res?.skipped || []).filter((item) => remaining.includes(Number(item.id)));
                const detail = skipped.map((item) => `Product ${item.id}: ${getApiErrorMessage({ message: item.reason }, 'not changed')}`).join('; ');
                setReasonError(`${completed.size} ${verb}; ${remaining.length} not changed. Your remaining selection and reason are kept. ${detail || 'Review these products before retrying.'}`);
            } else {
                setBulkConfirm(null);
                toast.success(`${completed.size} ${verb}.`);
            }
        } catch (err) {
            setReasonError(getApiErrorMessage(err, 'Could not update the selected products. Your selection and reason are kept; try again.'));
        } finally {
            reasonMutationRef.current = false;
            setReasonBusy(false);
        }
    };

    /* ─── CSV export ─── */
    const exportCsv = async () => {
        setBusyExport(true);
        try {
            /* fetchAllPages expects { rows, pages, total } — the vendor
               product endpoint returns { data, pagination: { ... } }, so
               we adapt with a small wrapper. */
            const all = await fetchAllPages(async (args) => {
                const r = await vendorProductApi.listAll({
                    q: dQ, vendor_id: vendorF, master_category: catF,
                    sort: sortBy,
                    page: args.page, perPage: args.perPage,
                });
                return {
                    rows: r.data || [],
                    total: r.pagination?.total ?? 0,
                    pages: r.pagination?.pages ?? 1,
                };
            }, {});
            if (!all.rows.length) { toast.error('Nothing to export.'); return; }
            const now = Date.now();
            const cols = [
                { key: 'vendor_name',   label: 'Vendor' },
                { key: 'name',          label: 'Product' },
                { key: 'vendor_tag_id', label: 'Tag' },
                { key: 'master_category', label: 'Category', format: (v) => catLabel(v) },
                { key: 'stock_pcs',     label: 'Pieces' },
                { key: 'net_weight',    label: 'Net weight (g)', format: (v) => Number(v || 0).toFixed(3) },
                { key: 'submitted_at',  label: 'Submitted at',  format: (v) => v ? new Date(v).toISOString() : '' },
                { key: 'submitted_at',  label: 'Wait time',     format: (v) => v ? fmtWaitDuration(now - new Date(v).getTime()) : '' },
            ];
            const ymd = new Date().toISOString().slice(0, 10);
            downloadCsv(`approval-queue-${ymd}.csv`, toCsv(all.rows, cols));
            toast.success(`${all.rows.length} rows exported.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally {
            setBusyExport(false);
        }
    };

    /* ─── Filter groups ─── */
    const filterGroups = useMemo(() => [
        {
            key: 'vendor_id', label: 'Vendor', shortLabel: 'Vendor',
            options: vendors.map((v) => ({ value: String(v.id), label: v.vendor_name })),
            selected: vendorF,
            onChange: (next) => { setPage(1); setVendorF(next); },
        },
        {
            key: 'master_category', label: 'Category', shortLabel: 'Category',
            options: CATEGORY_OPTIONS, selected: catF,
            onChange: (next) => { setPage(1); setCatF(next); },
        },
    ], [vendors, vendorF, catF]);

    /* ─── Render flags ─── loader only when nothing is cached yet (first
       visit); a revisit within the cache window renders instantly. */
    const rows = sortedRows;
    const showLoader = queueQ.loading && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !!queueQ.data && !busy && !showError && rows.length === 0;
    const reasonFeedback = reasonError && <span role="alert" style={{ display: 'block', marginTop: 'var(--space-3)', color: 'var(--color-danger)' }}>{reasonError}</span>;

    const canOfferAllMatching = !selectionSnapshot
        && allOnPageSelected
        && !searchSettling
        && selected.size < total;
    const bulkActions = [
        {
            key: 'approve',
            label: 'Approve selected',
            icon: <IconCheck size={13} />,
            variant: 'primary',
            loading: bulkApproving,
            disabled: selectingAll || reasonBusy,
            onClick: (ids) => setApproveConfirm({
                ids: [...ids],
                operationId: createBulkOperationId(),
            }),
        },
    ];
    /* All-matching selection is intentionally approval-only. Existing
       reject/delete services are per-record loops and are not safe for a
       900-row queue operation. Page-sized manual selections keep them. */
    if (!selectionSnapshot) {
        bulkActions.push({
            key: 'reject',
            label: 'Reject selected',
            icon: <IconX size={13} />,
            variant: 'secondary',
            disabled: bulkApproving || selectingAll || reasonBusy,
            onClick: (ids) => { setReasonError(''); setBulkConfirm({ kind: 'reject', ids: [...ids] }); },
        });
        if (canDelete) {
            bulkActions.push({
                key: 'delete',
                label: 'Delete selected',
                icon: <IconTrash size={13} />,
                variant: 'danger',
                disabled: bulkApproving || selectingAll || reasonBusy,
                onClick: (ids) => { setReasonError(''); setBulkConfirm({ kind: 'delete', ids: [...ids] }); },
            });
        }
    }

    /* Defensive role guard — <ProtectedRoute> already gates the route,
       but redirecting from here too means a vendor who somehow lands
       here gets bounced rather than seeing a half-rendered page. Placed
       after all hooks to keep the hooks order stable. */
    if (!canApprove) return <Navigate to="/unauthorized" replace />;

    return (
        <div className="page vnx">

            {/* ONE Brand loader for the whole page, gated on first data
               arrival — the KPI strip derives from the same response. */}
            {!showLoader && (
            <>
            {/* KPI strip — shared KpiCard */}
            <div className="vnx-kpis">
                <KpiCard
                    accent="indigo"
                    icon={<IconShield size={16} />}
                    label="Pending approval"
                    value={compactN(kpis.pending)}
                    title={fullN(kpis.pending)}
                    sub="Submitted, waiting for action"
                />
                <KpiCard
                    accent="blue"
                    icon={<IconBox size={16} />}
                    label="Submitted today"
                    value={compactN(kpis.today)}
                    title={fullN(kpis.today)}
                    sub="From the rows on this page"
                />
                <KpiCard
                    accent="amber"
                    icon={<IconClock size={16} />}
                    label="Avg wait (this page)"
                    value={fmtWaitDuration(kpis.avgWaitMs)}
                    sub="Time since submission for visible items"
                />
                <KpiCard
                    accent="violet"
                    icon={<IconBox size={16} />}
                    label="Top vendor by pending"
                    value={kpis.topVendor || '—'}
                    title={kpis.topVendor || undefined}
                    sub={kpis.topVendor ? `${fullN(kpis.topCount)} pending on this page` : 'No submissions yet'}
                />
            </div>

            {/* Toolbar */}
            <EntityToolbar
                search={(
                    <AppSearchBar
                        value={q}
                        onChange={setQ}
                        placeholder="Search vendor, product name or tag…"
                        width="100%"
                        ariaLabel="Search queue"
                    />
                )}
                actions={(
                    <>
                        <EntityFilterPopover
                            title="Filter queue"
                            triggerLabel="Filters"
                            sections={filterGroups}
                        />
                        <EntityFilterPopover
                            title="Sort queue"
                            triggerLabel={`Sort: ${SORT_OPTIONS.find((s) => s.value === sortBy)?.label || 'Oldest first'}`}
                            sections={[{
                                key: 'sort',
                                label: 'Sort by',
                                selected: [sortBy],
                                options: SORT_OPTIONS,
                                onChange: (next) => {
                                    const pick = next[next.length - 1];
                                    if (pick) { setSortBy(pick); setPage(1); }
                                },
                            }]}
                        />
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRotate size={13} />}
                            loading={busy}
                            onClick={() => load()}
                        >
                            Reload
                        </AppButton>
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconDownload size={13} />}
                            loading={busyExport}
                            onClick={exportCsv}
                            disabled={!total}
                        >
                            Download CSV
                        </AppButton>
                    </>
                )}
            />
            </>
            )}

            {/* Queue */}
            <SectionCard
                id="vnx-approval-queue"
                title="Queue"
                toggleRef={queueToggleRef}
                right={rows.length > 0 ? (
                    <label className="vaq-page-select">
                        <input
                            ref={pageSelectRef}
                            type="checkbox"
                            checked={allOnPageSelected}
                            onChange={(event) => togglePageSelection(event.target.checked)}
                            disabled={busy || selectingAll || bulkApproving || reasonBusy || !selectablePageIds.length}
                            aria-label={`Select all ${selectablePageIds.length} eligible approvals on this page`}
                        />
                        <span>
                            {allOnPageSelected ? 'Page selected' : 'Select page'}
                            {' '}({fullN(selectablePageIds.length)})
                        </span>
                    </label>
                ) : null}
                sub={showLoader ? 'loading…' : `${fullN(total)} waiting${dQ ? ` · matching “${dQ}”` : ''}`}
                footer={(
                    <AppPagination
                        page={queueQ.data ? data.pagination?.page : page}
                        pageCount={queueQ.data ? data.pagination?.pages : 0}
                        totalRecords={queueQ.data ? total : 0}
                        onChange={setPage}
                        loading={busy}
                        ariaControls="vnx-approval-queue"
                        ariaLabel="Approval queue pagination"
                    />
                )}
            >
                <div className="vnx-paged-region" aria-busy={busy || undefined}>
                {showLoader && <BrandLoader label="Loading approval queue…" className="vnx-pageloader" />}

                {showError && (
                    <div className="vnx-empty" role="alert">
                        <strong>Could not load the queue</strong>
                        {getApiErrorMessage(loadError, 'Try again or contact support if this continues.')}
                        <div style={{ marginTop: 10 }}>
                            <AppButton size="sm" variant="secondary" icon={<IconRotate size={13} />} onClick={() => load()}>
                                Retry
                            </AppButton>
                        </div>
                    </div>
                )}

                {showEmpty && (
                    <div className="vnx-empty">
                        <strong>No products waiting for approval</strong>
                        When a vendor submits products, they appear here live.
                    </div>
                )}

                {rows.length > 0 && (
                    <div className={`vaq-list${busy ? ' is-busy' : ''}`} role="list">
                        <AnimatePresence initial={false}>
                            {rows.map((row) => {
                                if (exitingIds.has(row.id)) return null;
                                return (
                                    <ApprovalCard
                                        key={row.id}
                                        row={row}
                                        isOpen={openCards.has(row.id)}
                                        onToggle={() => toggleCard(row.id)}
                                        isSelected={selected.has(row.id)}
                                        onSelect={(checked) => toggleSelect(row.id, checked)}
                                        selectionDisabled={reasonBusy || bulkApproving || selectingAll || !!busyAction[row.id]
                                            || (!!selectionSnapshot && !selectionSnapshot.ids.has(row.id))}
                                        canDelete={canDelete}
                                        actionDisabled={reasonBusy || bulkApproving || selectingAll}
                                        busyAction={busyAction[row.id]}
                                        lastReason={lastReason[row.id]}
                                        onApprove={() => doApprove(row.id)}
                                        onReject={() => { setReasonError(''); setRejectOne(row); }}
                                        onDelete={() => { setReasonError(''); setDeleteOne(row); }}
                                        onOpenTimeline={(id) => setTimelineFor(id)}
                                        onOpenPhoto={(url, alt) => setPhotoView({ url, alt })}
                                    />
                                );
                            })}
                        </AnimatePresence>
                    </div>
                )}
                </div>
            </SectionCard>

            {/* Bulk action bar */}
            <BulkActionBar
                selected={selected}
                totalAvailable={selectionSnapshot?.count ?? total}
                onClear={reasonBusy || bulkApproving ? undefined : clearSelection}
                actions={bulkActions}
            >
                {(canOfferAllMatching || selectionSnapshot) && (
                    <div className="vaq-bulk-scope" aria-live="polite">
                        {canOfferAllMatching && (
                            <>
                                <span>
                                    {fullN(selected.size)} selected across visible pages
                                </span>
                                <AppButton
                                    variant="text"
                                    size="sm"
                                    loading={selectingAll}
                                    disabled={bulkApproving || reasonBusy}
                                    onClick={selectAllMatching}
                                >
                                    Select all {fullN(total)} matching approvals
                                </AppButton>
                            </>
                        )}
                        {selectionSnapshot && (
                            <span>
                                {selected.size === selectionSnapshot.count
                                    ? `All ${fullN(selectionSnapshot.count)} matching approvals selected`
                                    : `${fullN(selected.size)} from the ${fullN(selectionSnapshot.count)}-approval snapshot selected`}
                            </span>
                        )}
                    </div>
                )}
            </BulkActionBar>

            {/* ─── Single-item reject dialog ─── */}
            <ConfirmDialog
                open={!!approveConfirm}
                title={`Approve ${fullN(approveConfirm?.ids?.length || 0)} products?`}
                message={selectionSnapshot
                    ? 'This approves the frozen matching selection. Products submitted after it was selected are not included.'
                    : 'This approves every selected product that is still waiting in the queue.'}
                confirmLabel="Approve products"
                tone="primary"
                busy={bulkApproving}
                onCancel={() => setApproveConfirm(null)}
                onConfirm={() => doBulkApprove(
                    approveConfirm?.ids || [],
                    approveConfirm?.operationId,
                )}
            />

            <ConfirmWithReasonDialog
                open={!!rejectOne}
                title={`Reject "${rejectOne?.name || ''}"?`}
                message={<>The vendor will see this note in their dashboard.
                    {reasonFeedback}</>}
                reasonLabel="Reason for rejection"
                presets={REJECT_PRESETS}
                confirmLabel="Reject product"
                tone="danger"
                busy={reasonBusy}
                fallbackFocusRef={queueToggleRef}
                onCancel={() => !reasonMutationRef.current && setRejectOne(null)}
                onConfirm={(reason) => doReject(rejectOne.id, reason)}
            />

            {/* ─── Single-item delete dialog (admin only) ─── */}
            <ConfirmWithReasonDialog
                open={!!deleteOne}
                title={`Delete "${deleteOne?.name || ''}"?`}
                message={<>Removes the product from the catalogue and retains its history.
                    {reasonFeedback}</>}
                reasonLabel="Reason for deletion"
                presets={DELETE_PRESETS}
                confirmLabel="Delete product"
                tone="danger"
                busy={reasonBusy}
                fallbackFocusRef={queueToggleRef}
                onCancel={() => !reasonMutationRef.current && setDeleteOne(null)}
                onConfirm={(reason) => doDelete(deleteOne.id, reason)}
            />

            {/* ─── Bulk confirm dialog ─── */}
            <ConfirmWithReasonDialog
                open={!!bulkConfirm}
                title={bulkConfirm?.kind === 'delete'
                    ? `Delete ${bulkConfirm?.ids?.length || 0} products?`
                    : `Reject ${bulkConfirm?.ids?.length || 0} products?`}
                message={<>{bulkConfirm?.kind === 'delete'
                    ? 'Removes the selected products from the catalogue and retains their history.'
                    : 'All selected vendors will see this note in their dashboards.'}
                    {reasonFeedback}</>}
                reasonLabel="Reason"
                presets={bulkConfirm?.kind === 'delete' ? DELETE_PRESETS : REJECT_PRESETS}
                confirmLabel={bulkConfirm?.kind === 'delete' ? 'Delete all' : 'Reject all'}
                tone="danger"
                busy={reasonBusy}
                fallbackFocusRef={queueToggleRef}
                onCancel={() => !reasonMutationRef.current && setBulkConfirm(null)}
                onConfirm={async (reason) => {
                    const { kind, ids } = bulkConfirm || {};
                    if (kind === 'reject' || kind === 'delete') await doBulkReasonAction(kind, ids, reason);
                }}
            />

            {/* ─── Timeline drawer ─── */}
            <FormDrawer
                open={!!timelineFor}
                onClose={() => setTimelineFor(null)}
                title="Product activity"
                sub="Live timeline of every event"
                width={520}
            >
                {timelineFor && <ProductActivityTimeline productId={timelineFor} />}
            </FormDrawer>

            <PhotoLightbox
                open={Boolean(photoView)}
                src={photoView?.url}
                alt={photoView?.alt || ''}
                onClose={() => setPhotoView(null)}
            />
        </div>
    );
};

export default VendorApprovalQueue;
