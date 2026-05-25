import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import {
    AppButton, AppInput, AppPagination,
    EntityActiveFilters, EntityCard, EntityEmptyState,
    EntityFilterPopover, EntitySkeletonList, EntityToolbar,
} from '../../components/shared/index.js';
import { IconSearch, IconRefresh } from '../../components/ui/Icons.jsx';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const PER_PAGE = 20;

const STATUS_OPTIONS = [
    { value: 'draft_cart',           label: 'Draft Cart' },
    { value: 'sent_to_vendor',       label: 'Sent to Vendor' },
    { value: 'confirmed_by_vendor',  label: 'Confirmed' },
    { value: 'rejected_by_vendor',   label: 'Rejected' },
    { value: 'cancelled_by_manager', label: 'Cancelled' },
    { value: 'completed',            label: 'Completed' },
];

const STATUS_TONE = {
    draft_cart:           'pill-muted',
    sent_to_vendor:       'pill-mid',
    confirmed_by_vendor:  'pill-success',
    rejected_by_vendor:   'pill-danger',
    cancelled_by_manager: 'pill-muted',
    completed:            'pill-deep',
};

/**
 * Shared orders list — vendor mode (sees only own) vs manager mode (cross-vendor).
 * Detects via useAuth().user.role === 'vendor'.
 */
export const VendorOrdersList = () => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';
    const canFilterVendors = ['super_admin', 'admin', 'branch_manager', 'inventory'].includes(user?.role);
    const navigate = useNavigate();

    usePageHeaderSet({
        label: isVendor ? 'Vendor Portal' : 'Vendors',
        title: isVendor ? 'Orders Received' : 'Vendor Orders',
        tag: isVendor
            ? 'Orders sent to you by showroom managers. Confirm or reject — they wait on your action.'
            : 'Carts and confirmed orders across vendors. Send drafts when ready, complete when fulfilled.',
    });

    const [data, setData]       = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]       = useState(false);
    const [loadError, setLoadError] = useState('');
    const [q, setQ]             = useState('');
    const [statusF, setStatusF] = useState([]);
    const [vendorF, setVendorF] = useState([]);
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo]     = useState('');
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [openIds, setOpenIds] = useState(() => new Set());
    const [vendors, setVendors] = useState([]);
    const [stats, setStats]     = useState({ counts: {}, total: 0 });

    useEffect(() => {
        if (canFilterVendors) vendorApi.list({ perPage: 200 }).then((r) => setVendors(r.data || [])).catch(() => {});
    }, [canFilterVendors]);

    const loadStats = async () => {
        try {
            const fn = isVendor ? vendorOrderApi.statsMine : vendorOrderApi.stats;
            const params = !isVendor && vendorF.length ? { vendor_id: vendorF[0] } : undefined;
            const res = await fn(params);
            setStats(res || { counts: {}, total: 0 });
        } catch { /* silent — tiles just show 0 */ }
    };

    const load = async () => {
        setBusy(true); setLoadError('');
        try {
            const fn = isVendor ? vendorOrderApi.listMine : vendorOrderApi.list;
            const params = { q, status: statusF, page, perPage, date_from: dateFrom, date_to: dateTo };
            if (!isVendor && vendorF.length) params.vendor_id = vendorF[0];
            const res = await fn(params);
            setData(res);
        } catch (err) {
            const m = getApiErrorMessage(err, 'Could not load orders.');
            setLoadError(m); toast.error(m);
        } finally { setBusy(false); }
        loadStats();
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [q, statusF, vendorF, dateFrom, dateTo, page, perPage]);
    useAutoRefresh(load);

    const toggleStatus = (value) => {
        setPage(1);
        setStatusF((prev) => (prev.length === 1 && prev[0] === value ? [] : [value]));
    };

    const toggleOpen = (id) => setOpenIds((prev) => {
        const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id);
        return next;
    });

    const rows = data.data || [];
    const hasFilters = q.trim() || statusF.length || vendorF.length || dateFrom || dateTo;
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;

    const filterGroups = useMemo(() => [
        {
            key: 'status', label: 'Status', shortLabel: 'Status',
            options: STATUS_OPTIONS, selected: statusF,
            onChange: (next) => { setPage(1); setStatusF(next); },
        },
        ...(canFilterVendors ? [{
            key: 'vendor_id', label: 'Vendor', shortLabel: 'Vendor',
            options: vendors.map((v) => ({ value: String(v.id), label: v.vendor_name })),
            selected: vendorF,
            onChange: (next) => { setPage(1); setVendorF(next); },
        }] : []),
    ], [statusF, vendorF, vendors, canFilterVendors]);

    const baseDetailPath = isVendor ? '/vendor/orders' : '/vendors/orders';

    const c = stats.counts || {};
    const tiles = isVendor
        ? [
            { key: 'sent_to_vendor',      label: 'New (Awaiting You)', tone: 'amber',   value: c.sent_to_vendor || 0 },
            { key: 'confirmed_by_vendor', label: 'In Progress',        tone: 'blue',    value: c.confirmed_by_vendor || 0 },
            { key: 'completed',           label: 'Completed',          tone: 'green',   value: c.completed || 0 },
            { key: 'rejected_by_vendor',  label: 'Rejected',           tone: 'rose',    value: c.rejected_by_vendor || 0 },
          ]
        : [
            { key: 'draft_cart',          label: 'Draft Carts',        tone: 'slate',   value: c.draft_cart || 0 },
            { key: 'sent_to_vendor',      label: 'Sent · Pending',     tone: 'amber',   value: c.sent_to_vendor || 0 },
            { key: 'confirmed_by_vendor', label: 'Confirmed',          tone: 'blue',    value: c.confirmed_by_vendor || 0 },
            { key: 'completed',           label: 'Completed',          tone: 'green',   value: c.completed || 0 },
          ];

    return (
        <div className="page">
            <div className="vo-stats" role="list">
                {tiles.map((t) => {
                    const active = statusF.length === 1 && statusF[0] === t.key;
                    return (
                        <button
                            key={t.key}
                            type="button"
                            role="listitem"
                            className={`vo-stat ${active ? 'is-active' : ''}`}
                            data-tone={t.tone}
                            onClick={() => toggleStatus(t.key)}
                            aria-pressed={active}
                        >
                            <span className="vo-stat__label">{t.label}</span>
                            <span className="vo-stat__value">{t.value}</span>
                        </button>
                    );
                })}
            </div>

            <EntityToolbar
                search={(
                    <AppInput
                        placeholder={isVendor ? 'Search order number...' : 'Search order number or vendor name...'}
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        prefix={<IconSearch size={14} />}
                    />
                )}
                actions={(
                    <>
                        <input
                            type="date"
                            value={dateFrom}
                            onChange={(e) => { setPage(1); setDateFrom(e.target.value); }}
                            aria-label="From date"
                            style={{ padding: '6px 10px', fontSize: 12, border: '1px solid var(--glass-border)', borderRadius: 8, background: 'var(--surface)' }}
                        />
                        <input
                            type="date"
                            value={dateTo}
                            onChange={(e) => { setPage(1); setDateTo(e.target.value); }}
                            aria-label="To date"
                            style={{ padding: '6px 10px', fontSize: 12, border: '1px solid var(--glass-border)', borderRadius: 8, background: 'var(--surface)' }}
                        />
                        <EntityFilterPopover
                            title="Filter orders"
                            triggerLabel="Filters"
                            sections={filterGroups}
                        />
                    </>
                )}
            />
            <EntityActiveFilters groups={filterGroups} />

            <div className="entity-list-wrap">
                {showSkeleton && <EntitySkeletonList count={6} />}
                {showError && (
                    <EntityEmptyState
                        title="Could not load orders"
                        hint={loadError}
                        action={(
                            <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>
                                Retry
                            </AppButton>
                        )}
                    />
                )}
                {showEmpty && (
                    <EntityEmptyState
                        title={hasFilters ? 'No orders match your filters' : 'No orders yet'}
                        hint={hasFilters
                            ? 'Try a shorter search or clear one of the filters.'
                            : (isVendor
                                ? 'Orders sent to you by showroom managers will appear here.'
                                : 'Add approved products to a cart from Product Review to create your first order.')}
                    />
                )}

                {rows.length > 0 && (
                    <div className={`entity-list${busy ? ' is-busy' : ''}`} role="list" aria-busy={busy || undefined}>
                        {rows.map((row) => (
                            <EntityCard
                                key={row.id}
                                id={row.id}
                                isOpen={openIds.has(row.id)}
                                onToggle={() => toggleOpen(row.id)}
                                eyebrow={row.order_no}
                                title={isVendor ? `${row.item_count} item${row.item_count === 1 ? '' : 's'}` : row.vendor_name}
                                subtitle={isVendor
                                    ? new Date(row.created_at).toLocaleString()
                                    : `${row.item_count} item${row.item_count === 1 ? '' : 's'} · ${new Date(row.created_at).toLocaleString()}`}
                                status={<span className={`pill ${STATUS_TONE[row.status] || 'pill-muted'}`}>{row.status_display}</span>}
                                details={[
                                    { label: 'Order #',  value: row.order_no },
                                    { label: 'Vendor',   value: row.vendor_name },
                                    ...(row.branch_code ? [{ label: 'Branch', value: `${row.branch_code} - ${row.branch_name || ''}`.trim() }] : []),
                                    { label: 'Items',    value: row.item_count },
                                    { label: 'Status',   value: <span className={`pill ${STATUS_TONE[row.status] || 'pill-muted'}`}>{row.status_display}</span> },
                                    { label: 'Created',  value: new Date(row.created_at).toLocaleString() },
                                    ...(row.sent_at      ? [{ label: 'Sent',      value: new Date(row.sent_at).toLocaleString() }] : []),
                                    ...(row.confirmed_at ? [{ label: 'Confirmed', value: new Date(row.confirmed_at).toLocaleString() }] : []),
                                    ...(row.rejected_at  ? [{ label: 'Rejected',  value: new Date(row.rejected_at).toLocaleString() }] : []),
                                    ...(row.cancelled_at ? [{ label: 'Cancelled', value: new Date(row.cancelled_at).toLocaleString() }] : []),
                                    ...(row.completed_at ? [{ label: 'Completed', value: new Date(row.completed_at).toLocaleString() }] : []),
                                ]}
                                actions={(
                                    <AppButton
                                        variant="secondary"
                                        size="sm"
                                        onClick={() => navigate(`${baseDetailPath}/${row.id}`)}
                                    >
                                        Open
                                    </AppButton>
                                )}
                            />
                        ))}
                    </div>
                )}

                {rows.length > 0 && data.pagination.total > 0 && (
                    <AppPagination
                        currentPage={data.pagination.page}
                        totalPages={data.pagination.pages}
                        totalItems={data.pagination.total}
                        pageSize={data.pagination.perPage}
                        onPageChange={setPage}
                        onPageSizeChange={(value) => { setPage(1); setPerPage(value); }}
                    />
                )}
            </div>
        </div>
    );
};

export default VendorOrdersList;
