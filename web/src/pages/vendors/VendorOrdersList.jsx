/* Vendor Orders list — vendor mode (sees only own) vs manager mode
 * (cross-vendor). Detects via useAuth().user.role === 'vendor'.
 *
 * W6-03 rebuild:
 *   - Status strip of clickable KpiCards. A count is a fact: until the stats
 *     call succeeds every tile reads "—", with one notice and a Retry. Tiles
 *     stay clickable as filters while the counts are unknown.
 *   - AppFilterBar (search debounced 300ms, AppDatePicker range with
 *     cross-bounds, status / vendor / showroom popover) so phones get the
 *     filter drawer instead of a wrapped toolbar.
 *   - Status and date filters are read from and written to the URL, so the
 *     dashboard drill-through (?status=…&from=…&to=…) lands filtered and a
 *     reload keeps the view. Staff also carry the Ageing grid's drill (U253):
 *     age_basis with age_min / age_max or age_undated, and branch_id, each a
 *     removable chip. The server validates the combination and its refusal
 *     reads as a plain error with a way to clear the age filter.
 *   - AppDataTable with a real <table>, an Open action and a mobile card —
 *     the old rows were <button role="row"> with cells nested inside.
 *   - Staff rows carry the receipt picture: outstanding pieces and the
 *     receipt state, because "Completed" is commercial completion, not stock.
 *   - Selection (visible page or every matching order), a BulkActionBar
 *     "Cancel N orders", an eligibility preview with ineligible reasons, and
 *     a result panel listing what was skipped and why.
 *   - Every date renders in Asia/Kolkata, whatever the browser's timezone.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { orgApi } from '../../api/org.js';
import { queryClient, invalidateOrderCapacityViews } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppButton, AppDataTable, AppDatePicker, AppFilterBar, AppSearchBar,
    BulkActionBar, EntityFilterPopover, KpiCard, SelectableKpi,
} from '../../components/shared/index.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmWithReasonDialog } from '../../components/ui/ConfirmWithReasonDialog.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    IconBox, IconCheck, IconClock, IconDownload, IconEye, IconRefresh, IconRotate,
    IconShield, IconTruck, IconX,
} from '../../components/ui/Icons.jsx';
import { compactN, fullN } from '../../utils/numberFormat.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { OrderPeekDrawer } from '../../components/vendor/OrderPeekDrawer.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadBlob, readBlobError } from '../../utils/workbookDownload.js';
import { isShowroomOrderRole } from '../../utils/permissions.js';

import '../../styles/vendors-pages.css';

/* Every status a staff user may filter by. The vendor set below drops the
   ones that only exist before the order reaches them. */
const STATUS_OPTIONS = [
    { value: 'pending_approval',     label: 'Pending Approval' },
    { value: 'draft_cart',           label: 'Draft Cart' },
    { value: 'sent_to_vendor',       label: 'Sent to Vendor' },
    { value: 'confirmed_by_vendor',  label: 'Confirmed' },
    /* Owner decision (seventh batch): the vendor records a dispatch, and the
       pieces are in transit until a receipt is verified in stock. */
    { value: 'dispatched',           label: 'Dispatched · in transit' },
    { value: 'rejected_by_vendor',   label: 'Rejected by Vendor' },
    { value: 'rejected_by_approver', label: 'Rejected' },
    { value: 'cancelled_by_manager', label: 'Cancelled' },
    { value: 'completed',            label: 'Completed' },
];
const VENDOR_STATUS_VALUES = [
    'sent_to_vendor', 'confirmed_by_vendor', 'dispatched',
    'completed', 'rejected_by_vendor', 'cancelled_by_manager',
];

/* Locked order-state tones (vnx-pill, vendors-pages.css): draft and
   cancelled neutral · pending approval waiting (the warn chip, D-tokens-9;
   no status pill is gold) · sent warning · confirmed
   info · dispatched transit (the filled info pill, so it never reads as
   Confirmed) · completed success · rejected danger. The same map as
   VendorOrderDetail.jsx and the peek drawer. */
const STATUS_TONE = {
    pending_approval:     'waiting',
    rejected_by_approver: 'danger',
    draft_cart:           'neutral',
    sent_to_vendor:       'warning',
    confirmed_by_vendor:  'info',
    dispatched:           'transit',
    rejected_by_vendor:   'danger',
    cancelled_by_manager: 'neutral',
    completed:            'success',
};

/* Statuses a cancellation can act on at all. The server re-checks every one
   under its lock and the preview explains each refusal; this only keeps the
   checkbox off rows nobody could ever cancel. */
const CANCELLABLE_STATUSES = ['draft_cart', 'pending_approval', 'sent_to_vendor'];

/* Roles as a person would say them, for the "Placed by" second line. */
const ROLE_LABEL = {
    super_admin: 'Super Admin', admin: 'Admin', inventory: 'Inventory',
    branch_manager: 'Branch Manager', manager: 'Manager',
    floor_manager: 'Floor Manager', user: 'RSO',
};

const RECEIPT_STATE_TONE = {
    awaiting_receipt:      'warning',
    partially_received:    'warning',
    awaiting_verification: 'waiting',
    awaiting_stock_proof:  'waiting',
    exception:             'danger',
    reconciled:            'success',
    /* U200 (d): recorded by a reviewer as already in stock, no receipt behind it. */
    represented_in_stock:  'success',
    not_applicable:        'neutral',
};

/* Age bases the Ageing grid drills with (vendorOrder.service.js
   ORDER_AGE_BASES), in words: "Aged 8–15 days since sent". Receipt bases
   select orders holding a receipt in that state. */
const AGE_BASES = {
    created_at:    { since: 'created', noun: 'created date', only: 'Created date recorded' },
    submitted_at:  { since: 'submitted for approval', noun: 'submitted date', only: 'Submitted for approval' },
    sent_at:       { since: 'sent', noun: 'sent date', only: 'Sent date recorded' },
    confirmed_at:  { since: 'confirmed', noun: 'confirmed date', only: 'Confirmed date recorded' },
    dispatched_at: { since: 'dispatched', noun: 'dispatch date', only: 'Dispatch date recorded' },
    completed_at:  { since: 'completed', noun: 'completed date', only: 'Completed date recorded' },
    received_at:   { since: 'the receipt was recorded', noun: 'receipt date', only: 'Receipt awaiting verification' },
    verified_at:   { since: 'the receipt was verified', noun: 'verification date', only: 'Verified receipt awaiting stock' },
};

/* The age filter as the URL states it. Unknown or contradictory values are
   kept as given so the server's own refusal explains them, never silently
   dropped into a different set of orders. */
const readAgeFilter = (params) => {
    const basis = String(params.get('age_basis') ?? '').trim();
    const min = String(params.get('age_min') ?? '').trim();
    const max = String(params.get('age_max') ?? '').trim();
    const undated = String(params.get('age_undated') ?? '').trim().toLowerCase();
    const clean = (value) => (/^\d{1,5}$/.test(value) ? value : '');
    const filter = {
        basis: /^[a-z_]{1,40}$/.test(basis) ? basis : '',
        min: clean(min),
        max: clean(max),
        undated: undated === 'true',
    };
    return filter.basis || filter.min || filter.max || filter.undated ? filter : null;
};
const ageParams = (age) => {
    if (!age) return {};
    const params = {};
    if (age.basis) params.age_basis = age.basis;
    if (age.min) params.age_min = age.min;
    if (age.max) params.age_max = age.max;
    if (age.undated) params.age_undated = 'true';
    return params;
};
const ageChipLabel = (age) => {
    const basis = AGE_BASES[age.basis];
    const since = basis?.since || age.basis || 'an unstated date';
    if (age.undated) return `No ${basis?.noun || 'date'} recorded`;
    if (age.min && age.max) return `Aged ${age.min}–${age.max} days since ${since}`;
    if (age.min) return `Aged ${age.min}+ days since ${since}`;
    if (age.max) return `Aged up to ${age.max} days since ${since}`;
    return basis?.only || `Age measured from ${age.basis}`;
};

const SEARCH_DEBOUNCE_MS = 300;
const PREVIEW_NAME_LIMIT = 20;
const REASON_LIST_LIMIT = 50;

/* The business timezone is Asia/Kolkata, never the browser's. A vendor in
   Dubai and an approver in Indore read the same order time. */
const IST_DAY = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' });
const IST_TIME = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
const IST_YMD = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });

const asDate = (value) => {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
};
const fmtDay = (value) => {
    const date = asDate(value);
    return date ? IST_DAY.format(date) : '—';
};
/* Date AND time: "when did the showroom raise this" is half the question the
   Orders page has to answer, and a bare date cannot answer it. */
const fmtDayTime = (value) => {
    const date = asDate(value);
    return date ? `${IST_DAY.format(date)} · ${IST_TIME.format(date)}` : '—';
};
const todayIst = () => IST_YMD.format(new Date());
const isYmd = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ''));

const knownPcs = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const StatusPill = ({ row }) => (
    <span className={`vnx-pill vnx-pill--${STATUS_TONE[row.status] || 'neutral'}`}>
        {row.status_display}
    </span>
);

/* Outstanding pieces and the receipt state, side by side. Unknown stays
   unknown: an order with no commitment rows shows nothing, never "0 pcs". */
const ReceiptCell = ({ row }) => {
    const outstanding = knownPcs(row.outstanding_pcs);
    const state = row.receipt_state;
    if (outstanding === null && !state) return <span className="vnx-muted">—</span>;
    return (
        <span className="vnx-entity__col">
            {state && (
                <span className={`vnx-pill vnx-pill--${RECEIPT_STATE_TONE[state] || 'neutral'}`}>
                    {row.receipt_state_label || state}
                </span>
            )}
            {outstanding !== null && (
                <span className="vnx-entity__sub" title={`${fullN(outstanding)} pcs ordered but not yet reflected in stock`}>
                    {outstanding > 0 ? `${fullN(outstanding)} pcs outstanding` : 'Nothing outstanding'}
                </span>
            )}
        </span>
    );
};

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
                        <span>{renderLead(item)}</span>
                        <span>{renderDetail(item)}</span>
                    </div>
                ))}
                {moreCount > 0 && <div className="vp-bulk-photo__more">… {fullN(moreCount)} more</div>}
            </div>
        )}
    </section>
);

const CancelReviewBody = ({ review }) => {
    if (!review) return null;
    if (review.status === 'loading') {
        return (
            <div className="vp-bulk-photo" aria-busy="true">
                <p className="vp-bulk-photo__hint" role="status">
                    Checking which of the {fullN(review.ids.length)} selected orders can be cancelled…
                </p>
            </div>
        );
    }
    if (review.status === 'error') {
        return (
            <div className="vnx-empty" role="alert">
                <strong>Could not check the selection</strong>
                {review.error}
            </div>
        );
    }
    const eligible = review.preview?.eligible || [];
    const ineligible = review.preview?.ineligible || [];

    if (review.status === 'done') {
        const cancelled = review.result?.cancelled || [];
        const skipped = review.result?.skipped || [];
        const failed = review.result?.failed || [];
        return (
            <div className="vp-bulk-photo">
                <div className="vp-bulk-photo__stats">
                    <ReviewStat label="Cancelled" value={cancelled.length} />
                    <ReviewStat label="Skipped" value={skipped.length} />
                    <ReviewStat label="Failed" value={failed.length} />
                </div>
                <ReviewList
                    title={`Skipped (${fullN(skipped.length)})`}
                    items={skipped.slice(0, REASON_LIST_LIMIT)}
                    moreCount={skipped.length - REASON_LIST_LIMIT}
                    renderLead={(item) => item.order_no || `Order #${item.id}`}
                    renderDetail={(item) => item.reason_label || item.reason_code}
                    emptyText="Every eligible order was cancelled."
                />
                <ReviewList
                    title={`Failed (${fullN(failed.length)})`}
                    items={failed.slice(0, REASON_LIST_LIMIT)}
                    moreCount={failed.length - REASON_LIST_LIMIT}
                    renderLead={(item) => item.order_no || `Order #${item.id}`}
                    renderDetail={(item) => item.message}
                    emptyText="Nothing failed."
                />
            </div>
        );
    }

    return (
        <div className="vp-bulk-photo">
            <div className="vp-bulk-photo__stats">
                <ReviewStat label="Selected" value={review.ids.length} />
                <ReviewStat label="Can cancel" value={eligible.length} />
                <ReviewStat label="Will be kept" value={ineligible.length} />
            </div>
            <ReviewList
                title={eligible.length > PREVIEW_NAME_LIMIT
                    ? `Will be cancelled — first ${PREVIEW_NAME_LIMIT} of ${fullN(eligible.length)}`
                    : `Will be cancelled (${fullN(eligible.length)})`}
                items={eligible.slice(0, PREVIEW_NAME_LIMIT)}
                renderLead={(item) => item.order_no || `Order #${item.id}`}
                renderDetail={(item) => `${item.status_display}${knownPcs(item.outstanding_pcs) ? ` · ${fullN(item.outstanding_pcs)} pcs outstanding` : ''}`}
                emptyText="None of the selected orders can be cancelled right now."
            />
            <ReviewList
                title={`Will be kept (${fullN(ineligible.length)})`}
                items={ineligible.slice(0, REASON_LIST_LIMIT)}
                moreCount={ineligible.length - REASON_LIST_LIMIT}
                renderLead={(item) => item.order_no || `Order #${item.id}`}
                renderDetail={(item) => item.reason_label || item.reason_code}
                emptyText="Every selected order can be cancelled."
            />
        </div>
    );
};

export const VendorOrdersList = () => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';
    const isShowroom = isShowroomOrderRole(user);
    const canFilterVendors = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'].includes(user?.role);
    /* Every staff ordering role may cancel something (the matrix decides what);
       vendors never cancel. */
    const canCancel = !isVendor;
    const navigate = useNavigate();

    usePageHeaderSet({
        label: isVendor ? 'Vendor Portal' : 'Vendors',
        title: isVendor ? 'Orders Received' : 'Vendor Orders',
        tag: isVendor
            ? 'Orders sent to you by showroom managers. Confirm or reject — they wait on your action.'
            : isShowroom
                ? 'Orders raised by your showroom. Head office approves each one before the vendor is notified.'
                : 'Catalog drafts and What Is Sold replacement orders across vendors. Showroom orders wait here for your approval before the vendor sees them.',
    });

    const statusOptions = useMemo(
        () => (isVendor ? STATUS_OPTIONS.filter((option) => VENDOR_STATUS_VALUES.includes(option.value)) : STATUS_OPTIONS),
        [isVendor],
    );

    /* ─── Filters, seeded from the URL (dashboard drill-through) ─── */
    const [searchParams, setSearchParams] = useSearchParams();
    const seed = useRef(null);
    if (seed.current === null) {
        const urlStatus = searchParams.get('status');
        const urlVendor = searchParams.get('vendor_id');
        const urlBranch = searchParams.get('branch_id');
        seed.current = {
            status: statusOptions.some((option) => option.value === urlStatus) ? [urlStatus] : [],
            from: isYmd(searchParams.get('from')) ? searchParams.get('from') : '',
            to: isYmd(searchParams.get('to')) ? searchParams.get('to') : '',
            vendor: !isVendor && /^\d+$/.test(String(urlVendor ?? '')) ? [String(urlVendor)] : [],
            /* Staff only: the vendor list never filters by showroom or age
               (listMine reads only q, status and dates). */
            branch: !isVendor && /^\d+$/.test(String(urlBranch ?? '')) ? [String(urlBranch)] : [],
            age: isVendor ? null : readAgeFilter(searchParams),
            outstanding: searchParams.get('outstanding') === 'true',
        };
    }

    const [q, setQ]                 = useState('');
    const [dq, setDq]               = useState('');
    const [statusF, setStatusF]     = useState(seed.current.status);
    const [vendorF, setVendorF]     = useState(seed.current.vendor);
    const [branchF, setBranchF]     = useState(seed.current.branch);
    /* { basis, min, max, undated } from the Ageing grid drill, or null. */
    const [ageF, setAgeF]           = useState(seed.current.age);
    const [dateFrom, setDateFrom]   = useState(seed.current.from);
    const [dateTo, setDateTo]       = useState(seed.current.to);
    /* The "Awaiting receipt" tile: completed orders whose pieces have not
       reached stock. Staff only — vendors never see the receipt picture. */
    const [awaitingReceipt, setAwaitingReceipt] = useState(!isVendor && seed.current.outstanding);
    const [page, setPage]           = useState(1);
    const [peekId, setPeekId]       = useState(null);
    /* Download XLSX (owner decision, thirteenth batch, ref CLEANUP-R4-G1-FU1).
       The ref is the single-flight guard: `exporting` only paints the button. */
    const [exporting, setExporting] = useState(false);
    const exportingRef              = useRef(false);

    /* ─── Selection and bulk cancellation ─── */
    const [selected, setSelected] = useState(() => new Set());
    const [selectionSnapshot, setSelectionSnapshot] = useState(null);
    const [selectingAll, setSelectingAll] = useState(false);
    const [cancelReview, setCancelReview] = useState(null);
    const [reasonOpen, setReasonOpen] = useState(false);
    const [bulkBusy, setBulkBusy] = useState(null);
    const bulkBusyRef = useRef(null);
    const reviewTokenRef = useRef(0);

    const userIdRef = useRef(user?.id);
    userIdRef.current = user?.id;

    /* One request per pause in typing, not one per keystroke. */
    useEffect(() => {
        const timer = setTimeout(() => setDq(q.trim()), SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [q]);

    /* Status and dates are part of the address: a drill-through lands filtered,
       a reload keeps the view, and Back returns to it. */
    useEffect(() => {
        const next = new URLSearchParams(searchParams);
        const put = (key, value) => { if (value) next.set(key, value); else next.delete(key); };
        put('status', statusF[0] || '');
        put('from', dateFrom);
        put('to', dateTo);
        put('vendor_id', isVendor ? '' : (vendorF[0] || ''));
        put('branch_id', isVendor ? '' : (branchF[0] || ''));
        put('outstanding', awaitingReceipt ? 'true' : '');
        const age = isVendor ? {} : ageParams(ageF);
        for (const key of ['age_basis', 'age_min', 'age_max', 'age_undated']) put(key, age[key] || '');
        if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
    }, [statusF, dateFrom, dateTo, vendorF, branchF, ageF, awaitingReceipt, isVendor, searchParams, setSearchParams]);

    /* Vendor list for the filter (manager-only, cached read). */
    const vendorsQ = useApiQuery(
        ['vendors', 'lookup'],
        () => vendorApi.lookup(),
        { enabled: canFilterVendors },
    );
    const vendors = canFilterVendors ? (vendorsQ.data?.data || []) : [];

    /* Showroom list for the branch filter. orgApi.branchesLookup is the roster
       (is_active branches, already RBAC-scoped server-side), not a DISTINCT over
       vendors.orders — a showroom that has never ordered still appears, and
       picking it shows the empty state rather than vanishing. */
    const branchesQ = useApiQuery(
        ['org', 'branches', 'lookup'],
        () => orgApi.branchesLookup(),
        { enabled: !isVendor },
    );
    const branchOptions = useMemo(
        () => (branchesQ.data || []).map((branch) => ({
            value: String(branch.id),
            label: branch.name ? `${branch.code} · ${branch.name}` : branch.code,
        })),
        [branchesQ.data],
    );
    /* Derived from the roster, not the role: a manager with one showroom sees
       no filter, an admin over many does. */
    const canFilterBranches = !isVendor && branchOptions.length > 1;

    const listParams = useMemo(() => {
        const params = {
            q: dq,
            status: statusF,
            page,
            perPage: PAGINATION_PAGE_SIZE,
            date_from: dateFrom,
            date_to: dateTo,
        };
        if (!isVendor && vendorF.length) params.vendor_id = vendorF[0];
        if (!isVendor && branchF.length) params.branch_id = branchF[0];
        if (!isVendor) Object.assign(params, ageParams(ageF));
        if (!isVendor && awaitingReceipt) { params.status = ['completed']; params.outstanding = 'true'; }
        return params;
    }, [dq, statusF, page, dateFrom, dateTo, isVendor, vendorF, branchF, ageF, awaitingReceipt]);

    /* Orders list read (React Query). placeholderData keeps the current page
       visible (never null-flashed) during the silent refetches the SSE handler
       and the peek drawer trigger. */
    /* A refused filter (the server answers 422 with a sentence, e.g. an
       undated age with a day range) must read as that sentence, not as
       "Request failed", so the read rethrows the server's own message. */
    const listQ = useApiQuery(
        ['vendors', 'orders', { mine: isVendor, ...listParams }],
        () => (isVendor ? vendorOrderApi.listMine : vendorOrderApi.list)(listParams)
            .catch((error) => { throw new Error(getApiErrorMessage(error, 'Orders could not be loaded. Try again.')); }),
        { placeholderData: (prev) => prev },
    );
    const data = listQ.data ?? {
        data: [],
        pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    };
    const busy = listQ.isFetching;
    const rows = data.data || [];

    /* The tiles carry the same filters as the table, minus the status they
       count — otherwise the two disagree the moment someone picks a showroom
       or types a search. */
    const statsParams = useMemo(() => {
        const params = { q: dq, date_from: dateFrom, date_to: dateTo };
        if (!isVendor && vendorF.length) params.vendor_id = vendorF[0];
        if (!isVendor && branchF.length) params.branch_id = branchF[0];
        if (!isVendor) Object.assign(params, ageParams(ageF));
        return params;
    }, [dq, dateFrom, dateTo, isVendor, vendorF, branchF, ageF]);
    const statsQ = useApiQuery(
        ['vendors', 'order-stats', { mine: isVendor, ...statsParams }],
        () => (isVendor ? vendorOrderApi.statsMine() : vendorOrderApi.stats(statsParams)),
    );
    /* A failed count is unknown, not zero. */
    const statsReady = !!statsQ.data;
    const counts = statsQ.data?.counts || {};
    const awaitingReceiptCount = statsQ.data?.receipts?.completed_awaiting_receipt ?? null;

    const load = useCallback(() => { listQ.refetch(); statsQ.refetch(); }, [listQ.refetch, statsQ.refetch]);

    /* ─── Download XLSX (staff only) ────────────────────────────────────
       Owner decision, thirteenth batch, ref CLEANUP-R4-G1-FU1: the staff
       order export (GET /api/vendors/orders/export.xlsx) was only offered on
       /vendors/dashboard, which branch managers, managers and floor managers
       cannot open — though exportPolicy's staffVendorOrders already admits
       them. It now sits on this toolbar.

       STAFF MODE ONLY, on the page's own `isVendor` check — never a new role
       list. A vendor's own export lives on their dashboard (U253) and their
       list must not offer a staff sheet.

       The sheet is exactly what is on screen: the SAME filters the list query
       sends, minus page and perPage (the export is the whole window, not a
       page). The server re-applies its own scope, so nothing widens here. */
    const exportParams = useMemo(() => {
        const { page: _page, perPage: _perPage, ...rest } = listParams;
        return rest;
    }, [listParams]);

    const exportOrders = async () => {
        if (exportingRef.current) return;
        exportingRef.current = true;
        setExporting(true);
        const toastId = toast.loading('Preparing the order export…');
        try {
            const blob = await vendorOrderApi.exportList(exportParams);
            downloadBlob(blob, `vendor-orders-${todayIst()}.xlsx`);
            toast.success('Order export downloaded.', { id: toastId });
        } catch (error) {
            /* A refused blob export carries its reason INSIDE the downloaded
               body (GAP-11), so it is decoded before it is read out. */
            toast.error(getApiErrorMessage(await readBlobError(error), 'Download failed.'), { id: toastId });
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    };


    /* ── Live order events ──────────────────────────────────────────────
       A short toast for the events that matter to this role, then a silent
       refetch: every status transition can change counts and ordering. */
    const handleOrderEvent = useCallback((envelope) => {
        const type = envelope?.type;
        const payload = envelope?.payload || {};
        const orderNo = payload.order_no || `#${payload.order_id}`;

        if (isVendor) {
            const isMine = payload.vendor_id != null && payload.vendor_id === userIdRef.current;
            if (!isMine) return; // defensive
            if (type === 'order.sent_to_vendor') {
                toast.success(`New order received — ${orderNo}`, { duration: 6000 });
            } else if (type === 'order.cancelled_by_manager') {
                toast(`Order ${orderNo} was cancelled — review the reason.`, { duration: 6000 });
            }
        } else if (isShowroom) {
            /* staff:orders IS branch-scoped on the server (every publish passes
               its branch). This client filter is defence in depth, not the
               guarantee. */
            const mine = payload.branch_id == null
                || (user?.branch_ids || []).map(Number).includes(Number(payload.branch_id));
            if (!mine) return;
            if (type === 'order.approved') {
                toast.success(`Order ${orderNo} approved — sent to ${payload.vendor_name || 'the vendor'}.`, { duration: 6000 });
            } else if (type === 'order.rejected_by_approver') {
                toast(`Order ${orderNo} was not approved — open it to read the reason.`, { duration: 7000 });
            } else if (type === 'order.confirmed_by_vendor') {
                toast.success(`Vendor confirmed order ${orderNo}`, { duration: 5000 });
            }
        } else {
            if (type === 'order.pending_approval') {
                toast(`${payload.branch_code || 'A showroom'} raised order ${orderNo} — needs approval.`, { duration: 6000 });
            } else if (type === 'order.confirmed_by_vendor') {
                toast.success(`Vendor confirmed order ${orderNo}`, { duration: 5000 });
            } else if (type === 'order.rejected_by_vendor') {
                toast(`Vendor rejected order ${orderNo} — review the reason.`, { duration: 6000 });
            }
        }
        load();
    }, [isVendor, isShowroom, user?.branch_ids, load]);

    useRealTimeEvents(
        [
            'order.pending_approval',
            'order.approved',
            'order.rejected_by_approver',
            'order.sent_to_vendor',
            'order.confirmed_by_vendor',
            'order.rejected_by_vendor',
            'order.dispatched',
            'order.cancelled_by_manager',
            /* A partial line cancellation releases committed pieces without
               moving the order's status: the rows, the tiles and the outstanding
               pieces all change, so the list must refetch for it too. */
            'order.lines_cancelled',
            'order.completed',
        ],
        handleOrderEvent,
    );

    const clearSelection = useCallback(() => {
        setSelected(new Set());
        setSelectionSnapshot(null);
    }, []);

    /* A filter edit changes what the page shows: a hidden selection must not
       survive it. */
    useEffect(() => {
        clearSelection();
        setPage(1);
    }, [dq, statusF, vendorF, branchF, ageF, dateFrom, dateTo, awaitingReceipt, clearSelection]);

    /* A mutation or live update can remove the last row of the last page.
       Reconcile only after the response settles. */
    useEffect(() => {
        if (!listQ.data || listQ.isFetching) return;
        const responsePage = Math.max(1, Number.parseInt(data.pagination?.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(data.pagination?.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [data.pagination?.page, data.pagination?.pages, listQ.data, listQ.isFetching, page]);

    const toggleStatus = (value) => {
        setPage(1);
        setAwaitingReceipt(false);
        /* The synthetic "all" key clears the status filter outright; clicking a
           real status again deselects it. */
        if (value === '__all__') { setStatusF([]); return; }
        setStatusF((prev) => (prev.length === 1 && prev[0] === value ? [] : [value]));
    };
    const toggleAwaitingReceipt = () => {
        setPage(1);
        setStatusF([]);
        setAwaitingReceipt((prev) => !prev);
    };

    const openPeek = (id) => setPeekId(id);
    const closePeek = () => setPeekId(null);

    const filterGroups = useMemo(() => [
        {
            key: 'status', label: 'Status', shortLabel: 'Status',
            options: statusOptions, selected: statusF,
            onChange: (next) => { setPage(1); setAwaitingReceipt(false); setStatusF(next.slice(-1)); },
        },
        ...(canFilterVendors ? [{
            key: 'vendor_id', label: 'Vendor', shortLabel: 'Vendor',
            options: vendors.map((vendor) => ({ value: String(vendor.id), label: vendor.vendor_name })),
            selected: vendorF,
            onChange: (next) => { setPage(1); setVendorF(next.slice(-1)); },
        }] : []),
        ...(canFilterBranches ? [{
            key: 'branch_id', label: 'Showroom', shortLabel: 'Showroom',
            options: branchOptions, selected: branchF,
            /* Only one branch_id reaches the API, so collapse to the latest
               pick — otherwise a second chip appears and is quietly ignored. */
            onChange: (next) => { setPage(1); setBranchF(next.slice(-1)); },
        }] : []),
    ], [statusOptions, statusF, vendorF, vendors, canFilterVendors, branchF, branchOptions, canFilterBranches]);

    const activeFilters = useMemo(() => {
        const chips = [];
        if (q.trim()) chips.push({ key: 'q', label: `Search: ${q.trim()}`, onRemove: () => setQ('') });
        if (statusF.length) {
            const option = statusOptions.find((entry) => entry.value === statusF[0]);
            chips.push({ key: 'status', label: option?.label || statusF[0], onRemove: () => setStatusF([]) });
        }
        if (awaitingReceipt) chips.push({ key: 'outstanding', label: 'Awaiting receipt', onRemove: () => setAwaitingReceipt(false) });
        if (vendorF.length) {
            const vendor = vendors.find((entry) => String(entry.id) === vendorF[0]);
            chips.push({ key: 'vendor', label: vendor?.vendor_name || `Vendor ${vendorF[0]}`, onRemove: () => setVendorF([]) });
        }
        if (branchF.length) {
            const branch = branchOptions.find((entry) => entry.value === branchF[0]);
            chips.push({ key: 'branch', label: branch?.label || `Showroom ${branchF[0]}`, onRemove: () => setBranchF([]) });
        }
        if (ageF) chips.push({ key: 'age', label: ageChipLabel(ageF), onRemove: () => setAgeF(null) });
        if (dateFrom) chips.push({ key: 'from', label: `From ${dateFrom}`, onRemove: () => setDateFrom('') });
        if (dateTo) chips.push({ key: 'to', label: `To ${dateTo}`, onRemove: () => setDateTo('') });
        return chips;
    }, [q, statusF, statusOptions, awaitingReceipt, vendorF, vendors, branchF, branchOptions, ageF, dateFrom, dateTo]);

    const resetFilters = () => {
        setQ('');
        setStatusF([]);
        setVendorF([]);
        setBranchF([]);
        setAgeF(null);
        setDateFrom('');
        setDateTo('');
        setAwaitingReceipt(false);
        setPage(1);
    };
    const hasFilters = activeFilters.length > 0;

    const baseDetailPath = isVendor ? '/vendor/orders' : '/vendors/orders';

    /* ─── Status tiles ─── */
    const tileDefs = isVendor
        ? [
            { key: '__all__',             label: 'All Orders',         accent: 'indigo',  Icon: IconBox,    hint: 'Every order you have received' },
            { key: 'sent_to_vendor',      label: 'New (Awaiting You)', accent: 'amber',   Icon: IconClock,  hint: 'Confirm or reject these now' },
            { key: 'confirmed_by_vendor', label: 'In Progress',        accent: 'blue',    Icon: IconRotate, hint: 'Being fulfilled by you' },
            { key: 'dispatched',          label: 'Dispatched',         accent: 'blue',    Icon: IconTruck,  hint: 'In transit to the showroom' },
            { key: 'completed',           label: 'Completed',          accent: 'emerald', Icon: IconCheck,  hint: 'Closed commercially — receipt may be pending' },
            { key: 'rejected_by_vendor',  label: 'Rejected',           accent: 'rose',    Icon: IconX,      hint: 'Declined — reason on file' },
        ]
        : isShowroom
            ? [
                { key: '__all__',             label: 'All Orders',        accent: 'indigo',  Icon: IconBox,    hint: 'Every order your showroom raised' },
                { key: 'pending_approval',    label: 'Awaiting Approval', accent: 'violet',  Icon: IconShield, hint: 'Waiting on head office' },
                { key: 'sent_to_vendor',      label: 'Sent to Vendor',    accent: 'amber',   Icon: IconClock,  hint: 'Approved — now with the vendor' },
                { key: 'confirmed_by_vendor', label: 'Confirmed',         accent: 'blue',    Icon: IconRotate, hint: 'Vendor in production' },
                { key: 'dispatched',          label: 'Dispatched',        accent: 'blue',    Icon: IconTruck,  hint: 'In transit — pieces still committed' },
                { key: 'completed',           label: 'Completed',         accent: 'emerald', Icon: IconCheck,  hint: 'Vendor marked complete — receipt may be pending' },
                { key: '__awaiting_receipt__', label: 'Awaiting receipt', accent: 'amber',   Icon: IconTruck,  hint: 'Completed, pieces not yet in stock' },
            ]
            : [
                { key: '__all__',             label: 'All Orders',       accent: 'indigo',  Icon: IconBox,    hint: 'Every order across vendors' },
                { key: 'pending_approval',    label: 'Pending Approval', accent: 'violet',  Icon: IconShield, hint: 'Showroom orders waiting on you' },
                /* KpiCard accents are legacy names mapped to semantic tones
                   (KpiCard.jsx: violet and indigo → neutral, teal → success). */
                { key: 'draft_cart',          label: 'Draft Carts',      accent: 'teal',    Icon: IconBox,    hint: 'Being built — not sent yet' },
                { key: 'sent_to_vendor',      label: 'Sent · Pending',   accent: 'amber',   Icon: IconClock,  hint: 'Waiting on vendor action' },
                { key: 'confirmed_by_vendor', label: 'Confirmed',        accent: 'blue',    Icon: IconRotate, hint: 'Vendor in production' },
                { key: 'dispatched',          label: 'Dispatched',       accent: 'blue',    Icon: IconTruck,  hint: 'In transit — pieces still committed' },
                { key: 'completed',           label: 'Completed',        accent: 'emerald', Icon: IconCheck,  hint: 'Vendor marked complete — receipt may be pending' },
                { key: '__awaiting_receipt__', label: 'Awaiting receipt', accent: 'amber',  Icon: IconTruck,  hint: 'Completed, pieces not yet in stock' },
            ];

    const tileValue = (key) => {
        if (!statsReady) return null;
        if (key === '__awaiting_receipt__') return awaitingReceiptCount;
        if (key !== '__all__') return knownPcs(counts[key]);
        /* Summed across exactly the tiles on screen, so what you see summed
           always equals the All count. */
        const summed = tileDefs
            .filter((tile) => !tile.key.startsWith('__'))
            .reduce((total, tile) => total + (knownPcs(counts[tile.key]) ?? 0), 0);
        return summed;
    };
    const tileActive = (key) => {
        if (key === '__awaiting_receipt__') return awaitingReceipt;
        if (awaitingReceipt) return false;
        return key === '__all__' ? statusF.length === 0 : (statusF.length === 1 && statusF[0] === key);
    };

    /* ─── Selection ─── */
    const selectableIds = useMemo(
        () => rows.filter((row) => CANCELLABLE_STATUSES.includes(row.status)).map((row) => row.id),
        [rows],
    );
    const updatedAtById = useMemo(() => {
        const map = new Map();
        for (const row of rows) map.set(row.id, row.updated_at || null);
        if (selectionSnapshot) for (const [id, value] of selectionSnapshot.updatedAt) map.set(id, value);
        return map;
    }, [rows, selectionSnapshot]);
    const selectedOnPage = selectableIds.filter((id) => selected.has(id)).length;
    const pageFullySelected = selectableIds.length > 0 && selectedOnPage === selectableIds.length;
    const canOfferAllMatching = canCancel
        && !selectionSnapshot
        && pageFullySelected
        && q.trim() === dq
        && selected.size < (data.pagination?.total ?? 0);

    const selectAllMatching = async () => {
        if (selectingAll || bulkBusyRef.current) return;
        setSelectingAll(true);
        try {
            const preview = await vendorOrderApi.cancelSelection({ filters: listParams });
            const eligible = preview?.eligible || [];
            if (!eligible.length) {
                clearSelection();
                toast.error('No matching order can be cancelled right now.');
                return;
            }
            setSelected(new Set(eligible.map((entry) => entry.id)));
            setSelectionSnapshot({
                count: eligible.length,
                total: preview.total ?? eligible.length,
                truncated: !!preview.truncated,
                fingerprint: preview.selection_fingerprint || null,
                updatedAt: new Map(eligible.map((entry) => [entry.id, entry.updated_at])),
            });
            toast.success(`${fullN(eligible.length)} matching orders selected`);
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not select all matching orders. Try again.'));
        } finally {
            setSelectingAll(false);
        }
    };

    const beginBulk = (kind) => {
        if (bulkBusyRef.current) return false;
        bulkBusyRef.current = kind;
        setBulkBusy(kind);
        return true;
    };
    const endBulk = () => { bulkBusyRef.current = null; setBulkBusy(null); };

    /* Step 1 — the server decides eligibility for exactly these ids. */
    const loadCancelReview = async (ids) => {
        if (!ids.length || !beginBulk('preview')) return;
        const token = reviewTokenRef.current + 1;
        reviewTokenRef.current = token;
        setReasonOpen(false);
        setCancelReview({ ids, status: 'loading', preview: null, result: null, error: null });
        try {
            const preview = await vendorOrderApi.cancelSelection({ order_ids: ids });
            if (reviewTokenRef.current !== token) return;
            setCancelReview({ ids, status: 'ready', preview, result: null, error: null });
        } catch (error) {
            if (reviewTokenRef.current !== token) return;
            setCancelReview({
                ids, status: 'error', preview: null, result: null,
                error: getApiErrorMessage(error, 'Could not check which orders can be cancelled. Try again.'),
            });
        } finally {
            endBulk();
        }
    };

    const closeCancelReview = () => {
        if (bulkBusyRef.current === 'cancel') return;
        reviewTokenRef.current += 1;
        setReasonOpen(false);
        setCancelReview(null);
    };

    /* Step 2 — each eligible order is cancelled in its own transaction and the
       result says exactly what was skipped and why. Never a blanket success. */
    const confirmBulkCancel = async (reason) => {
        const review = cancelReview;
        if (review?.status !== 'ready' || !beginBulk('cancel')) return;
        const eligible = review.preview?.eligible || [];
        const loading = toast.loading(`Cancelling ${fullN(eligible.length)}…`);
        try {
            const result = await vendorOrderApi.cancelBulk({
                reason,
                orders: eligible.map((entry) => ({
                    id: entry.id,
                    expected_updated_at: entry.updated_at ?? updatedAtById.get(entry.id) ?? null,
                })),
            });
            const ok = result?.cancelled?.length ?? 0;
            const skipped = result?.skipped?.length ?? 0;
            const failed = result?.failed?.length ?? 0;
            const summary = `${fullN(ok)} cancelled${skipped ? ` · ${fullN(skipped)} skipped` : ''}${failed ? ` · ${fullN(failed)} failed` : ''}.`;
            if (ok) toast.success(summary, { id: loading });
            else toast.error(summary, { id: loading });
            setReasonOpen(false);
            setCancelReview({ ...review, status: 'done', result });
            clearSelection();
            /* Orders, tiles, the vendor analytics and the norm allowance all
               move when commitments are released. */
            queryClient.invalidateQueries({
                predicate: (query) => Array.isArray(query.queryKey)
                    && query.queryKey[0] === 'vendors'
                    && ['orders', 'order-stats', 'orders-analytics', 'order-analytics', 'norm-options'].includes(query.queryKey[1]),
            });
            invalidateOrderCapacityViews();
            load();
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Bulk cancellation failed.'), { id: loading });
        } finally {
            endBulk();
        }
    };

    const reviewEligible = cancelReview?.preview?.eligible?.length ?? 0;
    const reviewIneligible = cancelReview?.preview?.ineligible?.length ?? 0;
    const reviewTitle = !cancelReview ? 'Cancel orders'
        : cancelReview.status === 'loading' ? `Checking ${fullN(cancelReview.ids.length)} selected orders`
            : cancelReview.status === 'error' ? 'Could not check the selection'
                : cancelReview.status === 'done' ? 'Cancellation result'
                    : `Cancel ${fullN(reviewEligible)} of ${fullN(cancelReview.ids.length)} selected orders?`;

    /* ─── Table ─── */
    const columns = useMemo(() => [
        {
            key: 'photo',
            /* AppDataTable falls back to the column KEY when the header is
               falsy, so an empty string would print a lowercase "photo" beside
               the real headers. A screen-reader-only name keeps the column
               visually blank and still names it in the header row. */
            header: <span className="sr-only">Photo</span>,
            render: (row) => (
                <span className="vnx-thumb" aria-hidden>
                    {row.cover_photo_url
                        ? <SafeProductImg src={row.cover_photo_url} alt="" />
                        : <IconBox size={18} />}
                </span>
            ),
        },
        {
            key: 'order',
            header: 'ORDER',
            render: (row) => (
                <span className="vnx-entity__col">
                    <span className="vnx-code">{row.order_no}</span>
                    {row.order_type === 'replacement' && (
                        <span className="vnx-pill vnx-pill--info" title="Created from the What Is Sold replacement queue">
                            Replacement
                        </span>
                    )}
                    {!isVendor && row.vendor_name && (
                        <span className="vnx-entity__name" title={row.vendor_name}>{row.vendor_name}</span>
                    )}
                </span>
            ),
        },
        /* Internal attribution — stripped from every vendor response, so the
           column would be all em-dashes for a vendor, exactly like PLACED BY. */
        ...(isVendor ? [] : [{
            key: 'showroom',
            header: 'SHOWROOM',
            render: (row) => (
                <span className="vnx-entity__col">
                    {row.branch_code
                        ? <span className="vnx-code vnx-code--soft">{row.branch_code}</span>
                        : <span className="vnx-muted">—</span>}
                    {row.branch_name && <span className="vnx-entity__sub" title={row.branch_name}>{row.branch_name}</span>}
                </span>
            ),
        }]),
        /* Internal attribution — stripped from every vendor response, so the
           column would be all em-dashes. */
        ...(isVendor ? [] : [{
            key: 'placedBy',
            header: 'PLACED BY',
            render: (row) => (
                <span className="vnx-entity__col">
                    {row.created_by_name
                        ? <span className="vnx-entity__name" title={row.created_by_name}>{row.created_by_name}</span>
                        : <span className="vnx-muted">—</span>}
                    {row.created_by_role && (
                        <span className="vnx-entity__sub">{ROLE_LABEL[row.created_by_role] || row.created_by_role}</span>
                    )}
                </span>
            ),
        }]),
        {
            key: 'items',
            header: 'ITEMS',
            align: 'right',
            render: (row) => <strong>{fullN(row.item_count)}</strong>,
        },
        ...(isVendor ? [] : [{
            key: 'receipt',
            header: 'RECEIPT',
            render: (row) => <ReceiptCell row={row} />,
        }]),
        {
            key: 'when',
            header: 'WHEN',
            render: (row) => (
                <span className="vnx-entity__col">
                    <span className="vnx-when">{fmtDayTime(row.created_at)}</span>
                    <span className="vnx-entity__sub">{row.sent_at ? `Sent ${fmtDay(row.sent_at)}` : 'Not sent'}</span>
                </span>
            ),
        },
        {
            key: 'status',
            header: 'STATUS',
            render: (row) => <StatusPill row={row} />,
        },
    ], [isVendor]);

    const mobileCard = useCallback((row) => ({
        title: row.order_no,
        meta: <StatusPill row={row} />,
        fields: [
            ...(isVendor ? [] : [{ key: 'showroom', label: 'Showroom', value: row.branch_code || '—' }]),
            { key: 'items', label: 'Items', value: fullN(row.item_count) },
            { key: 'received', label: 'Received', value: fmtDayTime(row.created_at) },
            { key: 'sent', label: 'Sent', value: row.sent_at ? fmtDay(row.sent_at) : 'Not sent' },
            ...(isVendor ? [] : [{ key: 'receipt', label: 'Receipt', value: <ReceiptCell row={row} /> }]),
        ],
    }), [isVendor]);

    const emptyMessage = hasFilters
        ? 'Try a shorter search or clear one of the filters.'
        : (isVendor
            ? 'Orders sent to you by showroom managers will appear here.'
            : isShowroom
                ? 'Orders you raise from the Vendor Catalog appear here — head office approves them before they reach the vendor.'
                : 'Send eligible sold pieces from What Is Sold, or add approved products from the Vendor Catalog.');

    return (
        <div className="page vnx">
            {/* Status filter strip — clickable KpiCards. */}
            <div className="vnx-kpis" role="group" aria-label="Filter by order status">
                {tileDefs.map((tile) => {
                    const active = tileActive(tile.key);
                    const value = tileValue(tile.key);
                    const known = value !== null && value !== undefined;
                    return (
                        <SelectableKpi
                            key={tile.key}
                            selected={active}
                            onSelect={() => (tile.key === '__awaiting_receipt__' ? toggleAwaitingReceipt() : toggleStatus(tile.key))}
                            aria-label={`${tile.label}: ${known ? value : 'count unavailable'}. Click to ${active ? 'clear filter' : 'filter to this status'}.`}
                        >
                            <KpiCard
                                accent={tile.accent}
                                icon={<tile.Icon size={16} />}
                                label={tile.label}
                                value={known ? compactN(value) : '—'}
                                title={known ? fullN(value) : undefined}
                                sub={tile.hint}
                            />
                        </SelectableKpi>
                    );
                })}
            </div>
            {statsQ.error && (
                <div className="vnx-meta" role="status">
                    <span>Status counts unavailable</span>
                    <AppButton variant="text" size="sm" icon={<IconRefresh size={13} />} onClick={() => statsQ.refetch()}>
                        Retry
                    </AppButton>
                </div>
            )}

            <AppFilterBar
                mobileTitle="Order filters"
                activeFilters={activeFilters}
                onReset={hasFilters ? resetFilters : undefined}
                onApply={() => setPage(1)}
                actions={(
                    <>
                        {!isVendor && (
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconDownload size={16} />}
                                loading={exporting}
                                onClick={exportOrders}
                            >
                                Download XLSX
                            </AppButton>
                        )}
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRefresh size={13} />}
                            loading={busy}
                            onClick={load}
                        >
                            Reload
                        </AppButton>
                    </>
                )}
            >
                <AppSearchBar
                    label="Search"
                    placeholder={isVendor ? 'Search order number…' : 'Search order number or vendor name…'}
                    value={q}
                    onChange={setQ}
                    width="100%"
                    ariaLabel="Search orders"
                />
                <AppDatePicker
                    label="From"
                    value={dateFrom}
                    max={dateTo || todayIst()}
                    onChange={(value) => { setPage(1); setDateFrom(value); }}
                />
                <AppDatePicker
                    label="To"
                    value={dateTo}
                    min={dateFrom || undefined}
                    max={todayIst()}
                    onChange={(value) => { setPage(1); setDateTo(value); }}
                />
                <EntityFilterPopover
                    title="Filter orders"
                    triggerLabel="Filters"
                    sections={filterGroups}
                />
            </AppFilterBar>

            {ageF && (listQ.error || listQ.backgroundError) && (
                <div className="vnx-meta" role="alert">
                    <span>{listQ.error || listQ.backgroundError}</span>
                    <AppButton variant="text" size="sm" icon={<IconX size={13} />} onClick={() => setAgeF(null)}>
                        Clear age filter
                    </AppButton>
                </div>
            )}

            <div className="vnx-meta" aria-live="polite">
                <span>
                    {listQ.data
                        ? <><strong>{fullN(data.pagination.total)}</strong> order{data.pagination.total === 1 ? '' : 's'} in view</>
                        : listQ.error ? 'Orders unavailable' : 'Loading orders…'}
                </span>
                {canCancel && selectableIds.length > 0 && (
                    <span>{fullN(selectedOnPage)} of {fullN(selectableIds.length)} cancellable on this page selected</span>
                )}
            </div>

            <AppDataTable
                className="vnx-orders-table"
                caption="Vendor orders"
                columns={columns}
                rows={rows}
                loading={listQ.loading}
                refreshing={busy && !!listQ.data}
                error={listQ.error || undefined}
                onRetry={load}
                retryLabel="Retry"
                emptyTitle={hasFilters ? 'No orders match your filters' : 'No orders yet'}
                emptyMessage={emptyMessage}
                emptyAction={hasFilters ? (
                    <AppButton variant="secondary" size="sm" onClick={resetFilters}>Clear filters</AppButton>
                ) : null}
                selected={canCancel ? selected : undefined}
                onSelectionChange={canCancel ? ((next) => {
                    /* A frozen all-matching snapshot may only ever shrink. */
                    if (!selectionSnapshot) { setSelected(next); return; }
                    setSelected(new Set([...next].filter((id) => selectionSnapshot.updatedAt.has(id))));
                }) : undefined}
                isRowSelectable={(row) => CANCELLABLE_STATUSES.includes(row.status)}
                selectionLabel={(row) => `Select order ${row.order_no || `#${row.id}`}`}
                mobileCard={mobileCard}
                stickyActions
                actions={(row) => (
                    <AppButton
                        variant="secondary"
                        size="sm"
                        icon={<IconEye size={13} />}
                        onClick={() => openPeek(row.id)}
                        aria-label={`Open order ${row.order_no}`}
                    >
                        Open
                    </AppButton>
                )}
                pagination={{
                    page: listQ.data ? data.pagination.page : page,
                    pageCount: listQ.data ? data.pagination.pages : 0,
                    totalRecords: listQ.data ? data.pagination.total : 0,
                    onChange: setPage,
                    loading: busy,
                    ariaLabel: 'Vendor orders pagination',
                }}
            />

            {canCancel && (
                <BulkActionBar
                    selected={selected}
                    totalAvailable={selectionSnapshot?.count ?? data.pagination?.total ?? 0}
                    onClear={clearSelection}
                    actions={[{
                        key: 'cancel',
                        label: `Cancel ${fullN(selected.size)} order${selected.size === 1 ? '' : 's'}`,
                        icon: <IconX size={13} />,
                        variant: 'danger',
                        loading: bulkBusy === 'preview' || bulkBusy === 'cancel',
                        disabled: selectingAll || !!bulkBusy,
                        onClick: (ids) => loadCancelReview([...ids]),
                    }]}
                >
                    {(canOfferAllMatching || selectionSnapshot) && (
                        <div className="vaq-bulk-scope" aria-live="polite">
                            {canOfferAllMatching && (
                                <>
                                    <span>{fullN(selected.size)} selected on this page</span>
                                    <AppButton
                                        variant="text"
                                        size="sm"
                                        loading={selectingAll}
                                        disabled={!!bulkBusy}
                                        onClick={selectAllMatching}
                                    >
                                        Select all {fullN(data.pagination?.total ?? 0)} matching orders
                                    </AppButton>
                                </>
                            )}
                            {selectionSnapshot && (
                                <span>
                                    {selected.size === selectionSnapshot.count
                                        ? `All ${fullN(selectionSnapshot.count)} cancellable matching orders selected`
                                        : `${fullN(selected.size)} from the ${fullN(selectionSnapshot.count)}-order snapshot selected`}
                                    {selectionSnapshot.truncated ? ` · first ${fullN(selectionSnapshot.count)} of ${fullN(selectionSnapshot.total)}` : ''}
                                </span>
                            )}
                        </div>
                    )}
                </BulkActionBar>
            )}

            {/* Eligibility review → reason → result. */}
            <FormDrawer
                open={!!cancelReview}
                onClose={closeCancelReview}
                busy={bulkBusy === 'cancel'}
                title={reviewTitle}
                sub={cancelReview?.status === 'done'
                    ? 'Each order was re-checked under its own lock at cancellation time.'
                    : 'Only eligible orders are cancelled. Their unreceived pieces are released back to the norm allowance; anything already received stays.'}
                width={560}
                footer={cancelReview ? (
                    <div className="entity-form-foot">
                        <div className="entity-form-foot__actions">
                            {cancelReview.status === 'done' ? (
                                <AppButton variant="primary" size="md" icon={<IconCheck size={13} />} onClick={closeCancelReview}>
                                    Close
                                </AppButton>
                            ) : (
                                <>
                                    <AppButton variant="ghost" size="md" icon={<IconX size={13} />} onClick={closeCancelReview}
                                        disabled={bulkBusy === 'cancel'}>
                                        Cancel
                                    </AppButton>
                                    {cancelReview.status === 'error' && (
                                        <AppButton variant="secondary" size="md" icon={<IconRotate size={13} />}
                                            loading={bulkBusy === 'preview'}
                                            onClick={() => loadCancelReview(cancelReview.ids)}>
                                            Check again
                                        </AppButton>
                                    )}
                                    {cancelReview.status === 'ready' && (
                                        <AppButton variant="danger" size="md" icon={<IconX size={13} />}
                                            disabled={!reviewEligible || !!bulkBusy}
                                            onClick={() => setReasonOpen(true)}>
                                            {`Cancel ${fullN(reviewEligible)} eligible`}
                                        </AppButton>
                                    )}
                                </>
                            )}
                        </div>
                    </div>
                ) : null}
            >
                <CancelReviewBody review={cancelReview} />
            </FormDrawer>

            <ConfirmWithReasonDialog
                open={reasonOpen && cancelReview?.status === 'ready'}
                title={`Cancel ${fullN(reviewEligible)} order${reviewEligible === 1 ? '' : 's'}?`}
                message={`${(cancelReview?.preview?.eligible || []).slice(0, PREVIEW_NAME_LIMIT).map((entry) => entry.order_no).join(', ')}${reviewEligible > PREVIEW_NAME_LIMIT ? `, … ${fullN(reviewEligible - PREVIEW_NAME_LIMIT)} more` : ''}.${reviewIneligible ? ` ${fullN(reviewIneligible)} selected order${reviewIneligible === 1 ? '' : 's'} stay unchanged (${[...new Set((cancelReview?.preview?.ineligible || []).map((entry) => entry.reason_label || entry.reason_code))].join('; ')}).` : ''}`}
                reasonLabel="Reason for cancellation"
                confirmLabel={`Cancel ${fullN(reviewEligible)}`}
                tone="danger"
                busy={bulkBusy === 'cancel'}
                onCancel={() => { if (bulkBusyRef.current !== 'cancel') setReasonOpen(false); }}
                onConfirm={confirmBulkCancel}
            />

            <OrderPeekDrawer
                orderId={peekId}
                open={peekId != null}
                onClose={closePeek}
                onNavigateFull={(id) => {
                    closePeek();
                    if (id) navigate(`${baseDetailPath}/${id}`);
                }}
                onAfterMutation={() => load()}
            />
        </div>
    );
};

export default VendorOrdersList;
