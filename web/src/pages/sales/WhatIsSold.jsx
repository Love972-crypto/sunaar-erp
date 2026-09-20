import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { salesApi } from '../../api/sales.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { canApproveVendorOrders } from '../../utils/permissions.js';
import {
    AppButton,
    AppDataTable,
    AppDatePicker,
    AppDropdown,
    AppFilterBar,
    AppInput,
    AppTextarea,
    BulkActionBar,
    KpiCard,
    PageContainer,
    ResponsiveGrid,
    SectionCard,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import {
    CapacityReadinessNotice,
    capacityReviewPath,
    readinessDisablesOrdering,
    readinessForBranch,
} from '../../components/vendor/CapacityReadinessNotice.jsx';
import {
    IconCheck,
    IconCheckCircle,
    IconClock,
    IconDownload,
    IconEye,
    IconRefresh,
    IconReturn,
    IconSearch,
    IconSend,
    IconShield,
    IconStore,
    IconTags,
    IconX,
} from '../../components/ui/Icons.jsx';

import './WhatIsSold.css';

const TIME_ZONE = 'Asia/Kolkata';
const COMPACT_COUNT_FORMATTER = new Intl.NumberFormat('en-US', {
    notation: 'compact',
    maximumFractionDigits: 2,
});

const ymdInIndia = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(date);
const yesterdayYmd = () => ymdInIndia(new Date(Date.now() - 86_400_000));

const CATEGORY_OPTIONS = [
    { value: 'all', label: 'All eligible categories' },
    { value: 'diamond-jewellery', label: 'Diamond Jewellery' },
    { value: 'pjws', label: 'PJWS Jewellery' },
];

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
    { value: 'all', label: 'All statuses' },
];

const SORT_OPTIONS = [
    { value: 'vendor', label: 'Vendor, showroom, tag' },
    { value: 'showroom', label: 'Showroom' },
    { value: 'sale_date_desc', label: 'Sale date: newest first' },
    { value: 'sale_date_asc', label: 'Sale date: oldest first' },
    { value: 'age_desc', label: 'Age: highest first' },
    { value: 'age_asc', label: 'Age: lowest first' },
    { value: 'ho_age_desc', label: 'HO age: highest first' },
    { value: 'ho_age_asc', label: 'HO age: lowest first' },
];

const sourceId = (row) => {
    const key = row?.sourceKey || row || {};
    return [key.saleDate, key.branchCode, key.invoiceNo, key.tagId]
        .map((value) => String(value ?? '').trim().toUpperCase())
        .join('::');
};

const toSourceItem = (row) => ({
    saleDate: row.sourceKey?.saleDate || row.saleDate,
    branchCode: row.sourceKey?.branchCode || row.branchCode,
    invoiceNo: row.sourceKey?.invoiceNo || row.invoiceNo,
    tagId: row.sourceKey?.tagId || row.tagId,
});

const toSendItem = (row) => ({
    ...toSourceItem(row),
    expectedPortalVendorId: Number(row.portalVendorId),
});

const formatDate = (value) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    if (!match) return '-';
    const date = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00+05:30`);
    return new Intl.DateTimeFormat('en-GB', {
        day: '2-digit', month: 'short', year: 'numeric', timeZone: TIME_ZONE,
    }).format(date);
};

const formatDateTime = (value) => {
    if (!value) return '-';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';
    return new Intl.DateTimeFormat('en-GB', {
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TIME_ZONE,
    }).format(date);
};

const formatNumber = (value, maximumFractionDigits = 3) => {
    if (value == null || value === '') return '-';
    const number = Number(value);
    if (!Number.isFinite(number)) return '-';
    return number.toLocaleString('en-IN', { maximumFractionDigits });
};

const formatMeasurement = (value, unit, digits = 3) => {
    const formatted = formatNumber(value, digits);
    return formatted === '-' ? '-' : `${formatted} ${unit}`;
};

const formatCompactCount = (value) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '-';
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
    ordered: 'Manual Order',
}[status] || status || 'Ready');

const rowQueueStatus = (row) => row?.queueStatus
    || (row?.status === 'ordered' ? 'manual_ordered' : row?.status === 'pending' ? 'ready' : row?.status)
    || 'ready';

const vendorProductCode = (row) => row?.vendorProductCode || row?.vendorTagId || '';

const isPortalTracked = (status) => ['sent', 'confirmed', 'dispatched', 'rejected', 'cancelled', 'completed'].includes(status);

const VENDOR_MAPPING_BLOCK_CODES = new Set([
    'VENDOR_NOT_MAPPED',
    'VENDOR_MAPPING_INACTIVE',
    'VENDOR_ACCOUNT_INACTIVE',
    'VENDOR_MAPPING_AMBIGUOUS',
]);

const canResolveWithVendorMapping = (row) => VENDOR_MAPPING_BLOCK_CODES.has(row?.blockReasonCode);

const portalQueueStatus = (status) => ({
    sent_to_vendor: 'sent',
    confirmed_by_vendor: 'confirmed',
    dispatched: 'dispatched',
    rejected_by_vendor: 'rejected',
    cancelled_by_manager: 'cancelled',
    completed: 'completed',
}[status] || status);

const portalStatusLabel = (row) => row?.portalOrderStatusLabel
    || (row?.portalOrderStatus ? statusLabel(portalQueueStatus(row.portalOrderStatus)) : '');

const portalStatusAt = (row) => {
    const status = portalQueueStatus(row?.portalOrderStatus);
    return ({
        sent: row?.portalSentAt,
        confirmed: row?.portalConfirmedAt,
        dispatched: row?.portalDispatchedAt,
        rejected: row?.portalRejectedAt,
        cancelled: row?.portalCancelledAt,
        completed: row?.portalCompletedAt,
    })[status] || row?.portalSentAt;
};

const isPositiveIntegerId = (value) => {
    const id = Number(value);
    return Number.isInteger(id) && id > 0;
};

const isReadyRow = (row) => rowQueueStatus(row) === 'ready'
    && row?.currentEligible !== false
    && row?.readyToSend !== false
    && isPositiveIntegerId(row?.portalVendorId);

const orderGroupKey = (row) => [row?.portalVendorId, row?.branchCode]
    .map((value) => String(value ?? '').trim().toUpperCase())
    .join('::');

const actionLabel = (action, count) => {
    if (action === 'skipped') return count > 1 ? `Skip ${count} Pieces` : 'Skip Replacement';
    return 'Reopen Replacement';
};

/* Norm, stock, incoming and allowance exactly as reported: absent is "no data", never 0. */
const capacityPcs = (value) => (value == null ? 'no data' : `${formatNumber(value, 0)} pcs`);

const CAPACITY_FACT_KEYS = ['norm', 'stock', 'commitments', 'requested', 'allowance'];
const hasCapacityFacts = (item) => CAPACITY_FACT_KEYS.some((key) => item?.[key] != null);

const capacityFactsText = (item) => [
    `Norm ${capacityPcs(item.norm)}`,
    `Stock ${capacityPcs(item.stock)}`,
    `Incoming ${capacityPcs(item.commitments)}`,
    `Requested ${capacityPcs(item.requested)}`,
    `Allowance ${capacityPcs(item.allowance)}`,
].join(' · ');

/* A usable preview carries a decision for at least one piece. An empty items
   array is NOT a pass: without it, { ready: true, items: [] } rendered as a
   ready result and read "All 0 pieces are within their norm allowance"
   (CLEANUP-R1-G8-FU1). Both an absent and an empty items array fall to the
   "returned no piece decisions" warning, where Send stays allowed (U075). */
const isCapacityPreviewResult = (value) => Boolean(value)
    && typeof value.ready === 'boolean'
    && Array.isArray(value.items)
    && value.items.length > 0;

const pieceLabel = (item, rowsById) => {
    const row = rowsById.get(sourceId(item));
    const code = row ? vendorProductCode(row) : '';
    return `${row?.productName || 'Sold piece'}${code ? ` (${code})` : ''} · Internal tag ${item?.tagId || row?.tagId || '-'} · Invoice ${item?.invoiceNo || row?.invoiceNo || '-'}`;
};

/* The capacity check shown in the send drawer before Send is enabled. */
const CapacityPreviewNotice = ({ preview, rowsById, onRetry, retryDisabled }) => {
    if (preview.status === 'idle' || preview.status === 'loading') {
        return (
            <div className="wis-action-summary" role="status" aria-live="polite">
                <span>CAPACITY CHECK</span>
                <strong>Checking norm capacity…</strong>
                <small>Send unlocks after every piece is checked against its showroom norm, stock and incoming orders.</small>
            </div>
        );
    }
    const retry = (
        <AppButton variant="secondary" size="sm" icon={<IconRefresh size={12} />} onClick={onRetry} disabled={retryDisabled}>
            Check capacity again
        </AppButton>
    );
    if (preview.status === 'ready') {
        const count = preview.result.items.length;
        return (
            <div className="wis-action-summary" role="status" aria-live="polite">
                <span>CAPACITY CHECK</span>
                <strong>{count === 1 ? 'The piece is within its norm allowance' : `All ${count} pieces are within their norm allowance`}</strong>
                <small>Checked {formatDateTime(preview.result.checkedAt)}. Sending checks capacity again; if any piece is refused, nothing is sent.</small>
            </div>
        );
    }
    if (preview.status === 'blocked') {
        const blockedItems = preview.result.items.filter((item) => !item.ready);
        const total = preview.result.items.length;
        return (
            <>
                <div className="wis-block-reason" role="alert">
                    <span>CAPACITY CHECK</span>
                    <strong>{blockedItems.length} of {total} piece{total === 1 ? '' : 's'} blocked. Nothing can be sent until {blockedItems.length === 1 ? 'it is' : 'they are'} resolved or removed from this send.</strong>
                    <div role="list" aria-label="Blocked pieces">
                        {blockedItems.map((item) => (
                            <small role="listitem" key={sourceId(item)}>
                                {`${pieceLabel(item, rowsById)} — ${item.code}: ${item.message}${hasCapacityFacts(item) ? ` ${capacityFactsText(item)}` : ''}`}
                            </small>
                        ))}
                    </div>
                </div>
                {retry}
            </>
        );
    }
    return (
        <>
            <div className="wis-block-reason" role={preview.status === 'refused' ? 'alert' : 'status'}>
                <span>CAPACITY CHECK</span>
                <strong>{preview.status === 'refused' ? 'The capacity check was refused' : 'Capacity could not be checked'}</strong>
                <small>{preview.status === 'refused'
                    ? preview.message
                    : `${preview.message} You can still send: sending checks capacity again, and nothing is sent if any piece is refused.`}</small>
            </div>
            {retry}
        </>
    );
};

export const WhatIsSold = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const requestSlot = user ? `sunaar.replacement-request:${user.account_type}:${user.id}:${user.role}:${[...(user.branch_ids || [])].map(String).sort().join('-')}` : null;

    usePageHeaderSet({
        label: 'Sales',
        title: 'What Is Sold',
        tag: 'Send eligible sold designs to the mapped vendor portal for next-day replenishment.',
    });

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
    const [selected, setSelected] = useState(() => new Set());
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
        } catch { /* Unreadable local drafts cannot authorize a request. */ }
    }, [requestSlot]);

    const runCapacityPreview = useCallback(async (items) => {
        const requestId = ++previewRequestRef.current;
        setCapacityPreview({ status: 'loading' });
        try {
            /* Dry run of the send. The server always rolls it back. */
            const result = await salesApi.whatIsSoldCapacityPreview({ items: items.map(toSendItem) });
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
            setCapacityPreview({
                status: refused ? 'refused' : 'unavailable',
                code: error?.response?.data?.code || null,
                message: getApiErrorMessage(error, 'The capacity check did not respond.'),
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

    /* Send waits for the preview and stays off while any piece is blocked or the
     * server refused the check. If the check itself is unavailable, Send stays
     * available: the send re-validates under the capacity gate and is all-or-nothing. */
    /* STOCK-02: the same ordering-readiness gate as the norm drawer and the
     * cart. A send can cover several showrooms, so each destination showroom
     * gets its own view. A readiness load error or an 'unreported' showroom
     * never blocks: the send re-checks capacity and is all-or-nothing. */
    const reviewsSend = actionDrawer?.action === 'send' && !sendResult;
    const readinessQuery = useApiQuery(['vendors', 'ordering-readiness'], () => vendorOrderApi.orderingReadiness(),
        { enabled: Boolean(reviewsSend), retry: false, staleTime: 0 });
    const sendReadiness = useMemo(() => {
        if (!reviewsSend) return [];
        const seen = new Map();
        (actionDrawer.items || []).forEach((row) => {
            const branchId = row?.branchId;
            if (branchId == null || branchId === '' || seen.has(String(branchId))) return;
            seen.set(String(branchId), { branchId, view: readinessForBranch(readinessQuery.data, branchId) });
        });
        return [...seen.values()];
    }, [reviewsSend, actionDrawer, readinessQuery.data]);
    const readinessBlocked = !readinessQuery.error && sendReadiness.some(({ view }) => readinessDisablesOrdering(view));

    const sendAwaitsCapacity = actionDrawer?.action === 'send' && !pendingSend && !sendResult
        && (['idle', 'loading', 'blocked', 'refused'].includes(capacityPreview.status) || readinessBlocked);

    const drawerRowsById = useMemo(
        () => new Map((actionDrawer?.items || []).map((row) => [sourceId(row), row])),
        [actionDrawer],
    );

    const capacityByPiece = useMemo(
        () => new Map((capacityPreview.result?.items || []).map((item) => [sourceId(item), item])),
        [capacityPreview],
    );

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
        setSelected(new Set());
    }, [from, to, category, branch, vendor, status, debouncedSearch, sortBy]);

    const queryArgs = useMemo(() => ({
        from, to, category, branch, vendor, status,
        q: debouncedSearch, page, perPage, sortBy,
    }), [from, to, category, branch, vendor, status, debouncedSearch, page, perPage, sortBy]);

    const listQuery = useApiQuery(
        ['sales', 'what-is-sold', queryArgs],
        () => salesApi.whatIsSold(queryArgs),
        { staleTime: 0, placeholderData: (previous) => previous },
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
            setSelected(new Set());
        }
    }, [data, listQuery.isFetching, page, pagination.page, pagination.pages]);

    useEffect(() => {
        setSelected((current) => {
            const available = new Set(rows.map(sourceId));
            const next = new Set([...current].filter((id) => available.has(id)));
            return next.size === current.size ? current : next;
        });
    }, [rows]);

    const selectedRows = useMemo(() => {
        const ids = selected;
        return rows.filter((row) => ids.has(sourceId(row)));
    }, [rows, selected]);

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
                onRemove: () => { setFrom(yesterday); setTo(yesterday); },
            });
        }
        if (category !== 'all') {
            filters.push({
                key: 'category',
                label: CATEGORY_OPTIONS.find((item) => item.value === category)?.label,
                onRemove: () => setCategory('all'),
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
                onRemove: () => setStatus('open'),
            });
        }
        if (search) filters.push({ key: 'search', label: `Search: ${search}`, onRemove: () => setSearch('') });
        return filters;
    }, [from, to, yesterday, category, branch, vendor, status, search, data?.facets?.showrooms]);

    const showroomOptions = useMemo(() => [
        { value: '', label: 'All showrooms' },
        ...(data?.facets?.showrooms || []).map((item) => ({
            value: item.code,
            label: item.name && item.name !== item.code ? `${item.name} (${item.code})` : item.code,
        })),
    ], [data?.facets?.showrooms]);

    const vendorOptions = useMemo(() => [
        { value: '', label: 'All vendors' },
        ...(data?.facets?.vendors || []).map((name) => ({ value: name, label: name })),
    ], [data?.facets?.vendors]);

    const portalVendorOptions = useMemo(() => (data?.facets?.portalVendors || []).map((item) => ({
        value: String(item.id),
        label: `${item.name} · Portal account #${item.id}`,
    })), [data?.facets?.portalVendors]);

    const openAction = (items, action) => {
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
            toast.error('Only mapped, ready pieces can be sent to the vendor portal.');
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

    const submitAction = async () => {
        if (!actionDrawer || sendingActionRef.current || sendAwaitsCapacity) return;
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
                    key: crypto.randomUUID(), rows: actionDrawer.items,
                    payload: {
                        items: actionDrawer.items.map(toSendItem),
                        vendorInstructions: vendorInstructions.trim(),
                        internalNote: internalNote.trim() || undefined,
                    },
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
                const result = await salesApi.whatIsSoldAction({
                    items: actionDrawer.items.map(toSourceItem),
                    action: actionDrawer.action,
                    reason: actionDrawer.action === 'skipped' ? reason.trim() : undefined,
                    note: note.trim() || undefined,
                });
                toast.success(`${result.updated || actionDrawer.items.length} piece${(result.updated || actionDrawer.items.length) === 1 ? '' : 's'} updated.`);
                setActionDrawer(null);
            }
            setSelected(new Set());
            listQuery.refetch();
        } catch (error) {
            const code = error?.response?.data?.code;
            const definiteFailure = (error?.response?.status >= 400 && error?.response?.status < 500 && error?.response?.status !== 408)
                || error?.code === 'REQUEST_STORAGE_UNAVAILABLE';
            if (actionDrawer.action === 'send' && definiteFailure) {
                if (requestSlot) sessionStorage.removeItem(requestSlot);
                setPendingSend(null);
            }
            if (code === 'STALE_ITEMS') {
                toast.error('Some pieces changed after this list loaded. The list has been refreshed.');
                setActionDrawer(null);
                setSelected(new Set());
                listQuery.refetch();
            } else if (code === 'SYNC_NOT_READY') {
                setActionError('The closed-day sales sync is not ready. Refresh after the sync completes.');
                listQuery.refetch();
            } else if (code === 'VENDOR_MAPPING_CHANGED') {
                toast.error('The portal recipient changed after this list loaded. Review the refreshed recipient before sending again.');
                setActionDrawer(null);
                setSelected(new Set());
                listQuery.refetch();
            } else if (['ORDER_BLOCKED', 'NOT_READY_TO_SEND', 'VENDOR_MAPPING_REQUIRED', 'PRODUCT_MAPPING_REQUIRED'].includes(code)) {
                const blockedReasons = [...new Set((error?.response?.data?.items || [])
                    .map((item) => item.blockReason)
                    .filter(Boolean))];
                setActionError(blockedReasons.length
                    ? `Order blocked: ${blockedReasons.join(' ')}`
                    : getApiErrorMessage(error, 'One or more pieces are blocked. Close this drawer and resolve the highlighted issue.'));
                listQuery.refetch();
            } else {
                const details = error?.response?.data?.details;
                const allowance = details && ['norm', 'stock', 'commitments', 'allowance'].every(key => Number.isFinite(details[key]))
                    ? ` Norm ${details.norm} pcs · Stock ${details.stock} pcs · Incoming ${details.commitments} pcs · Allowance ${details.allowance} pcs.` : '';
                /* A capacity refusal names the sold pieces it applies to. */
                const affectedItems = Array.isArray(details?.items) ? details.items : [];
                const affected = affectedItems.length
                    ? ` ${code ? `${code} · ` : ''}Affected piece${affectedItems.length === 1 ? '' : 's'}: ${affectedItems.map((item) => pieceLabel(item, drawerRowsById)).join('; ')}.`
                    : '';
                setActionError(actionDrawer.action === 'send' && !definiteFailure
                    ? 'The send result could not be confirmed. Check the same request again; it may already have created orders.'
                    : `${getApiErrorMessage(error, actionDrawer.action === 'send' ? 'The order was not accepted. Review the reason and try again.' : 'Could not update these pieces. Try again.')}${allowance}${affected}`);
            }
        } finally {
            sendingActionRef.current = false;
            setSavingAction(false);
        }
    };

    const openMapping = (row) => {
        if (!actionsReady) return;
        setMappingRow(row);
        setMappingVendorId(row.portalVendorId
            ? String(row.portalVendorId)
            : row.suggestedPortalVendorId ? String(row.suggestedPortalVendorId) : '');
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
                vendorAccountId: Number(mappingVendorId),
            });
            toast.success('Vendor portal account mapped.');
            setMappingRow(null);
            listQuery.refetch();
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
                from, to, category, branch, vendor, status, q: debouncedSearch, sortBy,
            });
            if (!blob || (typeof blob.size === 'number' && blob.size === 0)) {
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
        return (
            <>
                {queueStatus === 'ready' && (
                    <AppButton variant="secondary" size="sm" icon={<IconSend size={12} />} disabled={!actionsReady || !isReadyRow(row)} onClick={() => openAction(row, 'send')}>
                        Send order
                    </AppButton>
                )}
                {queueStatus === 'blocked' && canResolveWithVendorMapping(row) && (
                    <AppButton variant="secondary" size="sm" icon={<IconStore size={12} />} disabled={!actionsReady} onClick={() => openMapping(row)}>
                        {row.portalVendorId ? 'Change vendor' : 'Map vendor'}
                    </AppButton>
                )}
                {isPortalTracked(queueStatus) && row.portalOrderId && (
                    <AppButton variant="secondary" size="sm" icon={<IconEye size={12} />} onClick={() => openPortalOrder(row)}>
                        View order
                    </AppButton>
                )}
                {['ready', 'blocked'].includes(queueStatus) && (
                    <AppButton variant="ghost" size="sm" icon={<IconX size={12} />} disabled={!actionsReady} onClick={() => openAction(row, 'skipped')}>
                        Skip
                    </AppButton>
                )}
                {['skipped', 'manual_ordered', 'rejected', 'cancelled'].includes(queueStatus) && row.currentEligible !== false && (
                    <AppButton variant="secondary" size="sm" icon={<IconRefresh size={12} />} disabled={!actionsReady} onClick={() => openAction(row, 'pending')}>
                        Reopen
                    </AppButton>
                )}
                <AppButton variant="ghost" size="sm" icon={<IconClock size={12} />} onClick={() => openHistory(row)}>
                    History
                </AppButton>
            </>
        );
    };

    const columns = useMemo(() => [
        {
            key: 'saleDate', header: 'SALE DATE',
            render: (row) => <span className="wis-date" title={formatDate(row.saleDate)}>{formatDate(row.saleDate)}</span>,
        },
        { key: 'showroomName', header: 'SHOWROOM', render: (row) => <span title={row.showroomName || row.branchCode}>{row.showroomName || row.branchCode || '-'}</span> },
        {
            key: 'productName', header: 'PRODUCT',
            render: (row) => (
                <span className="wis-cell-stack">
                    <strong title={row.productName}>{row.productName || '-'}</strong>
                    <small>{row.categoryLabel || (row.category === 'pjws' ? 'PJWS Jewellery' : 'Diamond Jewellery')}</small>
                </span>
            ),
        },
        { key: 'vendorName', header: 'SALES VENDOR', render: (row) => <span title={row.vendorName}>{row.vendorName || '-'}</span> },
        { key: 'vendorProductCode', header: 'VENDOR PRODUCT CODE', render: (row) => <strong className="wis-code" title={vendorProductCode(row)}>{vendorProductCode(row) || '-'}</strong> },
        {
            key: 'portalRecipient', header: 'PORTAL RECIPIENT',
            render: (row) => (
                <span className="wis-cell-stack">
                    <strong title={row.portalVendorName || row.suggestedPortalVendorName || row.vendorName}>
                        {row.portalVendorName
                            || (row.suggestedPortalVendorName ? `Suggested: ${row.suggestedPortalVendorName}` : 'Not mapped')}
                    </strong>
                    <small>{row.portalVendorId
                        ? `Account #${row.portalVendorId}`
                        : row.suggestedPortalVendorId
                            ? `Account #${row.suggestedPortalVendorId} · Save mapping`
                            : `Source: ${row.vendorName || '-'}`}</small>
                </span>
            ),
        },
        { key: 'invoiceNo', header: 'INVOICE', render: (row) => <span title={row.invoiceNo}>{row.invoiceNo || '-'}</span> },
        { key: 'tagId', header: 'INTERNAL TAG', render: (row) => <span title="ERP tag — never sent to vendor">{row.tagId || '-'}</span> },
        {
            key: 'age', header: 'AGE (D)', align: 'right',
            render: (row) => <span title={formatMeasurement(row.age, 'd', 0)}>{formatNumber(row.age, 0)}</span>,
        },
        {
            key: 'ageInHo', header: 'HO AGE (D)', align: 'right',
            render: (row) => <span title={formatMeasurement(row.ageInHo, 'd', 0)}>{formatNumber(row.ageInHo, 0)}</span>,
        },
        {
            key: 'netWeight', header: 'NET WT (G)', align: 'right',
            render: (row) => <span title={formatMeasurement(row.netWeight, 'g')}>{formatNumber(row.netWeight)}</span>,
        },
        {
            key: 'grossWeight', header: 'GROSS WT (G)', align: 'right',
            render: (row) => <span title={formatMeasurement(row.grossWeight, 'g')}>{formatNumber(row.grossWeight)}</span>,
        },
        {
            key: 'diamondCarat', header: 'DIAMOND (CT)', align: 'right',
            render: (row) => <span title={formatMeasurement(row.diamondCarat, 'ct')}>{formatNumber(row.diamondCarat)}</span>,
        },
        {
            key: 'portalOrderNo', header: 'PORTAL ORDER',
            render: (row) => (
                <span className="wis-cell-stack">
                    <strong className="wis-code">{row.portalOrderNo || '-'}</strong>
                    {row.portalOrderNo && portalStatusLabel(row) && (
                        <small title={portalStatusLabel(row)}>
                            {portalStatusLabel(row)}{portalStatusAt(row) ? ` · ${formatDateTime(portalStatusAt(row))}` : ''}
                        </small>
                    )}
                    {row.portalOrderNo && row.portalDispatchReference && (
                        <small title={`Dispatch reference ${row.portalDispatchReference}`}>Ref {row.portalDispatchReference}</small>
                    )}
                </span>
            ),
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
                        {row.attention && (
                            <small className="wis-attention-note" title={row.attentionReason || 'Needs attention'}>
                                Attention: {row.attentionReason || 'Needs review'}
                            </small>
                        )}
                        {queueStatus === 'blocked' && row.blockReason && <small title={row.blockReason}>{row.blockReason}</small>}
                    </span>
                );
            },
        },
    ], []);

    const mobileCard = (row) => {
        const queueStatus = rowQueueStatus(row);
        return ({
        title: row.productName || '-',
        className: `wis-mobile-card wis-mobile-card--${queueStatus}`,
        meta: `${vendorProductCode(row) || 'No vendor product code'} · ${row.showroomName || row.branchCode || '-'}`,
        fields: [
            {
                key: 'status', label: 'STATUS',
                value: <span className={`wis-status wis-status--${queueStatus}`}>{statusLabel(queueStatus)}</span>,
            },
            ...(row.attention ? [{ key: 'attention', label: 'ATTENTION', value: row.attentionReason || 'Needs review' }] : []),
            { key: 'salesVendor', label: 'SALES VENDOR', value: row.vendorName || '-' },
            {
                key: 'recipient', label: 'PORTAL RECIPIENT',
                value: row.portalVendorName
                    ? `${row.portalVendorName} · Account #${row.portalVendorId}`
                    : row.suggestedPortalVendorName
                        ? `Suggested: ${row.suggestedPortalVendorName} · Account #${row.suggestedPortalVendorId} · Save mapping`
                        : 'Not mapped',
            },
            ...(queueStatus === 'blocked' ? [{ key: 'blockReason', label: 'BLOCKED BY', value: row.blockReason || 'Vendor or product mapping is incomplete' }] : []),
            ...(row.portalOrderNo ? [{
                key: 'order', label: 'PORTAL ORDER',
                value: `${row.portalOrderNo}${portalStatusLabel(row) ? ` · ${portalStatusLabel(row)}` : ''}`,
            }] : []),
            { key: 'internalTag', label: 'INTERNAL TAG', value: row.tagId || '-' },
            { key: 'sale', label: 'SALE', value: `${formatDate(row.saleDate)} · Invoice ${row.invoiceNo || '-'}` },
            {
                key: 'age', label: 'AGE (D)',
                value: <span title={formatMeasurement(row.age, 'd', 0)}>{formatNumber(row.age, 0)}</span>,
            },
            {
                key: 'ageInHo', label: 'HO AGE (D)',
                value: <span title={formatMeasurement(row.ageInHo, 'd', 0)}>{formatNumber(row.ageInHo, 0)}</span>,
            },
            {
                key: 'netWeight', label: 'NET WT (G)',
                value: <span title={formatMeasurement(row.netWeight, 'g')}>{formatNumber(row.netWeight)}</span>,
            },
            {
                key: 'grossWeight', label: 'GROSS WT (G)',
                value: <span title={formatMeasurement(row.grossWeight, 'g')}>{formatNumber(row.grossWeight)}</span>,
            },
            {
                key: 'diamond', label: 'DIAMOND (CT)',
                value: <span title={formatMeasurement(row.diamondCarat, 'ct')}>{formatNumber(row.diamondCarat)}</span>,
            },
        ],
        });
    };

    const summaryItems = [
        {
            key: 'eligible', label: 'Eligible', value: data ? summary.eligible ?? 0 : null,
            accent: 'indigo', icon: <IconTags size={16} />, sub: 'Rule-matched pieces',
        },
        {
            key: 'ready', label: 'Ready', value: data ? summary.ready ?? summary.pending ?? 0 : null,
            accent: 'emerald', icon: <IconSend size={16} />, sub: 'Mapped and orderable',
        },
        {
            key: 'blocked', label: 'Blocked', value: data ? summary.blocked ?? 0 : null,
            accent: 'rose', icon: <IconShield size={16} />, sub: 'Recipient, branch or specs',
        },
        {
            key: 'sent', label: 'Sent', value: data ? summary.sent ?? summary.ordered ?? 0 : null,
            accent: 'indigo', icon: <IconCheckCircle size={16} />, sub: 'Portal orders created',
        },
        {
            key: 'attention', label: 'Attention', value: data ? summary.attention ?? 0 : null,
            accent: summary.attention > 0 ? 'rose' : 'teal', icon: <IconReturn size={16} />,
            sub: 'Rejected or returned',
        },
    ];

    const bulkActions = [
        {
            key: 'send',
            label: selectedOrderGroups.length > 1 ? `Send ${selectedOrderGroups.length} orders` : 'Send portal order',
            variant: 'primary',
            icon: <IconSend size={13} />,
            disabled: !actionsReady || selectedRows.length === 0,
            onClick: () => openAction(selectedRows, 'send'),
        },
    ];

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
                    pieces: [],
                    lines: [],
                });
            }
            const group = groups.get(key);
            group.pieces.push(row);
            group.lines.push({
                key: sourceId(row),
                productName: row.productName,
                productCode: vendorProductCode(row),
                categoryLabel: row.categoryLabel || (row.category === 'pjws' ? 'PJWS Jewellery' : 'Diamond Jewellery'),
                netWeight: row.netWeight,
                grossWeight: row.grossWeight,
                diamondCarat: row.diamondCarat,
                quantity: 1,
            });
        });
        return [...groups.values()];
    }, [actionDrawer]);

    const queueActions = (
        <>
            <AppButton variant="ghost" size="sm" icon={<IconRefresh size={13} />} loading={listQuery.isFetching} onClick={() => listQuery.refetch()}>
                Refresh
            </AppButton>
            <AppButton
                variant="secondary"
                size="sm"
                icon={<IconDownload size={13} />}
                loading={exporting}
                disabled={!isReady || !pagination.total}
                onClick={exportReport}
            >
                Export Excel
            </AppButton>
        </>
    );

    return (
        <PageContainer as="div" className="wis-page">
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

            <AppFilterBar
                className="wis-filter"
                mobileTitle="Filter sold pieces"
                activeFilters={activeFilters}
                onReset={resetFilters}
                keyboardShortcut="/"
                shortcutFocusSelector=".wis-search-input"
            >
                <div className="wis-filter__field"><AppDatePicker label="FROM" value={from} max={to || yesterday} onChange={(value) => value && setFrom(value)} /></div>
                <div className="wis-filter__field"><AppDatePicker label="TO" value={to} min={from} max={yesterday} onChange={(value) => value && setTo(value)} /></div>
                <div className="wis-filter__field"><AppDropdown label="CATEGORY" value={category} onChange={setCategory} options={CATEGORY_OPTIONS} allowClear={false} searchable={false} /></div>
                <div className="wis-filter__field"><AppDropdown label="STATUS" value={status} onChange={setStatus} options={STATUS_OPTIONS} allowClear={false} searchable={false} /></div>
                <div className="wis-filter__field"><AppDropdown label="SHOWROOM" value={branch} onChange={setBranch} options={showroomOptions} allowClear searchable /></div>
                <div className="wis-filter__field"><AppDropdown label="VENDOR" value={vendor} onChange={setVendor} options={vendorOptions} allowClear searchable /></div>
                <div className="wis-filter__field">
                    <AppInput
                        label="SEARCH"
                        type="search"
                        value={search}
                        onChange={setSearch}
                        inputClassName="wis-search-input"
                        prefix={<IconSearch size={13} />}
                        placeholder="Product, vendor code, portal order or invoice"
                        aria-keyshortcuts="/"
                    />
                </div>
                <div className="wis-filter__field"><AppDropdown label="SORT BY" value={sortBy} onChange={setSortBy} options={SORT_OPTIONS} allowClear={false} searchable={false} /></div>
            </AppFilterBar>

            <ResponsiveGrid mobile={2} tablet={3} desktop={4} className="wis-summary" aria-label="Queue summary">
                {summaryItems.map((item) => (
                    <KpiCard
                        key={item.key}
                        className={`wis-kpi wis-kpi--${item.key}`}
                        accent={item.accent}
                        icon={item.icon}
                        label={item.label}
                        value={summaryFailed ? (
                            <span aria-label="Unavailable">-</span>
                        ) : item.value == null ? (
                            <span className="wis-summary__skeleton" aria-hidden />
                        ) : formatCompactCount(item.value)}
                        title={item.value == null ? undefined : Number(item.value).toLocaleString('en-IN')}
                        sub={item.sub}
                    />
                ))}
            </ResponsiveGrid>

            <div className="wis-results">
                <SectionCard
                    id="wis-replacement-queue"
                    toggleRef={stablePageFocusRef}
                    title="Daily Replacement Orders"
                    sub={data
                        ? `${formatNumber(pagination.total, 0)} piece${pagination.total === 1 ? '' : 's'} in current filters`
                        : listQuery.error ? 'Count unavailable' : 'Loading sold pieces…'}
                    right={(
                        <div className="wis-queue-actions">
                            {listQuery.isFetching && data && <span className="wis-refreshing" role="status">Refreshing…</span>}
                            {queueActions}
                        </div>
                    )}
                >
                    {data && (
                        <div className={`wis-freshness ${isReady ? 'is-ready' : 'is-warning'} ${listQuery.backgroundError ? 'is-error' : ''}`} role="status" aria-live="polite">
                            <span className="wis-freshness__indicator" aria-hidden />
                            <strong>{listQuery.backgroundError ? 'Refresh failed — showing last result' : isReady ? 'Sales sync ready' : 'Closed-day sync not ready'}</strong>
                            <span className="wis-freshness__detail">
                                {freshness.selectedThrough ? `Selected through ${formatDate(freshness.selectedThrough)}` : 'Waiting for sync status'}
                                {freshness.lastSuccessfulSyncAt ? ` · Last sync ${formatDateTime(freshness.lastSuccessfulSyncAt)}` : ''}
                                {!isReady && freshness.missingMonths?.length
                                    ? ` · Missing ${freshness.missingMonths.map((item) => item.monthKey).join(', ')}`
                                    : ''}
                            </span>
                            {(data.dataQuality?.invalidAgeCount || 0) > 0 && (
                                <span className="wis-freshness__quality">
                                    {formatNumber(data.dataQuality.invalidAgeCount, 0)} invalid-age record{data.dataQuality.invalidAgeCount === 1 ? '' : 's'} excluded
                                </span>
                            )}
                        </div>
                    )}

                    <AppDataTable
                        className="wis-table"
                        caption="Eligible sold pieces tracked through the vendor portal replacement workflow"
                        columns={columns}
                        rows={rows}
                        loading={firstLoad}
                        refreshing={listQuery.isFetching && !!data}
                        error={listQuery.error && !data ? 'Could not load eligible sold pieces.' : null}
                        onRetry={() => listQuery.refetch()}
                        emptyTitle={status === 'open' ? 'Open queue is clear' : 'No replacements match these filters'}
                        emptyMessage={status === 'open'
                            ? 'There are no ready or blocked pieces for the selected closed dates.'
                            : 'Choose another status or clear filters to review the queue.'}
                        emptyAction={<AppButton variant="secondary" size="sm" onClick={resetFilters}>Reset filters</AppButton>}
                        getRowId={sourceId}
                        selected={selected}
                        onSelectionChange={setSelected}
                        isRowSelectable={rowSelectable}
                        showSelectAll
                        actions={rowActions}
                        mobileCard={mobileCard}
                        pagination={{
                            page: data ? pagination.page : page,
                            pageCount: data ? pagination.pages : 0,
                            totalRecords: data ? pagination.total : 0,
                            onChange: setPage,
                            loading: firstLoad || listQuery.isFetching,
                            ariaLabel: 'Sold pieces pagination',
                        }}
                        minRows={2}
                    />
                </SectionCard>
            </div>

            <BulkActionBar
                selected={selected}
                totalAvailable={pagination.total}
                actions={bulkActions}
                onClear={() => setSelected(new Set())}
            >
                <span className="wis-bulk-vendor">
                    {selectedRows.length} ready piece{selectedRows.length === 1 ? '' : 's'} → {selectedOrderGroups.length} portal order{selectedOrderGroups.length === 1 ? '' : 's'}
                </span>
            </BulkActionBar>

            <FormDrawer
                open={!!actionDrawer}
                title={!actionDrawer
                    ? 'Update Replacement'
                    : sendResult
                        ? 'Portal Orders Sent'
                        : actionDrawer.action === 'send'
                            ? `Send ${drawerOrderGroups.length} Portal Order${drawerOrderGroups.length === 1 ? '' : 's'}`
                            : actionLabel(actionDrawer.action, actionDrawer.items.length)}
                sub={actionDrawer
                    ? `${actionDrawer.items.length} replacement piece${actionDrawer.items.length === 1 ? '' : 's'}${actionDrawer.action === 'send' ? ` · ${drawerOrderGroups.length} vendor and showroom group${drawerOrderGroups.length === 1 ? '' : 's'}` : ''}`
                    : ''}
                onClose={closeAction}
                width="var(--drawer-w-responsive)"
                initialFocusRef={actionFocusRef}
                fallbackFocusRef={stablePageFocusRef}
                footer={actionDrawer && (sendResult ? (
                    <div className="wis-drawer-actions">
                        <AppButton variant="primary" onClick={closeAction}>Close confirmation</AppButton>
                    </div>
                ) : (
                    <div className="wis-drawer-actions">
                        <AppButton variant="ghost" onClick={closeAction} disabled={savingAction}>Cancel</AppButton>
                        <AppButton
                            variant="primary"
                            icon={actionDrawer.action === 'skipped' ? <IconX size={13} /> : actionDrawer.action === 'send' ? <IconSend size={13} /> : <IconCheck size={13} />}
                            loading={savingAction}
                            disabled={sendAwaitsCapacity}
                            onClick={submitAction}
                            aria-label={actionDrawer.action === 'send' && pendingSend ? 'Check result of send' : undefined}
                        >
                            {actionDrawer.action === 'send'
                                ? pendingSend ? 'Check result' : `Create & Send ${drawerOrderGroups.length} Order${drawerOrderGroups.length === 1 ? '' : 's'}`
                                : actionLabel(actionDrawer.action, actionDrawer.items.length)}
                        </AppButton>
                    </div>
                ))}
            >
                {actionDrawer && (sendResult ? (
                    <div className="wis-send-success" role="status" aria-live="polite">
                        <div className="wis-send-success__head">
                            <IconCheckCircle size={20} />
                            <div>
                                <strong>{sendResult.orders?.length || 0} portal order{sendResult.orders?.length === 1 ? '' : 's'} sent to vendor portal</strong>
                                <span>The vendor can now review and confirm each order in the portal.</span>
                            </div>
                        </div>
                        <div className="wis-send-success__orders">
                            {(sendResult.orders || []).map((order) => (
                                <div className="wis-confirmed-order" key={order.id || order.orderNo}>
                                    <div>
                                        <strong>{order.orderNo || `Order #${order.id}`}</strong>
                                        <span>{order.vendorName || 'Portal vendor'} · {statusLabel(portalQueueStatus(order.status))}</span>
                                    </div>
                                    <AppButton variant="secondary" size="sm" icon={<IconEye size={12} />} onClick={() => openPortalOrder(order)}>
                                        View order
                                    </AppButton>
                                </div>
                            ))}
                        </div>
                    </div>
                ) : (
                    <form className="wis-action-form" onSubmit={(event) => { event.preventDefault(); submitAction(); }} noValidate>
                        <div className="wis-action-summary">
                            <span>{actionDrawer.action === 'send' ? 'VENDOR PORTAL' : 'INTERNAL WORKFLOW'}</span>
                            <strong>{actionDrawer.items.length} replacement piece{actionDrawer.items.length === 1 ? '' : 's'}</strong>
                            <small>{actionDrawer.action === 'send'
                                ? `${drawerOrderGroups.length} order${drawerOrderGroups.length === 1 ? '' : 's'} will be created by vendor and destination showroom`
                                : `Internal tag ${actionDrawer.items[0]?.tagId || '-'}`}</small>
                        </div>
                        {actionDrawer.action === 'send' && (
                            <>
                                <div className="wis-portal-boundary">
                                    <IconShield size={16} />
                                    <div>
                                        <strong>Vendor-facing preview</strong>
                                        <span>Only product, Vendor Product Code, quantity, specifications, destination and the instruction below are sent. Internal Tag, invoice, age and internal note stay inside Sunaar.</span>
                                    </div>
                                </div>
                                {!pendingSend && readinessQuery.error && (
                                    <CapacityReadinessNotice query={readinessQuery} view={null} actionLabel="send" />
                                )}
                                {!pendingSend && !readinessQuery.error && sendReadiness.map(({ branchId, view }) => (view ? (
                                    <CapacityReadinessNotice
                                        key={`readiness-${branchId}`}
                                        query={readinessQuery}
                                        view={view}
                                        actionLabel="send"
                                        onResolve={canApproveVendorOrders(user)
                                            ? (tab) => navigate(capacityReviewPath(tab, branchId))
                                            : undefined}
                                    />
                                ) : null))}
                                {!pendingSend && (
                                    <CapacityPreviewNotice
                                        preview={capacityPreview}
                                        rowsById={drawerRowsById}
                                        onRetry={() => runCapacityPreview(actionDrawer.items)}
                                        retryDisabled={savingAction || capacityPreview.status === 'loading'}
                                    />
                                )}
                                <div className="wis-order-groups">
                                    {drawerOrderGroups.map((group) => (
                                        <fieldset className="wis-order-group" key={group.key}>
                                            <legend>{group.portalVendorName || 'Portal vendor'} · Account #{group.portalVendorId}</legend>
                                            <div className="wis-order-group__destination">
                                                <span>DESTINATION</span>
                                                <strong>{group.showroomName || group.branchCode || '-'}</strong>
                                                <small>{group.pieces.length} replacement piece{group.pieces.length === 1 ? '' : 's'}</small>
                                            </div>
                                            <div className="wis-order-lines" role="list" aria-label={`Order lines for ${group.portalVendorName || 'vendor'}`}>
                                                {group.lines.map((line) => {
                                                    const capacity = pendingSend ? null : capacityByPiece.get(line.key);
                                                    return (
                                                        <div className="wis-order-line" role="listitem" key={line.key}>
                                                            <div>
                                                                <strong title={line.productName}>{line.productName || '-'}</strong>
                                                                <span className="wis-code">{line.productCode || 'No vendor product code'}</span>
                                                                {capacity && !capacity.ready && (
                                                                    <span className="wis-form-error">{capacity.code}: {capacity.message}</span>
                                                                )}
                                                            </div>
                                                            <div className="wis-order-line__specs">
                                                                <span>Qty <strong>{line.quantity}</strong></span>
                                                                <span>Net <strong>{formatMeasurement(line.netWeight, 'g')}</strong></span>
                                                                <span>Gross <strong>{formatMeasurement(line.grossWeight, 'g')}</strong></span>
                                                                {line.diamondCarat != null && <span>Diamond <strong>{formatMeasurement(line.diamondCarat, 'ct')}</strong></span>}
                                                                {capacity && <span>Capacity <strong>{capacity.ready ? 'Within allowance' : 'Blocked'}</strong></span>}
                                                                {capacity && hasCapacityFacts(capacity) && (
                                                                    <>
                                                                        <span>Norm <strong>{capacityPcs(capacity.norm)}</strong></span>
                                                                        <span>Stock <strong>{capacityPcs(capacity.stock)}</strong></span>
                                                                        <span>Incoming <strong>{capacityPcs(capacity.commitments)}</strong></span>
                                                                        <span>Requested <strong>{capacityPcs(capacity.requested)}</strong></span>
                                                                        <span>Allowance <strong>{capacityPcs(capacity.allowance)}</strong></span>
                                                                    </>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </fieldset>
                                    ))}
                                </div>
                                <AppTextarea
                                    ref={actionFocusRef}
                                    label="VENDOR INSTRUCTIONS"
                                    value={vendorInstructions}
                                    onChange={(value) => { setVendorInstructions(value); setInstructionsError(''); }}
                                    error={instructionsError}
                                    hint="Visible to the vendor in the portal"
                                    placeholder="Tell the vendor what to replenish"
                                    required
                                    disabled={savingAction || Boolean(pendingSend)}
                                    autoFocus
                                />
                                <AppTextarea
                                    label="INTERNAL NOTE"
                                    value={internalNote}
                                    onChange={setInternalNote}
                                    hint="Staff-only; never shown in the vendor portal"
                                    placeholder="Optional internal follow-up"
                                    disabled={savingAction || Boolean(pendingSend)}
                                />
                            </>
                        )}
                        {actionDrawer.action === 'skipped' && (
                            <AppTextarea
                                ref={actionFocusRef}
                                label="SKIP REASON"
                                value={reason}
                                onChange={(value) => { setReason(value); setReasonError(''); }}
                                error={reasonError}
                                placeholder="Why should these pieces not be reordered?"
                                required
                                disabled={savingAction}
                                autoFocus
                            />
                        )}
                        {actionDrawer.action !== 'send' && (
                            <AppTextarea
                                ref={actionDrawer.action === 'pending' ? actionFocusRef : undefined}
                                label="INTERNAL NOTE"
                                value={note}
                                onChange={setNote}
                                hint="Staff-only; never shown in the vendor portal"
                                placeholder="Optional internal follow-up"
                                disabled={savingAction}
                            />
                        )}
                        {actionError && (
                            <p className="wis-form-error" role="alert">{actionError}</p>
                        )}
                    </form>
                ))}
            </FormDrawer>

            <FormDrawer
                open={!!mappingRow}
                title={mappingRow?.portalVendorId ? 'Change Vendor Mapping' : 'Map Vendor Portal Account'}
                sub={mappingRow ? `Source vendor: ${mappingRow.vendorName || 'Not available'}` : ''}
                onClose={closeMapping}
                width="var(--drawer-w-responsive)"
                fallbackFocusRef={stablePageFocusRef}
                footer={mappingRow && (
                    <div className="wis-drawer-actions">
                        <AppButton variant="ghost" onClick={closeMapping} disabled={savingMapping}>Cancel</AppButton>
                        <AppButton
                            variant="primary"
                            icon={<IconStore size={13} />}
                            loading={savingMapping}
                            disabled={!mappingVendorId || portalVendorOptions.length === 0 || !mappingRow.vendorName}
                            onClick={submitMapping}
                        >
                            Save vendor mapping
                        </AppButton>
                    </div>
                )}
            >
                {mappingRow && (
                    <form className="wis-action-form" onSubmit={(event) => { event.preventDefault(); submitMapping(); }} noValidate>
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
                        {mappingRow.suggestedPortalVendorId && !mappingRow.portalVendorId && (
                            <div className="wis-block-reason">
                                <span>EXACT-NAME SUGGESTION</span>
                                <strong>{mappingRow.suggestedPortalVendorName || `Portal account #${mappingRow.suggestedPortalVendorId}`}</strong>
                                <small>Review this suggestion and choose Save vendor mapping. The piece stays blocked until the mapping is explicitly saved.</small>
                            </div>
                        )}
                        <AppDropdown
                            label="PORTAL VENDOR ACCOUNT"
                            value={mappingVendorId}
                            onChange={(value) => { setMappingVendorId(value); setMappingError(''); }}
                            options={portalVendorOptions}
                            placeholder="Select active vendor account"
                            searchable
                            allowClear={false}
                            required
                            disabled={savingMapping}
                            hint="The portal recipient is shown by name and account ID"
                        />
                        {portalVendorOptions.length === 0 && (
                            <p className="wis-form-error" role="alert">No active vendor portal accounts are available.</p>
                        )}
                        {mappingRow.blockReason && (
                            <div className="wis-block-reason">
                                <span>CURRENT BLOCK</span>
                                <strong>{mappingRow.blockReason}</strong>
                                <small>A missing Vendor Product Code, product name, required weight, or Diamond carat can keep this piece blocked after the account is mapped.</small>
                            </div>
                        )}
                        {mappingError && <p className="wis-form-error" role="alert">{mappingError}</p>}
                    </form>
                )}
            </FormDrawer>

            <FormDrawer
                open={!!historyRow}
                title="Replacement History"
                sub={historyRow ? `${historyRow.productName || 'Sold piece'} · Internal tag ${historyRow.tagId || '-'}` : ''}
                onClose={closeHistory}
                width="var(--drawer-w-responsive)"
                fallbackFocusRef={stablePageFocusRef}
                footer={<AppButton variant="secondary" onClick={closeHistory}>Close history</AppButton>}
            >
                <AsyncContentRegion busy={historyBusy} ready={historyReady} className="wis-history-region">
                    {historyError ? (
                        <div className="wis-history-state" role="alert">
                            <strong>Could not load action history</strong>
                            <span>{historyError}</span>
                            <AppButton variant="secondary" size="sm" onClick={() => openHistory(historyRow)}>Try again</AppButton>
                        </div>
                    ) : history.length === 0 ? (
                        <div className="wis-history-state">
                            <strong>No actions recorded yet</strong>
                            <span>This piece is still in its initial ready or blocked state.</span>
                        </div>
                    ) : (
                        <ol className="wis-history-list">
                            {history.map((entry) => {
                                const entryStatus = entry.queueStatus
                                    || (entry.status === 'ordered' ? 'manual_ordered' : entry.status);
                                const entryLabel = entry.status === 'ordered' && !entry.portalOrderId
                                    ? 'Manual Order Recorded'
                                    : statusLabel(entryStatus);
                                return (
                                    <li key={entry.id || `${entry.batchId}-${entry.actedAt}`}>
                                        <div className="wis-history-list__head">
                                            <span className={`wis-status wis-status--${entryStatus}`}>{entryLabel}</span>
                                            <time dateTime={entry.actedAt}>{formatDateTime(entry.actedAt)}</time>
                                        </div>
                                        <strong>{entry.actorName || 'System user'}</strong>
                                        {entry.portalOrderNo && (
                                            <div className="wis-history-order">
                                                <span>
                                                    Portal order <strong>{entry.portalOrderNo}</strong>
                                                    {entry.portalOrderStatusLabel
                                                        ? ` · ${entry.portalOrderStatusLabel}`
                                                        : entry.portalOrderStatus ? ` · ${statusLabel(portalQueueStatus(entry.portalOrderStatus))}` : ''}
                                                </span>
                                                {entry.portalVendorName && <small>{entry.portalVendorName}{entry.portalVendorId ? ` · Account #${entry.portalVendorId}` : ''}</small>}
                                                {entry.portalOrderId && (
                                                    <AppButton variant="secondary" size="sm" icon={<IconEye size={12} />} onClick={() => openPortalOrder(entry)}>
                                                        View order
                                                    </AppButton>
                                                )}
                                            </div>
                                        )}
                                        {entry.orderReference && !entry.portalOrderNo && <span>Manual reference: {entry.orderReference}</span>}
                                        {entry.vendorInstructions && <span>Vendor instructions: {entry.vendorInstructions}</span>}
                                        {entry.portalDispatchReference && (
                                            <span>
                                                Dispatch reference: {entry.portalDispatchReference}
                                                {entry.portalDispatchedAt ? ` · dispatched ${formatDateTime(entry.portalDispatchedAt)}` : ''}
                                            </span>
                                        )}
                                        {entry.vendorRemarks && <span>Vendor reply: {entry.vendorRemarks}</span>}
                                        {entry.reason && <span>Skip reason: {entry.reason}</span>}
                                        {entry.note && <span>Internal note: {entry.note}</span>}
                                    </li>
                                );
                            })}
                        </ol>
                    )}
                </AsyncContentRegion>
            </FormDrawer>
        </PageContainer>
    );
};

export default WhatIsSold;
