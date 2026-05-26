/* ───────────────────────────────────────────────────────────────────────
   Vendor Approval Queue — staff queue of products awaiting approval.
   Page: /vendors/approval-queue (Phase 5 of vendor approval rebuild).

   Layout (card-list pattern, matches VendorTurnDashboard):
     - KPI strip (Pending / Today / Avg wait / Top vendor)
     - EntityToolbar (search + filters + sort + reload + CSV)
     - EntityCard list with bulk-select checkbox + inline Approve / Reject
       / Delete buttons (delete = admin/super_admin only)
     - <BulkActionBar/> when ≥1 selected
     - FormDrawer with <ProductActivityTimeline/> on "View timeline"

   Live updates: subscribes to product.submitted, product.bulk.submitted
   (queue grows) and product.approved / .rejected / .deleted_by_staff
   (concurrent staff actions reflect on screen).
   ─────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Navigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactN, fullN } from '../../utils/numberFormat.js';
import { toCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';

import {
    AppButton, AppInput, AppPagination,
    BulkActionBar, EntityEmptyState, EntityFilterPopover,
    EntitySkeletonList, EntityToolbar,
} from '../../components/shared/index.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import ProductActivityTimeline from '../../components/vendor/ProductActivityTimeline.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import {
    IconBox, IconCheck, IconChevD, IconClock, IconDownload,
    IconRotate, IconSearch, IconShield, IconTrash, IconX,
} from '../../components/ui/Icons.jsx';

/* ─── Constants ─────────────────────────────────────────────────────── */

const PER_PAGE = 20;
const APPROVAL_ROLES_FE = ['super_admin', 'admin', 'inventory'];
const DELETE_ROLES_FE = ['super_admin', 'admin'];

const CATEGORY_OPTIONS = [
    { value: 'gold-plain', label: 'Gold Plain' },
    { value: 'diamond',    label: 'Diamond' },
    { value: 'antique',    label: 'PJWS Jewellery' },
];
const catLabel = (v) => CATEGORY_OPTIONS.find((c) => c.value === v)?.label || v;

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

/* ─── KPI tile (mirrors VendorTurnDashboard kpi-card markup) ────────── */
const Kpi = ({ label, value, hint, Icon, accent }) => (
    <article
        className="kpi-card"
        style={accent ? { borderTop: `var(--app-border-width) solid ${accent}` } : undefined}
    >
        <div className="label">{label}</div>
        <div className="value">{value}</div>
        {hint && <p className="hint">{hint}</p>}
        {Icon && <span className="sales-kpi-icon" aria-hidden><Icon /></span>}
    </article>
);

/* ─── Approval card ─────────────────────────────────────────────────── */

const ApprovalCard = ({
    row, isOpen, onToggle, isSelected, onSelect,
    canDelete, busyAction, lastReason,
    onApprove, onReject, onDelete, onOpenTimeline,
    onOpenPhoto,
}) => {
    const cardRef = useRef(null);

    /* Keyboard shortcuts when the card is focused: A=approve, R=reject,
       D=delete. Skip when typing into an input/textarea. */
    const handleKey = (e) => {
        const target = e.target;
        const tag = (target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const k = (e.key || '').toLowerCase();
        if (k === 'a') { e.preventDefault(); onApprove(); }
        else if (k === 'r') { e.preventDefault(); onReject(); }
        else if (k === 'd' && canDelete) { e.preventDefault(); onDelete(); }
    };

    const submittedRel = fmtRelative(row.submitted_at);
    const pcs = row.stock_pcs ?? 1;
    const wt = Number(row.net_weight || 0).toFixed(2);
    const cat = catLabel(row.master_category);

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
            className={`entity-card vaq-card${isOpen ? ' is-open' : ''}${isSelected ? ' is-selected' : ''}`}
            role="listitem"
        >
            <div className="vaq-card__head">
                <label className="vaq-checkbox" onClick={(e) => e.stopPropagation()}>
                    <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={(e) => onSelect(e.target.checked)}
                        aria-label={`Select ${row.name}`}
                    />
                    <span aria-hidden />
                </label>

                <button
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
                </button>

                <button
                    type="button"
                    className="vaq-card__main"
                    onClick={onToggle}
                    aria-expanded={isOpen}
                >
                    <span className="entity-card__eyebrow">
                        {row.vendor_name || '—'} · submitted {submittedRel || 'recently'}
                    </span>
                    <strong title={row.name}>{row.name || '—'}</strong>
                    <span className="vaq-card__sub">
                        <span className="pill pill-mid">{row.vendor_tag_id || 'No tag'}</span>
                        <span>{cat}</span>
                        <span>·</span>
                        <span>{pcs} pcs</span>
                        <span>·</span>
                        <span>{wt} g</span>
                        {row.master_category === 'diamond' && row.diamond_carat != null && (
                            <>
                                <span>·</span>
                                <span>{Number(row.diamond_carat).toFixed(2)} ct</span>
                            </>
                        )}
                    </span>
                </button>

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
                    <button
                        type="button"
                        className="vaq-card__chev"
                        onClick={onToggle}
                        aria-label={isOpen ? 'Collapse' : 'Expand'}
                    >
                        <IconChevD size={14} />
                    </button>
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

    return (
        <div className="vaq-card__details">
            <div className="vaq-card__photos">
                {visiblePhotos.length === 0 && (
                    <div className="vaq-card__photos-empty">
                        {loading ? 'Loading photos…' : 'No photos uploaded'}
                    </div>
                )}
                {visiblePhotos.map((p) => (
                    <button
                        key={p.id}
                        type="button"
                        className="vaq-card__photo-thumb"
                        onClick={() => onOpenPhoto(p.url, row.name)}
                        aria-label="Open photo"
                    >
                        <img src={p.url} alt="" />
                    </button>
                ))}
            </div>

            <div className="vaq-card__specs">
                <h4>Specifications</h4>
                <dl>
                    <Spec k="Gross weight" v={`${Number(row.gross_weight || 0).toFixed(3)} g`} />
                    <Spec k="Net weight"   v={`${Number(row.net_weight   || 0).toFixed(3)} g`} />
                    {row.master_category === 'diamond' && row.diamond_carat != null && (
                        <Spec k="Diamond carat" v={`${Number(row.diamond_carat).toFixed(3)} ct`} />
                    )}
                    {row.master_category === 'diamond' && row.diamond_color && (
                        <Spec k="Diamond color" v={row.diamond_color} />
                    )}
                    {row.master_category === 'diamond' && row.diamond_clarity && (
                        <Spec k="Diamond clarity" v={row.diamond_clarity} />
                    )}
                    {row.master_category === 'antique' && row.stone_weight != null && (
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

    usePageHeaderSet({ label: 'Vendors', title: 'Approval Queue' });

    /* ─── State ─── */
    const [q, setQ] = useState('');
    const [dQ, setDQ] = useState('');
    const [vendorF, setVendorF] = useState([]);
    const [catF, setCatF] = useState([]);
    const [sortBy, setSortBy] = useState('oldest');
    const [page, setPage] = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);

    const [data, setData] = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy] = useState(false);
    const [busyExport, setBusyExport] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [vendors, setVendors] = useState([]);

    const [openCards, setOpenCards] = useState(() => new Set());
    const [selected, setSelected] = useState(() => new Set());
    const [busyAction, setBusyAction] = useState({});   // { [id]: 'approve'|'reject'|'delete' }
    const [lastReason, setLastReason] = useState({});   // { [id]: 'reason text' }
    const [exitingIds, setExitingIds] = useState(() => new Set());

    /* Modal state */
    const [rejectOne, setRejectOne] = useState(null);     // product object
    const [deleteOne, setDeleteOne] = useState(null);
    const [bulkConfirm, setBulkConfirm] = useState(null); // { kind: 'approve'|'reject'|'delete', ids: [...] }
    const [timelineFor, setTimelineFor] = useState(null); // product id
    const [photoView, setPhotoView] = useState(null);     // { url, alt }

    /* ─── Debounce search ─── */
    useEffect(() => {
        const t = setTimeout(() => setDQ(q.trim()), 250);
        return () => clearTimeout(t);
    }, [q]);

    /* ─── Vendor list for the filter (lazy, once) ─── */
    useEffect(() => {
        vendorApi.list({ perPage: 200 })
            .then((r) => setVendors(r.data || []))
            .catch(() => { /* non-critical */ });
    }, []);

    /* ─── Load queue ─── */
    const load = async (nextPage = page, { silent = false } = {}) => {
        if (!silent) setBusy(true);
        setLoadError('');
        try {
            /* Status is omitted → backend defaults to ['submitted'] for
               approval roles. That IS the queue. */
            const res = await vendorProductApi.listAll({
                q: dQ, vendor_id: vendorF, master_category: catF,
                page: nextPage, perPage,
            });
            setData(res);
        } catch (err) {
            const m = getApiErrorMessage(err, 'Could not load approval queue.');
            setLoadError(m);
            if (!silent) toast.error(m);
        } finally {
            if (!silent) setBusy(false);
        }
    };

    useEffect(() => {
        setPage(1);
        load(1);
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [dQ, vendorF, catF, perPage]);

    useEffect(() => {
        if (page > 1) load(page);
        /* eslint-disable-next-line react-hooks/exhaustive-deps */
    }, [page]);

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
    ], (envelope) => {
        const type = envelope?.type;
        if (type === 'product.submitted' && envelope?.payload?.vendor_id) {
            const vendorName = vendors.find((v) => v.id === envelope.payload.vendor_id)?.vendor_name;
            if (vendorName) toast(`New submission from ${vendorName}`, { icon: '✨', duration: 2200 });
        }
        if (type === 'product.bulk.submitted' && envelope?.payload?.count) {
            toast(`${envelope.payload.count} new submissions`, { icon: '✨', duration: 2200 });
        }
        load(page, { silent: true });
    });

    /* ─── Sort visible rows client-side. Backend orders by created_at
         DESC; we re-sort here so the user's choice applies to the page
         they actually see. */
    const sortedRows = useMemo(() => {
        const rows = [...(data.data || [])];
        if (sortBy === 'oldest') {
            rows.sort((a, b) => new Date(a.submitted_at || a.created_at || 0) - new Date(b.submitted_at || b.created_at || 0));
        } else if (sortBy === 'newest') {
            rows.sort((a, b) => new Date(b.submitted_at || b.created_at || 0) - new Date(a.submitted_at || a.created_at || 0));
        } else if (sortBy === 'vendor') {
            rows.sort((a, b) => String(a.vendor_name || '').localeCompare(String(b.vendor_name || '')));
        } else if (sortBy === 'pieces') {
            rows.sort((a, b) => (b.stock_pcs ?? 0) - (a.stock_pcs ?? 0));
        }
        return rows;
    }, [data.data, sortBy]);

    const total = data.pagination?.total ?? 0;
    const kpis = useMemo(() => computeKpis(data.data || [], total), [data.data, total]);

    /* ─── Selection helpers ─── */
    const toggleSelect = (id, checked) => {
        setSelected((cur) => {
            const next = new Set(cur);
            if (checked) next.add(id); else next.delete(id);
            return next;
        });
    };
    const clearSelection = () => setSelected(new Set());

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
        setTimeout(() => {
            setExitingIds((cur) => { const next = new Set(cur); next.delete(id); return next; });
            load(page, { silent: true });
        }, 260);
    };

    const doApprove = async (id) => {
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
        setActionFor(id, 'reject');
        try {
            await vendorProductApi.reject(id, reason);
            toast.success('Rejected.');
            setLastReason((cur) => ({ ...cur, [id]: reason }));
            setTimeout(() => {
                setLastReason((cur) => { const next = { ...cur }; delete next[id]; return next; });
            }, 800);
            setTimeout(() => animateRemove(id), 800);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Reject failed.'));
            clearActionFor(id);
        }
    };

    const doDelete = async (id, reason) => {
        setActionFor(id, 'delete');
        try {
            await vendorProductApi.deleteByStaff(id, reason);
            toast.success('Deleted.');
            animateRemove(id);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Delete failed.'));
            clearActionFor(id);
        }
    };

    /* ─── Bulk mutations ─── */
    const doBulkApprove = async (ids) => {
        const t = toast.loading(`Approving ${ids.length}…`);
        try {
            const res = await vendorProductApi.approveBulk(ids);
            const ok = res?.approved?.length ?? ids.length;
            const skipped = res?.skipped?.length ?? 0;
            toast.success(`${ok} approved${skipped ? ` · ${skipped} skipped` : ''}.`, { id: t });
            clearSelection();
            load(page, { silent: true });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Bulk approve failed.'), { id: t });
        }
    };

    const doBulkReject = async (ids, reason) => {
        const t = toast.loading(`Rejecting ${ids.length}…`);
        try {
            const res = await vendorProductApi.rejectBulk(ids, reason);
            const ok = res?.rejected?.length ?? ids.length;
            const skipped = res?.skipped?.length ?? 0;
            toast.success(`${ok} rejected${skipped ? ` · ${skipped} skipped` : ''}.`, { id: t });
            clearSelection();
            load(page, { silent: true });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Bulk reject failed.'), { id: t });
        }
    };

    const doBulkDelete = async (ids, reason) => {
        const t = toast.loading(`Deleting ${ids.length}…`);
        try {
            const res = await vendorProductApi.deleteBulk(ids, reason);
            const ok = res?.deleted?.length ?? ids.length;
            const skipped = res?.skipped?.length ?? 0;
            toast.success(`${ok} deleted${skipped ? ` · ${skipped} skipped` : ''}.`, { id: t });
            clearSelection();
            load(page, { silent: true });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Bulk delete failed.'), { id: t });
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

    /* ─── Render flags ─── */
    const rows = sortedRows;
    const loadingFirstPage = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;
    const ready = !busy || rows.length > 0;

    /* Bulk-bar actions */
    const bulkActions = useMemo(() => {
        const acts = [
            {
                key: 'approve',
                label: 'Approve all',
                icon: <IconCheck size={13} />,
                variant: 'primary',
                onClick: (ids) => doBulkApprove(ids),
            },
            {
                key: 'reject',
                label: 'Reject all',
                icon: <IconX size={13} />,
                variant: 'secondary',
                onClick: (ids) => setBulkConfirm({ kind: 'reject', ids }),
            },
        ];
        if (canDelete) {
            acts.push({
                key: 'delete',
                label: 'Delete all',
                icon: <IconTrash size={13} />,
                variant: 'danger',
                onClick: (ids) => setBulkConfirm({ kind: 'delete', ids }),
            });
        }
        return acts;
    }, [canDelete]);

    /* Defensive role guard — <ProtectedRoute> already gates the route,
       but redirecting from here too means a vendor who somehow lands
       here gets bounced rather than seeing a half-rendered page. Placed
       after all hooks to keep the hooks order stable. */
    if (!canApprove) return <Navigate to="/unauthorized" replace />;

    return (
        <div className="page sales-page vaq-page">

            {/* KPI strip */}
            <section className="kpi-grid rise d1" style={{ marginBottom: 'var(--section-gap)' }}>
                <Kpi
                    label="Pending approval"
                    value={<span title={fullN(kpis.pending)}>{compactN(kpis.pending)}</span>}
                    hint="Submitted, waiting for action."
                    Icon={IconShield}
                    accent="var(--gold, #c5a572)"
                />
                <Kpi
                    label="Submitted today"
                    value={<span title={fullN(kpis.today)}>{compactN(kpis.today)}</span>}
                    hint="From the rows on this page."
                    Icon={IconBox}
                />
                <Kpi
                    label="Avg wait (this page)"
                    value={fmtWaitDuration(kpis.avgWaitMs)}
                    hint="Time since submission for visible items."
                    Icon={IconClock}
                />
                <Kpi
                    label="Top vendor by pending"
                    value={
                        <span title={kpis.topVendor || ''}>
                            {kpis.topVendor
                                ? `${(kpis.topVendor || '').slice(0, 16)}${kpis.topVendor.length > 16 ? '…' : ''}`
                                : '—'}
                        </span>
                    }
                    hint={kpis.topVendor ? `${kpis.topCount} pending` : 'No submissions yet.'}
                    Icon={IconBox}
                />
            </section>

            {/* Queue panel */}
            <section className="rise d2 panel" style={{ marginBottom: 'var(--section-gap)' }}>
                <div className="panel-head">
                    <h3>Queue</h3>
                </div>

                <EntityToolbar
                    search={(
                        <AppInput
                            value={q}
                            onChange={setQ}
                            placeholder="Search vendor, product name or tag…"
                            prefix={<IconSearch size={14} />}
                            aria-label="Search queue"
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
                                        if (pick) setSortBy(pick);
                                    },
                                }]}
                            />
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconRotate size={13} />}
                                loading={busy}
                                onClick={() => load(page)}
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

                {ready && (
                    <div className="stock-result-meta" style={{ margin: 'var(--space-2) 0' }}>
                        <span><strong>{fullN(total)}</strong> in queue</span>
                        {dQ && <span>matching “{dQ}”</span>}
                        <span>Showing {fullN(rows.length)} on this page</span>
                    </div>
                )}

                {loadingFirstPage && <EntitySkeletonList count={5} />}

                {showError && (
                    <EntityEmptyState
                        title="Could not load the queue"
                        hint={loadError}
                        action={(
                            <AppButton size="sm" variant="secondary" icon={<IconRotate size={13} />} onClick={() => load(page)}>
                                Retry
                            </AppButton>
                        )}
                    />
                )}

                {showEmpty && (
                    <EntityEmptyState
                        title="No products waiting for approval"
                        hint="When a vendor submits products, they'll appear here. Live updates."
                    />
                )}

                {rows.length > 0 && (
                    <>
                        <div className={`entity-list vaq-list${busy ? ' is-busy' : ''}`}
                             role="list"
                             style={{
                                display: 'flex', flexDirection: 'column',
                                gap: 'var(--space-2)',
                             }}>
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

                        {data.pagination?.total > 0 && (
                            <AppPagination
                                currentPage={data.pagination.page}
                                totalPages={data.pagination.pages}
                                totalItems={data.pagination.total}
                                pageSize={data.pagination.perPage}
                                onPageChange={setPage}
                                onPageSizeChange={(val) => { setPage(1); setPerPage(val); }}
                            />
                        )}
                    </>
                )}
            </section>

            {/* Bulk action bar */}
            <BulkActionBar
                selected={selected}
                totalAvailable={total}
                onClear={clearSelection}
                actions={bulkActions}
            />

            {/* ─── Single-item reject dialog ─── */}
            <ConfirmWithReasonDialog
                open={!!rejectOne}
                title={`Reject "${rejectOne?.name || ''}"?`}
                message="The vendor will see this note in their dashboard."
                reasonLabel="Reason for rejection"
                presets={REJECT_PRESETS}
                confirmLabel="Reject product"
                tone="danger"
                busy={busyAction[rejectOne?.id] === 'reject'}
                onCancel={() => setRejectOne(null)}
                onConfirm={async (reason) => {
                    const id = rejectOne.id;
                    setRejectOne(null);
                    await doReject(id, reason);
                }}
            />

            {/* ─── Single-item delete dialog (admin only) ─── */}
            <ConfirmWithReasonDialog
                open={!!deleteOne}
                title={`Delete "${deleteOne?.name || ''}"?`}
                message="Soft-deletes the product. Audit-logged."
                reasonLabel="Reason for deletion"
                presets={DELETE_PRESETS}
                confirmLabel="Delete product"
                tone="danger"
                busy={busyAction[deleteOne?.id] === 'delete'}
                onCancel={() => setDeleteOne(null)}
                onConfirm={async (reason) => {
                    const id = deleteOne.id;
                    setDeleteOne(null);
                    await doDelete(id, reason);
                }}
            />

            {/* ─── Bulk confirm dialog ─── */}
            <ConfirmWithReasonDialog
                open={!!bulkConfirm}
                title={bulkConfirm?.kind === 'delete'
                    ? `Delete ${bulkConfirm?.ids?.length || 0} products?`
                    : `Reject ${bulkConfirm?.ids?.length || 0} products?`}
                message={bulkConfirm?.kind === 'delete'
                    ? 'Soft-deletes all selected products. Audit-logged.'
                    : 'All selected vendors will see this note in their dashboards.'}
                reasonLabel="Reason"
                presets={bulkConfirm?.kind === 'delete' ? DELETE_PRESETS : REJECT_PRESETS}
                confirmLabel={bulkConfirm?.kind === 'delete' ? 'Delete all' : 'Reject all'}
                tone="danger"
                onCancel={() => setBulkConfirm(null)}
                onConfirm={async (reason) => {
                    const { kind, ids } = bulkConfirm || {};
                    setBulkConfirm(null);
                    if (kind === 'reject') await doBulkReject(ids, reason);
                    else if (kind === 'delete') await doBulkDelete(ids, reason);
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

            {/* ─── Photo preview (lightweight inline scrim — avoids adding
                  PhotoLightbox here so the page stays self-contained) ─── */}
            {photoView && (
                <div
                    className="modal-scrim"
                    onClick={() => setPhotoView(null)}
                    role="dialog"
                    aria-label="Photo preview"
                >
                    <div
                        className="vaq-photo-modal glass"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <button
                            type="button"
                            className="modal-x"
                            onClick={() => setPhotoView(null)}
                            aria-label="Close"
                        >
                            <IconX size={16} />
                        </button>
                        <img src={photoView.url} alt={photoView.alt || ''} />
                    </div>
                </div>
            )}

            {/* ─── Inline styles — kept local so we don't bloat the global
                  stylesheet for one page. Tokens only. ─── */}
            <style>{`
                .vaq-page kbd {
                    display: inline-block;
                    padding: 1px 6px;
                    border-radius: var(--radius-xs);
                    background: var(--surface);
                    border: 1px solid var(--border);
                    font-family: inherit;
                    font-size: 10px;
                    font-weight: 600;
                    color: var(--text-muted);
                    line-height: 1.4;
                }

                .vaq-list { contain: layout; }

                .vaq-card {
                    display: flex; flex-direction: column;
                    background: var(--surface);
                    border: var(--app-border-width) solid var(--border);
                    border-radius: var(--radius-md);
                    overflow: hidden;
                    transition: border-color 0.18s var(--ease-ios), box-shadow 0.18s var(--ease-ios);
                }
                .vaq-card:focus { outline: none; box-shadow: 0 0 0 2px var(--gold, #c5a572); }
                .vaq-card:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--gold, #c5a572); }
                .vaq-card.is-selected {
                    border-color: var(--gold, #c5a572);
                    box-shadow: inset 0 0 0 1px var(--gold, #c5a572);
                }

                .vaq-card__head {
                    display: grid;
                    grid-template-columns: auto 64px 1fr auto;
                    align-items: center;
                    gap: var(--space-2);
                    padding: var(--space-2) var(--space-3);
                    text-align: left;
                }

                .vaq-checkbox {
                    display: inline-flex; align-items: center; justify-content: center;
                    width: 18px; height: 18px; cursor: pointer;
                }
                .vaq-checkbox input { width: 16px; height: 16px; cursor: pointer; accent-color: var(--gold, #c5a572); }

                .vaq-card__thumb {
                    width: 64px; height: 64px; border-radius: var(--radius-xs);
                    overflow: hidden; background: var(--bg-soft);
                    border: 1px solid var(--border); padding: 0; cursor: zoom-in;
                    display: flex; align-items: center; justify-content: center;
                }
                .vaq-card__thumb img { width: 100%; height: 100%; object-fit: cover; }
                .vaq-card__thumb-empty {
                    font-size: 10px; color: var(--text-muted); text-align: center; padding: 0 4px;
                }

                .vaq-card__main {
                    background: transparent; border: none; padding: 0; text-align: left;
                    display: flex; flex-direction: column; gap: 2px;
                    cursor: pointer; min-width: 0;
                }
                .vaq-card__main strong {
                    font-size: var(--fs-body);
                    color: var(--text);
                    line-height: 1.25;
                    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
                }
                .vaq-card__sub {
                    display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
                    font-size: var(--fs-label, 11px); color: var(--text-muted);
                }

                .vaq-card__actions {
                    display: flex; align-items: center; gap: 6px;
                }
                .vaq-card__chev {
                    width: 28px; height: 28px; border-radius: var(--radius-xs);
                    background: transparent; border: 1px solid var(--border);
                    color: var(--text-muted); cursor: pointer;
                    display: inline-flex; align-items: center; justify-content: center;
                }
                .vaq-card.is-open .vaq-card__chev { transform: rotate(180deg); }

                .vaq-card__last-reason {
                    margin: 0 var(--space-3) var(--space-2);
                    padding: var(--space-1-5, 6px) var(--space-2);
                    background: rgba(239, 68, 68, 0.08);
                    border-left: 3px solid var(--danger);
                    border-radius: var(--radius-xs);
                    font-size: var(--fs-label, 11px);
                    color: var(--text);
                    font-style: italic;
                }

                .vaq-card__body { overflow: hidden; }
                .vaq-card__body-inner {
                    padding: var(--space-3);
                    border-top: 1px dashed var(--border);
                    background: var(--bg-soft);
                }

                .vaq-card__details {
                    display: grid; gap: var(--space-3);
                    grid-template-columns: minmax(0, 1fr);
                }
                @media (min-width: 768px) {
                    .vaq-card__details {
                        grid-template-columns: 1fr 1fr 1fr;
                        align-items: start;
                    }
                }

                .vaq-card__photos {
                    display: flex; flex-wrap: wrap; gap: 6px;
                }
                .vaq-card__photos-empty {
                    font-size: var(--fs-label, 11px); color: var(--text-muted);
                    padding: var(--space-2);
                }
                .vaq-card__photo-thumb {
                    width: 72px; height: 72px; border-radius: var(--radius-xs);
                    overflow: hidden; background: var(--bg-soft);
                    border: 1px solid var(--border); padding: 0; cursor: zoom-in; flex-shrink: 0;
                }
                .vaq-card__photo-thumb img { width: 100%; height: 100%; object-fit: cover; }

                .vaq-card__specs h4 {
                    margin: 0 0 var(--space-1-5, 6px); font-size: var(--fs-label, 11px);
                    color: var(--text-muted); font-weight: 600; letter-spacing: 0.05em;
                    text-transform: uppercase;
                }
                .vaq-card__specs dl { margin: 0; display: grid; gap: 4px; }
                .vaq-spec-row {
                    display: grid; grid-template-columns: minmax(80px, max-content) 1fr;
                    gap: var(--space-2); font-size: var(--fs-label, 11px);
                }
                .vaq-spec-row dt { color: var(--text-muted); }
                .vaq-spec-row dd { margin: 0; color: var(--text); }

                .vaq-card__body-foot {
                    margin-top: var(--space-3);
                    padding-top: var(--space-2);
                    border-top: 1px dashed var(--border);
                    display: flex; justify-content: space-between; align-items: center;
                    flex-wrap: wrap; gap: var(--space-2);
                }
                .vaq-card__kbd-hint {
                    font-size: 10px; color: var(--text-muted);
                    display: inline-flex; gap: 4px; align-items: center; flex-wrap: wrap;
                }

                .vaq-photo-modal {
                    position: relative;
                    max-width: min(90vw, 800px);
                    max-height: 90vh;
                    background: var(--surface);
                    border-radius: var(--radius-md);
                    padding: var(--space-2);
                    overflow: hidden;
                }
                .vaq-photo-modal img {
                    max-width: 100%; max-height: 84vh; display: block; border-radius: var(--radius-xs);
                }

                @media (max-width: 640px) {
                    .vaq-card__head {
                        grid-template-columns: auto 1fr;
                        grid-template-rows: auto auto auto;
                        gap: var(--space-2);
                    }
                    .vaq-card__thumb { grid-column: 2; grid-row: 1; width: 56px; height: 56px; }
                    .vaq-card__main  { grid-column: 1 / -1; grid-row: 2; }
                    .vaq-card__actions {
                        grid-column: 1 / -1; grid-row: 3;
                        flex-wrap: wrap; justify-content: flex-start;
                    }
                }
            `}</style>
        </div>
    );
};

export default VendorApprovalQueue;
