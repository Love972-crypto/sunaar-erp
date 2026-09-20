/* ───────────────────────────────────────────────────────────────────────
   Vendor Approval Queue — staff queue of products awaiting approval.
   Page: /vendors/approval-queue. THE action page of the vendor module.

   .vnx redesign (vendors-pages.css):
     - KPI strip (Pending / Today / Avg wait / Top vendor) — shared KpiCard,
       every figure from the server summary over the WHOLE filtered queue
     - Toolbar (AppSearchBar + filters + sort + reload + CSV), always shown
     - SectionCard queue: card per product with photo thumb, vendor line,
       category chip (canonical palette), inline Approve / Reject / Delete
       (delete = admin/super_admin only) + keyboard shortcuts A / R / D that
       fire only while the card itself (not a control inside it) has focus
     - <BulkActionBar/> when ≥1 selected; reason dialogs stay open and busy
       until the server confirms, and close only on success
     - Bulk delete previews eligibility first (every blocking order number),
       deletes the eligible products only and shows a result panel
     - First load renders KPI and list skeletons inside their own boxes;
       silent refetches dim the list; a load failure shows ONE inline error

   Sort is applied by the server over the whole queue (oldest = FIFO by
   submission time), so page 1 of "Oldest first" is the true oldest 15.

   Live updates: subscribes to product.submitted, product.bulk.submitted
   (queue grows) and product.approved / .rejected / .deleted_by_staff and
   their bulk forms (concurrent staff actions reflect on screen).
   ─────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactN, fullN } from '../../utils/numberFormat.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import {
    CATEGORY_OPTIONS,
    catLabel,
} from '../../constants/categories.js';

import {
    AppButton, AppSearchBar, BulkActionBar, AppPagination, EntityEmptyState,
    EntityFilterPopover, EntitySkeletonList, EntityToolbar, KpiCard, SectionCard,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import ProductActivityTimeline from '../../components/vendor/ProductActivityTimeline.jsx';
import { SafeProductImg, useProductPhotoSrc } from '../../components/vendor/SafeProductImg.jsx';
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

/* The card checkbox keeps its 16px box but gets a full touch-target hit
   area at every width (the label is the hit box). */
const CARD_CHECKBOX_HIT_AREA = Object.freeze({
    minInlineSize: 'var(--touch-target)',
    minBlockSize: 'var(--touch-target)',
});

const PREVIEW_NAME_LIMIT = 20;
const REASON_LIST_LIMIT = 50;

const DELETE_REASON_COPY = {
    active_or_unreceived_order: 'On an active or unreceived order',
    already_cancelled:          'Already deleted',
    not_found:                  'No longer exists',
};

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

/* A known wait of zero is "<1m", never a dash; only unknown is "—". */
const fmtWaitDuration = (ms) => {
    if (!Number.isFinite(ms) || ms < 0) return '—';
    if (ms < 60_000) return '<1m';
    const hr = ms / 3_600_000;
    if (hr < 1) return `${Math.round(ms / 60_000)}m`;
    if (hr < 48) return `${hr.toFixed(1)}h`;
    return `${(hr / 24).toFixed(1)}d`;
};

const isKnownNumber = (value) => value !== null && value !== undefined && value !== ''
    && Number.isFinite(Number(value));

/* Missing is not zero: an unknown measurement renders "—". */
const fmtGrams = (value, digits) => (isKnownNumber(value) ? `${Number(value).toFixed(digits)} g` : '—');
const knownPieces = (value) => (isKnownNumber(value) && Number(value) >= 0 ? Number(value) : null);

const createBulkOperationId = () => globalThis.crypto?.randomUUID?.() || null;

const productLabel = (item) => (item?.name
    ? `${item.name}${item.vendor_tag_id ? ` · ${item.vendor_tag_id}` : ''}`
    : `Product #${item?.id}`);

const deleteReasonText = (item) => {
    const base = DELETE_REASON_COPY[item?.reason] || 'Cannot be deleted';
    const orders = Array.isArray(item?.order_nos) && item.order_nos.length
        ? item.order_nos
        : (item?.order_no ? [item.order_no] : []);
    return orders.length ? `${base}: ${orders.join(', ')}` : base;
};

/* A signed private photo link lasts 4-5 hours. When the page has been open
   longer than that, open the photo through the signed-in route instead (the
   shared photo hook fetches it as a blob with the bearer token). */
const SIGNED_PRIVATE_PHOTO = /^(\/api\/vendors?\/products\/photos\/[1-9]\d*)\?(?:[^#]*&)?exp=(\d+)(?:&|$)/;
const LINK_SAFETY_MS = 5 * 60 * 1000;
const currentPhotoUrl = (url, now = Date.now()) => {
    const match = typeof url === 'string' ? SIGNED_PRIVATE_PHOTO.exec(url) : null;
    if (!match) return url;
    return Number(match[2]) * 1000 - LINK_SAFETY_MS > now ? url : match[1];
};

/* ─── Approval card ─────────────────────────────────────────────────── */

const ApprovalCard = ({
    row, isOpen, onToggle, isSelected, onSelect,
    selectionDisabled,
    canDelete, busyAction, lastReason,
    onApprove, onReject, onDelete, onOpenTimeline,
    onOpenPhoto,
}) => {
    /* Keyboard shortcuts: A=approve, R=reject, D=delete — only while the
       card itself has focus. A key pressed on a control inside the card
       (Reject, Delete, the checkbox, the photo) belongs to that control, so
       pressing "a" on a focused Reject button can never approve. */
    const handleKey = (e) => {
        if (e.target !== e.currentTarget) return;
        if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
        if (busyAction) return;
        const k = (e.key || '').toLowerCase();
        if (k === 'a') { e.preventDefault(); onApprove(); }
        else if (k === 'r') { e.preventDefault(); onReject(); }
        else if (k === 'd' && canDelete) { e.preventDefault(); onDelete(); }
    };

    const submittedRel = fmtRelative(row.submitted_at);
    const pieces = knownPieces(row.stock_pcs);

    return (
        <motion.article
            layout
            tabIndex={0}
            onKeyDown={handleKey}
            aria-keyshortcuts={canDelete ? 'A R D' : 'A R'}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, x: 24, transition: { duration: 0.22 } }}
            transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
            className={`vaq-card${isOpen ? ' is-open' : ''}${isSelected ? ' is-selected' : ''}`}
            role="listitem"
            data-product-id={row.id}
        >
            <div className="vaq-card__head">
                <label
                    className="vaq-checkbox"
                    style={CARD_CHECKBOX_HIT_AREA}
                    onClick={(e) => e.stopPropagation()}
                >
                    <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => onSelect(e.target.checked)}
                        disabled={selectionDisabled}
                        aria-label={`Select ${row.name}`}
                    />
                    <span aria-hidden />
                </label>

                {/* Shared AppButton (UIB-35 / W5-05); vendors-pages.css keeps the
                    card geometry on .vaq-card__thumb and .vaq-card__main. */}
                <AppButton
                    variant="ghost"
                    className="vaq-card__thumb"
                    onClick={() => row.primary_photo_url
                        ? onOpenPhoto(row.primary_photo_url, row.name)
                        : onToggle()}
                    aria-label={row.primary_photo_url ? `Open photo of ${row.name}` : 'Toggle details'}
                >
                    {row.primary_photo_url ? (
                        <SafeProductImg src={row.primary_photo_url} alt={row.name} />
                    ) : (
                        <span className="vaq-card__thumb-empty">No photo</span>
                    )}
                </AppButton>

                <AppButton
                    variant="ghost"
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
                        {pieces == null
                            ? <span title="The vendor has not reported available pieces">— pcs</span>
                            : <span>{fullN(pieces)} pcs</span>}
                        <span>·</span>
                        <span>{fmtGrams(row.net_weight, 2)}</span>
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
                        disabled={!!busyAction}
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
                        disabled={!!busyAction}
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
                            disabled={!!busyAction}
                            onClick={onDelete}
                            title="Delete (D)"
                        >
                            Delete
                        </AppButton>
                    )}
                    <AppButton
                        size="sm"
                        variant="ghost"
                        icon={<IconChevD size={14} />}
                        onClick={onToggle}
                        aria-expanded={isOpen}
                        aria-label={isOpen ? `Collapse ${row.name} details` : `Expand ${row.name} details`}
                        title={isOpen ? 'Collapse' : 'Expand'}
                    />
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
                                    Focus the card, then: <kbd>A</kbd> approve · <kbd>R</kbd> reject
                                    {canDelete ? <> · <kbd>D</kbd> delete</> : null}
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

    useEffect(() => {
        let alive = true;
        setLoading(true);
        vendorProductApi.getOne(row.id)
            .then((res) => { if (alive) setDetail(res?.data || res); })
            .catch(() => { /* fall back to list row */ })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
    }, [row.id]);

    const photos = detail?.photos || (row.primary_photo_url ? [{ id: 'p', url: row.primary_photo_url }] : []);
    const visiblePhotos = photos.slice(0, 6);
    const pieces = knownPieces(detail?.stock_pcs ?? row.stock_pcs);

    return (
        <div className="vaq-card__details">
            <div className="vaq-card__photos">
                {visiblePhotos.length === 0 && (
                    <div className="vaq-card__photos-empty">
                        {loading ? 'Loading photos…' : 'No photos uploaded'}
                    </div>
                )}
                {visiblePhotos.map((p, index) => (
                    <button
                        key={p.id}
                        type="button"
                        className="vaq-card__photo-thumb"
                        onClick={() => onOpenPhoto(p.url, row.name)}
                        aria-label={`Open photo ${index + 1} of ${row.name}`}
                    >
                        <SafeProductImg src={p.url} alt="" />
                    </button>
                ))}
            </div>

            <div className="vaq-card__specs">
                <h4>Specifications</h4>
                <dl>
                    <Spec k="Gross weight" v={fmtGrams(row.gross_weight, 3)} />
                    <Spec k="Net weight"   v={fmtGrams(row.net_weight, 3)} />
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
                        <Spec k="Stone weight" v={fmtGrams(row.stone_weight, 3)} />
                    )}
                    <Spec k="Stock pieces" v={pieces == null ? '—' : fullN(pieces)} />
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

/* ─── Photo preview ─────────────────────────────────────────────────── */

/* The shared PhotoLightbox owns focus, Escape, aria-modal and focus return.
   The URL is resolved through the shared product-photo hook so a signed
   link that expired on a long-open page still opens. */
const QueuePhotoLightbox = ({ photo, onClose }) => {
    const requested = useMemo(() => (photo ? currentPhotoUrl(photo.url) : null), [photo]);
    const resolved = useProductPhotoSrc(requested);
    const src = resolved.state === 'ready'
        ? resolved.src
        : (resolved.state === 'failed' ? requested : null);
    const label = photo?.alt || 'Product photo';
    return (
        <PhotoLightbox
            open={Boolean(photo && src)}
            onClose={onClose}
            photos={photo && src ? [{ url: src, alt: label, caption: label }] : []}
            index={0}
            onIndexChange={() => {}}
        />
    );
};

/* ─── Bulk delete review ────────────────────────────────────────────── */

const ReviewStat = ({ label, value }) => (
    <div className="vp-stat">
        <div className="vp-stat__label">{label}</div>
        <div className="vp-stat__row">
            <div className="vp-stat__value">{fullN(value)}</div>
        </div>
    </div>
);

const ReviewList = ({ title, items, renderLead, renderDetail, emptyText, moreCount = 0 }) => (
    <section className="vp-bulk-photo__skipped" aria-label={title}>
        <strong className="vp-bulk-photo__section-label">{title}</strong>
        {items.length === 0 ? (
            <p className="vp-bulk-photo__hint">{emptyText}</p>
        ) : (
            <div className="vp-bulk-photo__skipped-list" role="list">
                {items.map((item) => (
                    <div key={item.id} className="vp-bulk-photo__skipped-row" role="listitem">
                        <span title={renderLead(item)}>{renderLead(item)}</span>
                        <span>{renderDetail(item)}</span>
                    </div>
                ))}
                {moreCount > 0 && (
                    <div className="vp-bulk-photo__more">… {fullN(moreCount)} more</div>
                )}
            </div>
        )}
    </section>
);

const DeleteReviewBody = ({ review }) => {
    if (!review) return null;
    if (review.status === 'loading') {
        return (
            <div className="vp-bulk-photo" aria-busy="true">
                <p className="vp-bulk-photo__hint" role="status">
                    Checking which of the {fullN(review.ids.length)} selected products can be deleted…
                </p>
                <EntitySkeletonList count={3} />
            </div>
        );
    }
    if (review.status === 'error') {
        return (
            <div role="alert">
                <EntityEmptyState title="Could not check the selection" hint={review.error} />
            </div>
        );
    }
    const preview = review.preview || { eligible: [], ineligible: [] };
    const eligible = Array.isArray(preview.eligible) ? preview.eligible : [];
    const ineligible = Array.isArray(preview.ineligible) ? preview.ineligible : [];

    if (review.status === 'done') {
        const deleted = Array.isArray(review.result?.deleted) ? review.result.deleted : [];
        const known = new Map([...eligible, ...ineligible].map((item) => [item.id, item]));
        const kept = (Array.isArray(review.result?.skipped) ? review.result.skipped : [])
            .map((item) => ({ ...known.get(item.id), ...item, name: item.name ?? known.get(item.id)?.name }));
        return (
            <div className="vp-bulk-photo">
                <div className="vp-bulk-photo__stats">
                    <ReviewStat label="Deleted" value={deleted.length} />
                    <ReviewStat label="Kept" value={kept.length} />
                </div>
                {deleted.length < eligible.length && (
                    <p className="vp-bulk-photo__hint" role="status">
                        {fullN(eligible.length - deleted.length)} product{eligible.length - deleted.length === 1 ? '' : 's'} changed after the check and {eligible.length - deleted.length === 1 ? 'was' : 'were'} kept. The reasons are listed below.
                    </p>
                )}
                <ReviewList
                    title={`Kept (${fullN(kept.length)})`}
                    items={kept.slice(0, REASON_LIST_LIMIT)}
                    moreCount={kept.length - REASON_LIST_LIMIT}
                    renderLead={productLabel}
                    renderDetail={deleteReasonText}
                    emptyText="Every eligible product was deleted."
                />
            </div>
        );
    }

    return (
        <div className="vp-bulk-photo">
            <div className="vp-bulk-photo__stats">
                <ReviewStat label="Selected" value={preview.requested ?? review.ids.length} />
                <ReviewStat label="Can delete" value={eligible.length} />
                <ReviewStat label="Will be kept" value={ineligible.length} />
            </div>
            <ReviewList
                title={eligible.length > PREVIEW_NAME_LIMIT
                    ? `Will be deleted — first ${PREVIEW_NAME_LIMIT} of ${fullN(eligible.length)}`
                    : `Will be deleted (${fullN(eligible.length)})`}
                items={eligible.slice(0, PREVIEW_NAME_LIMIT)}
                renderLead={(item) => item.vendor_tag_id || `#${item.id}`}
                renderDetail={(item) => `${item.name || `Product #${item.id}`}${item.vendor_name ? ` · ${item.vendor_name}` : ''}`}
                emptyText="None of the selected products can be deleted right now."
            />
            <ReviewList
                title={`Will be kept (${fullN(ineligible.length)})`}
                items={ineligible.slice(0, REASON_LIST_LIMIT)}
                moreCount={ineligible.length - REASON_LIST_LIMIT}
                renderLead={productLabel}
                renderDetail={deleteReasonText}
                emptyText="Every selected product can be deleted."
            />
        </div>
    );
};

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
    /* One bulk request at a time: 'reject' | 'preview' | 'delete'. The ref
       blocks a second submit before React re-renders the disabled state. */
    const [bulkBusy, setBulkBusy] = useState(null);
    const bulkBusyRef = useRef(null);
    const pendingSingleRef = useRef(new Set());
    const [busyAction, setBusyAction] = useState({});   // { [id]: 'approve'|'reject'|'delete' }
    const [lastReason, setLastReason] = useState({});   // { [id]: 'reason text' }
    const [exitingIds, setExitingIds] = useState(() => new Set());

    /* Modal state */
    const [rejectOne, setRejectOne] = useState(null);     // product object
    const [deleteOne, setDeleteOne] = useState(null);
    const [approveConfirm, setApproveConfirm] = useState(null); // { ids, operationId }
    const [bulkReject, setBulkReject] = useState(null);   // { ids }
    /* { ids, status: 'loading'|'ready'|'error'|'done', preview, result, error } */
    const [deleteReview, setDeleteReview] = useState(null);
    const [deleteReasonOpen, setDeleteReasonOpen] = useState(false);
    const deleteReviewTokenRef = useRef(0);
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
       to ['submitted'] for approval roles. That IS the queue. The server
       sorts the whole filtered queue and returns a summary over every page
       (summary=1). The key carries every param so each variant caches
       independently; placeholderData keeps the page visible (never
       null-flashed) during the silent refetches below. */
    const queueParams = {
        q: dQ,
        vendor_id: vendorF,
        master_category: catF,
        sort: sortBy,
        summary: 1,
        page,
        perPage: PAGINATION_PAGE_SIZE,
    };
    const queueQ = useApiQuery(
        ['vendors', 'approval-queue', queueParams],
        () => vendorProductApi.listAll(queueParams),
        { placeholderData: (prev) => prev },
    );
    const data = queueQ.data ?? {
        data: [],
        summary: null,
        pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    };
    const busy = queueQ.isFetching;
    const loadError = queueQ.error;
    /* SSE handler, mutations and Retry call load() to revalidate — React
       Query keeps the cached rows on screen meanwhile. A load failure is
       shown once, inline in the queue card (no duplicate toast). */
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

    /* A search / filter / sort edit changes what the page shows. Clear the
       selection immediately so hidden selections cannot survive it. */
    useEffect(() => {
        setSelected(new Set());
        setSelectionSnapshot(null);
    }, [q, dQ, vendorF, catF, sortBy]);

    /* Filter or sort change → snap back to page 1 (page is in the key,
       so the refetch itself is automatic). */
    useEffect(() => {
        setPage(1);
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [dQ, vendorF, catF, sortBy]);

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
        'product.bulk.approved',
        'product.bulk.rejected',
        'product.bulk.deleted',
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

    /* Rows arrive in the server's order for the chosen sort. */
    const rows = useMemo(() => data.data || [], [data.data]);
    const total = data.pagination?.total ?? 0;

    const changeSort = (next) => {
        if (!SORT_OPTIONS.some((option) => option.value === next) || next === sortBy) return;
        setSortBy(next);
        setPage(1);
        setSelected(new Set());
        setSelectionSnapshot(null);
    };

    /* ─── Selection helpers ─── */
    const pageSelectRef = useRef(null);
    const visiblePageIds = useMemo(
        () => rows
            .filter((row) => !exitingIds.has(row.id))
            .map((row) => row.id),
        [rows, exitingIds],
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
        if (checked && selectionSnapshot && !selectionSnapshot.ids.has(id)) return;
        setSelected((cur) => {
            const next = new Set(cur);
            if (checked) next.add(id); else next.delete(id);
            return next;
        });
    };
    const togglePageSelection = (checked) => {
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
        if (!total || searchSettling || selectingAll || bulkApproving || bulkBusyRef.current) return;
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

    const invalidateQueue = () => {
        queryClient.invalidateQueries({ queryKey: ['vendors', 'approval-queue'] });
        queryClient.invalidateQueries({ queryKey: ['vendors', 'products'] });
    };

    /* ─── Mutations (single) ─── */
    const setActionFor = (id, kind) => {
        setBusyAction((cur) => ({ ...cur, [id]: kind }));
    };
    const clearActionFor = (id) => {
        setBusyAction((cur) => { const next = { ...cur }; delete next[id]; return next; });
    };
    const beginSingle = (id, kind) => {
        if (pendingSingleRef.current.has(id)) return false;
        pendingSingleRef.current.add(id);
        setActionFor(id, kind);
        return true;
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
            invalidateQueue();
        }, 260);
    };

    const doApprove = async (id) => {
        if (!beginSingle(id, 'approve')) return;
        try {
            await vendorProductApi.approve(id);
            toast.success('Approved.');
            animateRemove(id);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Approve failed.'));
            clearActionFor(id);
        } finally {
            pendingSingleRef.current.delete(id);
        }
    };

    /* Resolves true only when the server confirmed; the dialog closes then. */
    const doReject = async (id, reason) => {
        if (!beginSingle(id, 'reject')) return false;
        try {
            await vendorProductApi.reject(id, reason);
            toast.success('Rejected.');
            setLastReason((cur) => ({ ...cur, [id]: reason }));
            setTimeout(() => {
                setLastReason((cur) => { const next = { ...cur }; delete next[id]; return next; });
            }, 800);
            setTimeout(() => animateRemove(id), 800);
            return true;
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Reject failed.'));
            clearActionFor(id);
            return false;
        } finally {
            pendingSingleRef.current.delete(id);
        }
    };

    const doDelete = async (id, reason) => {
        if (!beginSingle(id, 'delete')) return false;
        try {
            await vendorProductApi.deleteByStaff(id, reason);
            toast.success('Deleted.');
            animateRemove(id);
            return true;
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Delete failed.'));
            clearActionFor(id);
            return false;
        } finally {
            pendingSingleRef.current.delete(id);
        }
    };

    /* ─── Bulk mutations ─── */
    const beginBulk = (kind) => {
        if (bulkBusyRef.current) return false;
        bulkBusyRef.current = kind;
        setBulkBusy(kind);
        return true;
    };
    const endBulk = () => {
        bulkBusyRef.current = null;
        setBulkBusy(null);
    };

    const doBulkApprove = async (ids, operationId) => {
        if (!ids.length || bulkApproving || bulkBusyRef.current) return;
        setBulkApproving(true);
        const t = toast.loading(`Approving ${fullN(ids.length)}…`);
        try {
            const res = await vendorProductApi.approveBulk(ids, operationId);
            const ok = res?.approved?.length ?? 0;
            const skipped = res?.skipped?.length ?? 0;
            toast.success(`${fullN(ok)} approved${skipped ? ` · ${fullN(skipped)} skipped` : ''}.`, { id: t });
            setApproveConfirm(null);
            clearSelection();
            invalidateQueue();
        } catch (err) {
            toast.error(
                getApiErrorMessage(err, 'Could not approve selected products. Try again.'),
                { id: t },
            );
        } finally {
            setBulkApproving(false);
        }
    };

    const doBulkReject = async (ids, reason) => {
        if (!ids?.length || !beginBulk('reject')) return false;
        const t = toast.loading(`Rejecting ${fullN(ids.length)}…`);
        try {
            const res = await vendorProductApi.rejectBulk(ids, reason);
            const ok = res?.rejected?.length ?? 0;
            const skipped = res?.skipped?.length ?? 0;
            toast.success(`${fullN(ok)} rejected${skipped ? ` · ${fullN(skipped)} skipped (no longer waiting)` : ''}.`, { id: t });
            clearSelection();
            invalidateQueue();
            return true;
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Bulk reject failed.'), { id: t });
            return false;
        } finally {
            endBulk();
        }
    };

    /* Delete step 1: preview eligibility for the selection. */
    const loadDeleteReview = async (ids) => {
        if (!ids?.length || !beginBulk('preview')) return;
        const token = deleteReviewTokenRef.current + 1;
        deleteReviewTokenRef.current = token;
        setDeleteReasonOpen(false);
        setDeleteReview({ ids, status: 'loading', preview: null, result: null, error: null });
        try {
            const preview = await vendorProductApi.resolveDeleteSelection(ids);
            if (deleteReviewTokenRef.current !== token) return;
            setDeleteReview({ ids, status: 'ready', preview, result: null, error: null });
        } catch (err) {
            if (deleteReviewTokenRef.current !== token) return;
            setDeleteReview({
                ids, status: 'error', preview: null, result: null,
                error: getApiErrorMessage(err, 'Could not check which products can be deleted. Try again.'),
            });
        } finally {
            endBulk();
        }
    };

    const closeDeleteReview = () => {
        if (bulkBusyRef.current === 'delete') return;
        deleteReviewTokenRef.current += 1;
        setDeleteReasonOpen(false);
        setDeleteReview(null);
    };

    /* Delete step 2: the server rechecks every id under its locks, deletes
       the eligible products and returns the skipped ones with reasons. */
    const confirmBulkDelete = async (reason) => {
        const review = deleteReview;
        if (review?.status !== 'ready' || !beginBulk('delete')) return;
        const eligibleCount = review.preview?.eligible?.length ?? 0;
        const t = toast.loading(`Deleting ${fullN(eligibleCount)}…`);
        try {
            const result = await vendorProductApi.deleteBulk(review.ids, reason, { mode: 'skip_ineligible' });
            const deletedN = result?.deleted?.length ?? 0;
            const keptN = result?.skipped?.length ?? 0;
            toast.success(`${fullN(deletedN)} deleted${keptN ? ` · ${fullN(keptN)} kept` : ''}.`, { id: t });
            setDeleteReasonOpen(false);
            setDeleteReview({ ...review, status: 'done', result });
            clearSelection();
            invalidateQueue();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Bulk delete failed.'), { id: t });
        } finally {
            endBulk();
        }
    };

    /* ─── CSV export ─── */
    const exportCsv = async () => {
        setBusyExport(true);
        try {
            /* fetchAllPages expects { rows, pages, total } — the vendor
               product endpoint returns { data, pagination: { ... } }, so
               we adapt with a small wrapper. The export follows the chosen
               server sort. */
            const all = await fetchAllPages(async (args) => {
                const r = await vendorProductApi.listAll({
                    q: dQ, vendor_id: vendorF, master_category: catF, sort: sortBy,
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
                { key: 'vendor_tag_id', label: 'Tag', text: true },
                { key: 'master_category', label: 'Category', format: (v) => catLabel(v) },
                { key: 'stock_pcs',     label: 'Pieces', format: (v) => (knownPieces(v) == null ? '' : knownPieces(v)) },
                { key: 'net_weight',    label: 'Net weight (g)', format: (v) => (isKnownNumber(v) ? Number(v).toFixed(3) : '') },
                { key: 'submitted_at',  label: 'Submitted at',  format: (v) => v ? new Date(v).toISOString() : '' },
                { key: 'submitted_at',  label: 'Wait time',     format: (v) => v ? fmtWaitDuration(now - new Date(v).getTime()) : '' },
            ];
            const ymd = new Date().toISOString().slice(0, 10);
            /* SEC-19: the file states what it is and which filters made it;
               an unfiltered vendor or category is named, never left out. */
            const vendorNames = vendorF.map((id) => vendors.find((vendor) => String(vendor.id) === String(id))?.vendor_name || `Vendor ${id}`);
            const meta = {
                report: 'Vendor product approval queue',
                scope: 'Products waiting for approval, all vendors',
                filters: [
                    ['Search', dQ?.trim() || 'None'],
                    ['Vendor', vendorNames.length ? vendorNames.join(', ') : 'All vendors'],
                    ['Category', catF.length ? catF.map((value) => catLabel(value)).join(', ') : 'All categories'],
                    ['Sort', SORT_OPTIONS.find((option) => option.value === sortBy)?.label || sortBy],
                ],
                dateBasis: 'Submitted time (ISO 8601, UTC); wait time measured when the file was made',
                coverage: 'Every product waiting in the queue that matches the filters, all pages',
            };
            downloadCsv(`approval-queue-${ymd}.csv`, toReportCsv(meta, all.rows, cols));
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

    /* ─── Render flags ─── skeletons only while nothing is cached yet (first
       visit); a revisit within the cache window renders instantly. */
    const firstLoad = queueQ.loading && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !!queueQ.data && !busy && !showError && rows.length === 0;

    /* KPI tiles come from the server summary, which covers the whole
       filtered queue, never just the visible page. Unknown stays "—". */
    const summary = queueQ.data?.summary ?? null;
    const pendingValue = summary?.total ?? (queueQ.data ? total : null);
    const topVendor = summary?.top_vendor ?? null;
    const summaryMissingSub = loadError ? 'Queue did not load' : 'Summary not available';

    const canOfferAllMatching = !selectionSnapshot
        && allOnPageSelected
        && !searchSettling
        && selected.size < total;
    const bulkLocked = bulkApproving || selectingAll || !!bulkBusy;
    const bulkActions = [
        {
            key: 'approve',
            label: 'Approve selected',
            icon: <IconCheck size={13} />,
            variant: 'primary',
            loading: bulkApproving,
            disabled: selectingAll || !!bulkBusy,
            onClick: (ids) => setApproveConfirm({
                ids: [...ids],
                operationId: createBulkOperationId(),
            }),
        },
    ];
    /* Bulk reject is set-based up to APPROVAL_BULK_LIMIT (5000), like approve
       and delete, so it may act on the frozen all-matching snapshot as well as
       the visible page. Products no longer waiting are skipped and the toast
       says how many. */
    bulkActions.push({
        key: 'reject',
        label: 'Reject selected',
        icon: <IconX size={13} />,
        variant: 'secondary',
        loading: bulkBusy === 'reject',
        disabled: bulkLocked,
        onClick: (ids) => setBulkReject({ ids: [...ids] }),
    });
    if (canDelete) {
        bulkActions.push({
            key: 'delete',
            label: 'Delete selected',
            icon: <IconTrash size={13} />,
            variant: 'danger',
            loading: bulkBusy === 'preview' || bulkBusy === 'delete',
            disabled: bulkLocked,
            onClick: (ids) => loadDeleteReview([...ids]),
        });
    }

    const reviewPreview = deleteReview?.preview;
    const reviewEligible = reviewPreview?.eligible?.length ?? 0;
    const reviewIneligible = reviewPreview?.ineligible?.length ?? 0;
    const reviewTitle = !deleteReview ? 'Delete products'
        : deleteReview.status === 'loading' ? `Checking ${fullN(deleteReview.ids.length)} selected products`
        : deleteReview.status === 'error' ? 'Could not check the selection'
        : deleteReview.status === 'done' ? 'Deletion result'
        : `Delete ${fullN(reviewEligible)} of ${fullN(reviewPreview?.requested ?? deleteReview.ids.length)} selected products?`;

    /* Defensive role guard — <ProtectedRoute> already gates the route,
       but redirecting from here too means a vendor who somehow lands
       here gets bounced rather than seeing a half-rendered page. Placed
       after all hooks to keep the hooks order stable. */
    if (!canApprove) return <Navigate to="/unauthorized" replace />;

    return (
        <div className="page vnx">

            {/* KPI strip — shared KpiCard; skeleton values on first load keep
               the strip's height, so nothing below it jumps. */}
            <div className="vnx-kpis" aria-busy={firstLoad || undefined}>
                <KpiCard
                    accent="neutral"
                    icon={<IconShield size={16} />}
                    label="Pending approval"
                    loading={firstLoad}
                    value={pendingValue == null ? '—' : compactN(pendingValue)}
                    title={pendingValue == null ? undefined : fullN(pendingValue)}
                    sub="Submitted, waiting for action"
                />
                <KpiCard
                    accent="neutral"
                    icon={<IconBox size={16} />}
                    label="Submitted today"
                    loading={firstLoad}
                    value={summary?.submitted_today == null ? '—' : compactN(summary.submitted_today)}
                    title={summary?.submitted_today == null ? undefined : fullN(summary.submitted_today)}
                    sub={summary ? 'Whole queue · India business day' : summaryMissingSub}
                />
                <KpiCard
                    accent="neutral"
                    icon={<IconClock size={16} />}
                    label="Avg wait"
                    loading={firstLoad}
                    value={summary?.avg_wait_seconds == null ? '—' : fmtWaitDuration(summary.avg_wait_seconds * 1000)}
                    sub={summary ? 'Since submission · whole queue' : summaryMissingSub}
                />
                <KpiCard
                    accent="neutral"
                    icon={<IconBox size={16} />}
                    label="Top vendor by pending"
                    loading={firstLoad}
                    value={topVendor ? (topVendor.name || `Vendor #${topVendor.vendor_id}`) : '—'}
                    title={topVendor?.name || undefined}
                    sub={topVendor
                        ? `${fullN(topVendor.count)} pending in the queue`
                        : (summary ? 'No submissions yet' : summaryMissingSub)}
                />
            </div>

            {/* Toolbar — always rendered, including during the first load. */}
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
                                    if (pick) changeSort(pick);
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
                            disabled={!total || firstLoad}
                        >
                            Download CSV
                        </AppButton>
                    </>
                )}
            />

            {/* Queue */}
            <SectionCard
                id="vnx-approval-queue"
                title="Queue"
                right={rows.length > 0 ? (
                    <label className="vaq-page-select">
                        <input
                            ref={pageSelectRef}
                            type="checkbox"
                            checked={allOnPageSelected}
                            onChange={(event) => togglePageSelection(event.target.checked)}
                            disabled={busy || selectingAll || bulkApproving || !selectablePageIds.length}
                            aria-label={`Select all ${selectablePageIds.length} eligible approvals on this page`}
                        />
                        <span>
                            {allOnPageSelected ? 'Page selected' : 'Select page'}
                            {' '}({fullN(selectablePageIds.length)})
                        </span>
                    </label>
                ) : null}
                sub={firstLoad ? 'loading…' : `${fullN(total)} waiting${dQ ? ` · matching “${dQ}”` : ''}`}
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
                {firstLoad && (
                    <>
                        <span className="sr-only" role="status">Loading approval queue…</span>
                        <EntitySkeletonList count={5} className="vaq-skeleton" />
                    </>
                )}

                {showError && (
                    <div role="alert">
                        <EntityEmptyState
                            title="Could not load the queue"
                            hint={getApiErrorMessage(loadError, 'Try again or contact support if this continues.')}
                            action={(
                                <AppButton size="sm" variant="secondary" icon={<IconRotate size={13} />} onClick={() => load()}>
                                    Retry
                                </AppButton>
                            )}
                        />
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
                                        selectionDisabled={!!selectionSnapshot
                                            && !selectionSnapshot.ids.has(row.id)}
                                        canDelete={canDelete}
                                        busyAction={busyAction[row.id]}
                                        lastReason={lastReason[row.id]}
                                        onApprove={() => doApprove(row.id)}
                                        onReject={() => setRejectOne(row)}
                                        onDelete={() => setDeleteOne(row)}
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
                onClear={clearSelection}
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
                                    disabled={bulkApproving || !!bulkBusy}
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

            {/* ─── Bulk approve confirm ─── */}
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

            {/* ─── Single-item reject dialog — closes only on success ─── */}
            <ConfirmWithReasonDialog
                open={!!rejectOne}
                title={`Reject "${rejectOne?.name || ''}"?`}
                message="The vendor will see this note in their dashboard."
                reasonLabel="Reason for rejection"
                presets={REJECT_PRESETS}
                confirmLabel="Reject product"
                tone="danger"
                busy={busyAction[rejectOne?.id] === 'reject'}
                onCancel={() => { if (busyAction[rejectOne?.id] !== 'reject') setRejectOne(null); }}
                onConfirm={async (reason) => {
                    const id = rejectOne?.id;
                    if (!id) return;
                    if (await doReject(id, reason)) setRejectOne(null);
                }}
            />

            {/* ─── Single-item delete dialog (admin only) — closes only on success ─── */}
            <ConfirmWithReasonDialog
                open={!!deleteOne}
                title={`Delete "${deleteOne?.name || ''}"?`}
                message="Soft-deletes the product. Audit-logged. A product on an active or unreceived order cannot be deleted."
                reasonLabel="Reason for deletion"
                presets={DELETE_PRESETS}
                confirmLabel="Delete product"
                tone="danger"
                busy={busyAction[deleteOne?.id] === 'delete'}
                onCancel={() => { if (busyAction[deleteOne?.id] !== 'delete') setDeleteOne(null); }}
                onConfirm={async (reason) => {
                    const id = deleteOne?.id;
                    if (!id) return;
                    if (await doDelete(id, reason)) setDeleteOne(null);
                }}
            />

            {/* ─── Bulk reject dialog — busy while the request runs, closes on success ─── */}
            <ConfirmWithReasonDialog
                open={!!bulkReject}
                title={`Reject ${fullN(bulkReject?.ids?.length || 0)} products?`}
                message={selectionSnapshot
                    ? 'This rejects the frozen matching selection. Products submitted after it was selected are not included. All selected vendors will see this note in their dashboards.'
                    : 'All selected vendors will see this note in their dashboards.'}
                reasonLabel="Reason"
                presets={REJECT_PRESETS}
                confirmLabel="Reject all"
                tone="danger"
                busy={bulkBusy === 'reject'}
                onCancel={() => { if (bulkBusyRef.current !== 'reject') setBulkReject(null); }}
                onConfirm={async (reason) => {
                    const ids = bulkReject?.ids || [];
                    if (await doBulkReject(ids, reason)) setBulkReject(null);
                }}
            />

            {/* ─── Bulk delete: eligibility review → reason → result ─── */}
            <FormDrawer
                open={!!deleteReview}
                onClose={closeDeleteReview}
                busy={bulkBusy === 'delete'}
                title={reviewTitle}
                sub={deleteReview?.status === 'done'
                    ? 'Eligibility was checked again at deletion time.'
                    : 'Only eligible products are deleted (soft delete, audit-logged). Products on active or unreceived orders are kept and listed with their order numbers.'}
                width={560}
                footer={deleteReview ? (
                    <div className="entity-form-foot">
                        <div className="entity-form-foot__actions">
                            {deleteReview.status === 'done' ? (
                                <AppButton variant="primary" size="md" icon={<IconCheck size={13} />} onClick={closeDeleteReview}>
                                    Close
                                </AppButton>
                            ) : (
                                <>
                                    <AppButton variant="ghost" size="md" icon={<IconX size={13} />} onClick={closeDeleteReview}
                                        disabled={bulkBusy === 'delete'}>
                                        Cancel
                                    </AppButton>
                                    {deleteReview.status === 'error' && (
                                        <AppButton variant="secondary" size="md" icon={<IconRotate size={13} />}
                                            loading={bulkBusy === 'preview'}
                                            onClick={() => loadDeleteReview(deleteReview.ids)}>
                                            Check again
                                        </AppButton>
                                    )}
                                    {deleteReview.status === 'ready' && (
                                        <AppButton variant="danger" size="md" icon={<IconTrash size={13} />}
                                            disabled={!reviewEligible || !!bulkBusy}
                                            onClick={() => setDeleteReasonOpen(true)}>
                                            {`Delete ${fullN(reviewEligible)} eligible`}
                                        </AppButton>
                                    )}
                                </>
                            )}
                        </div>
                    </div>
                ) : null}
            >
                <DeleteReviewBody review={deleteReview} />
            </FormDrawer>

            <ConfirmWithReasonDialog
                open={deleteReasonOpen && deleteReview?.status === 'ready'}
                title={`Delete ${fullN(reviewEligible)} product${reviewEligible === 1 ? '' : 's'}?`}
                message={`Soft-deletes the eligible products and records this reason in their history.${reviewIneligible
                    ? ` ${fullN(reviewIneligible)} selected product${reviewIneligible === 1 ? '' : 's'} stay unchanged.`
                    : ''}`}
                reasonLabel="Reason for deletion"
                presets={DELETE_PRESETS}
                confirmLabel={`Delete ${fullN(reviewEligible)}`}
                tone="danger"
                busy={bulkBusy === 'delete'}
                onCancel={() => { if (bulkBusyRef.current !== 'delete') setDeleteReasonOpen(false); }}
                onConfirm={confirmBulkDelete}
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

            {/* ─── Photo preview — shared PhotoLightbox ─── */}
            <QueuePhotoLightbox photo={photoView} onClose={() => setPhotoView(null)} />
        </div>
    );
};

export default VendorApprovalQueue;
