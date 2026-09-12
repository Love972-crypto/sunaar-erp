/* ───────────────────────────────────────────────────────────────────────
   Vendor Orders Dashboard — order analytics for both manager and vendor
   modes (detected via useAuth().user.role === 'vendor').

   .vnx redesign: slim toolbar (vendor picker · rolling-window picker ·
   date range · refresh · CSV) → clickable KpiCard status row → collapsible
   SectionCards (daily activity, top vendors, categories, branches, top
   products as a sov-style grid table). ALL data wiring, CSV builders and
   role gates are unchanged.

   Date filter accepts an explicit range (from/to) OR a rolling preset
   (last 7 / 30 / 90 / 180 / 365 days). Range wins when both are set.
   Backend filters on o.created_at; the same range is applied to every
   chart in this dashboard.
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppDatePicker, AppButton, AppDropdown, AppPagination, BrandLoader, KpiCard, SectionCard,
} from '../../components/shared/index.js';
import {
    IconBox, IconCheck, IconClock, IconDownload, IconLayers,
    IconRefresh, IconSend, IconShield, IconX,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactN, fullN } from '../../utils/numberFormat.js';
import { fetchAllPages } from '../../utils/csv.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

import '../../styles/vendors-pages.css';

/* Status tile config — each entry drives a clickable shared KpiCard.
   Accents follow the locked order-state tones: draft slate(violet),
   sent amber, confirmed indigo, completed emerald, rejected rose,
   cancelled slate(teal). */
const STATUS_TILES = [
    { key: 'pending_approval',     label: 'Pending Approval', accent: 'violet', Icon: IconShield, hint: 'Showroom orders awaiting sign-off' },
    { key: 'rejected_by_approver', label: 'Not Approved',   accent: 'rose',    Icon: IconShield, hint: 'Refused by head office' },
    { key: 'draft_cart',           label: 'Draft Carts',    accent: 'teal',    Icon: IconBox,    hint: 'Being built — not sent yet' },
    { key: 'sent_to_vendor',       label: 'Sent · Pending', accent: 'amber',   Icon: IconSend,   hint: 'Waiting on vendor action' },
    { key: 'confirmed_by_vendor',  label: 'Confirmed',      accent: 'indigo',  Icon: IconCheck,  hint: 'Vendor in production' },
    { key: 'completed',            label: 'Completed',      accent: 'emerald', Icon: IconLayers, hint: 'Fulfilled and closed' },
    { key: 'rejected_by_vendor',   label: 'Rejected',       accent: 'rose',    Icon: IconShield, hint: 'Declined — reason on file' },
    { key: 'cancelled_by_manager', label: 'Cancelled',      accent: 'teal',    Icon: IconClock,  hint: 'Withdrawn by manager' },
];

/* Vendor side never sees draft_cart (those exist only on the manager
   side until "sent"). */
/* The vendor sees nothing that happens before an order is sent — drafts and
   the whole approval step are internal. */
const VENDOR_STATUS_TILES = STATUS_TILES.filter(
    (t) => !['draft_cart', 'pending_approval', 'rejected_by_approver'].includes(t.key));

const WINDOW_PRESETS = [
    { value: '',    label: 'Custom range' },
    { value: '7',   label: 'Last 7 days'  },
    { value: '30',  label: 'Last 30 days' },
    { value: '90',  label: 'Last 90 days' },
    { value: '180', label: 'Last 180 days'},
    { value: '365', label: 'Last 365 days'},
];

const DAILY_STATUS_COLUMNS = [
    { key: 'day',       label: 'Day' },
    { key: 'orders',    label: 'Created', numeric: true },
    { key: 'sent',      label: 'Sent', numeric: true },
    { key: 'confirmed', label: 'Confirmed', numeric: true },
    { key: 'completed', label: 'Completed', numeric: true },
    { key: 'dropped',   label: 'Dropped', numeric: true },
];

const formatDailyStatusDay = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value || '—';
    return date.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
};

const escapeCsv = (v) => {
    const s = v == null ? '' : String(v);
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
};

const downloadCsv = (filename, rows) => {
    const blob = new Blob([rows.map((r) => r.map(escapeCsv).join(',')).join('\r\n')],
        { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 100);
};

export const VendorOrdersDashboard = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';

    usePageHeaderSet({
        label: isVendor ? 'Vendor Portal' : 'Vendors',
        title: 'Orders Dashboard',
        tag: 'Order pipeline, daily activity and top products for any window.',
    });

    const [vendorF, setVendorF] = useState('');
    const [days, setDays] = useState('30');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo]     = useState('');

    /* Vendor dropdown only for managers (cached read). */
    const vendorsQ = useApiQuery(
        ['vendors', 'lookup'],
        () => vendorApi.lookup(),
        { enabled: !isVendor },
    );
    const vendors = vendorsQ.data?.data || [];

    /* Analytics read (React Query). Key carries every filter so each
       window/vendor variant caches independently. Range wins over the
       rolling-window preset (same precedence the old loader used). */
    const analyticsQ = useApiQuery(
        ['vendors', 'order-analytics', { mine: isVendor, vendorF: isVendor ? null : vendorF, days, dateFrom, dateTo }],
        () => {
            const params = {};
            if (dateFrom) params.date_from = dateFrom;
            if (dateTo)   params.date_to   = dateTo;
            if (!dateFrom && !dateTo && days) params.days = days;
            if (!isVendor && vendorF) params.vendor_id = vendorF;
            return isVendor ? vendorOrderApi.analyticsMine(params) : vendorOrderApi.analytics(params);
        },
        { placeholderData: (prev) => prev },
    );
    const data = analyticsQ.data;
    const busy = analyticsQ.isFetching;
    const load = () => analyticsQ.refetch();

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (analyticsQ.error) toast.error(analyticsQ.error); }, [analyticsQ.error]);

    const counts = data?.counts || {};

    /* When user picks a preset, clear explicit range and let the rolling
       window kick in. When user types in a date input, the preset is
       implicitly "Custom range". */
    const onPickPreset = (next) => {
        setDays(next);
        if (next) { setDateFrom(''); setDateTo(''); }
    };
    const onDateFrom = (v) => { setDateFrom(v); if (v || dateTo) setDays(''); };
    const onDateTo   = (v) => { setDateTo(v);   if (v || dateFrom) setDays(''); };
    const clearRange = () => { setDateFrom(''); setDateTo(''); setDays('30'); };

    const rangeLabel = useMemo(() => {
        if (dateFrom || dateTo) return `${dateFrom || '…'} → ${dateTo || 'today'}`;
        const d = Number(days) || 30;
        return `Last ${d} day${d === 1 ? '' : 's'}`;
    }, [dateFrom, dateTo, days]);

    /* ─── CSV downloads ────────────────────────────────────────────── */
    const downloadOrdersCsv = async () => {
        try {
            const params = {};
            if (dateFrom) params.date_from = dateFrom;
            if (dateTo)   params.date_to   = dateTo;
            if (!isVendor && vendorF) params.vendor_id = vendorF;
            const all = await fetchAllPages(
                async (pageArgs) => {
                    const response = isVendor
                        ? await vendorOrderApi.listMine(pageArgs)
                        : await vendorOrderApi.list(pageArgs);
                    return {
                        rows: response.data || [],
                        pagination: response.pagination,
                    };
                },
                params,
                { perPage: PAGINATION_PAGE_SIZE },
            );
            const rows = [
                ['Order #','Vendor','Branch','Status','Items','Created','Sent','Confirmed','Completed','Cancelled','Rejected'],
                ...(all.rows.map((r) => [
                    r.order_no,
                    r.vendor_name,
                    [r.branch_code, r.branch_name].filter(Boolean).join(' - '),
                    r.status_display || r.status,
                    r.item_count,
                    r.created_at,
                    r.sent_at      || '',
                    r.confirmed_at || '',
                    r.completed_at || '',
                    r.cancelled_at || '',
                    r.rejected_at  || '',
                ])),
            ];
            downloadCsv(`vendor-orders-${new Date().toISOString().slice(0,10)}.csv`, rows);
            toast.success(`Downloaded ${all.rows.length} orders.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Download failed.'));
        }
    };

    const downloadSummaryCsv = () => {
        if (!data) return;
        const tiles = isVendor ? VENDOR_STATUS_TILES : STATUS_TILES;
        const lines = [
            ['Range', rangeLabel],
            [],
            ['Section','Key','Value'],
            ...tiles.map((t) => ['Status', t.label, counts[t.key] || 0]),
            [],
            ...(isVendor ? [] : [
                ['Top Vendors','Vendor','Orders','Items'],
                ...(data.by_vendor || []).map((v) => ['Top Vendors', v.vendor_name, v.orders, v.items]),
                [],
            ]),
            ['Categories','Category','Line Items','Pieces'],
            ...(data.by_category || []).map((c) => ['Categories', c.category_display, c.line_items, c.pieces]),
            [],
            ['Branches','Branch','Orders'],
            ...(data.by_branch || []).map((b) =>
                ['Branches', [b.branch_code, b.branch_name].filter(Boolean).join(' - ') || '(no branch)', b.orders]),
            [],
            ['Daily Trend','Day','Orders','Sent','Confirmed','Completed','Dropped'],
            ...(data.daily || []).map((d) => ['Daily', d.day, d.orders, d.sent, d.confirmed, d.completed, d.dropped]),
        ];
        downloadCsv(`vendor-orders-summary-${new Date().toISOString().slice(0,10)}.csv`, lines);
    };

    const tiles = isVendor ? VENDOR_STATUS_TILES : STATUS_TILES;
    const ordersListPath = isVendor ? '/vendor/orders' : '/vendors/orders';

    return (
        <div className="page vnx">
            {/* ── Toolbar — one slim row: filters · dates · refresh · CSV ── */}
            <div className="vnx-toolbar" role="group" aria-label="Analytics filters">
                <div className="vnx-toolbar__group">
                    {!isVendor && (
                        <div style={{ minWidth: 190 }}>
                            <AppDropdown
                              value={vendorF}
                                onChange={setVendorF}
                                options={[{ value: '', label: 'All vendors' },
                                          ...vendors.map((v) => ({ value: String(v.id), label: v.vendor_name }))]}
                                allowClear={false}
                                placeholder="All vendors"
                            />
                        </div>
                    )}
                    <div style={{ minWidth: 150 }}>
                        <AppDropdown
                          value={days}
                            onChange={onPickPreset}
                            options={WINDOW_PRESETS}
                            allowClear={false}
                        />
                    </div>
                    <div className="vnx-toolbar__group" role="group" aria-label="Date range">
                        <AppDatePicker value={dateFrom} onChange={(value) => onDateFrom(value)}
                               label="From date" />
                        <span className="vnx-toolbar__arrow" aria-hidden>→</span>
                        <AppDatePicker value={dateTo} onChange={(value) => onDateTo(value)}
                               label="To date" />
                        {(dateFrom || dateTo) && (
                            <AppButton variant="ghost" contentLayout="grid" type="button" onClick={clearRange} className="vnx-iconbtn"
                                    aria-label="Clear date range" title="Clear range">
                                <IconX size={12} />
                            </AppButton>
                        )}
                    </div>
                </div>
                <div className="vnx-toolbar__end">
                    <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />}
                               onClick={downloadSummaryCsv} disabled={!data}>
                        Summary CSV
                    </AppButton>
                    <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />}
                               onClick={downloadOrdersCsv}>
                        Orders CSV
                    </AppButton>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className={`vnx-iconbtn ${busy ? 'is-busy' : ''}`}
                        onClick={load}
                        disabled={busy}
                        aria-label="Refresh"
                        title="Refresh"
                    >
                        <IconRefresh size={15} />
                    </AppButton>
                </div>
            </div>

            {/* ONE Brand loader, gated on data EXISTENCE — the tiles/charts
               below would otherwise show 0 KPIs and false empty states on
               the first paint (RULEBOOK §5).
               The error branch comes FIRST: gating only on `!data` left a
               failed analytics read showing this loader forever, because the
               toast that reported it auto-dismisses after a few seconds
               (STATE_PATTERNS: a failed request must show a message + Retry,
               never an infinite spinner). */}
            {analyticsQ.error && !data ? (
                <div className="vnx-empty vnx-load-error" role="alert">
                    <strong>Could not load orders analytics</strong>
                    {getApiErrorMessage(analyticsQ.error, 'Try again, or contact your administrator if this continues.')}
                    <div className="vnx-load-error__action">
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconRefresh size={13} />}
                            loading={analyticsQ.isFetching}
                            onClick={load}
                        >
                            Retry
                        </AppButton>
                    </div>
                </div>
            ) : !data ? (
                <BrandLoader label="Loading orders analytics…" className="vnx-pageloader" />
            ) : (
            <>
            <div className="vnx-meta" aria-live="polite">
                <span>Showing <strong>{rangeLabel}</strong></span>
                {data?.total != null && (
                    <span><strong>{fullN(data.total)}</strong> order{data.total === 1 ? '' : 's'} in window</span>
                )}
            </div>

            {/* Status tiles — shared KpiCard, clickable for drill-through. */}
            <div className="vnx-kpis">
                {tiles.map((t) => {
                    const v = Number(counts[t.key] || 0);
                    return (
                        <AppButton variant="ghost" contentLayout="grid"
                            key={t.key}
                            type="button"
                            className="vnx-kpibtn"
                            onClick={() => navigate(`${ordersListPath}?status=${t.key}`)}
                            aria-label={`${t.label}: ${v} orders. Open the filtered orders list.`}
                        >
                            <KpiCard
                                accent={t.accent}
                                icon={<t.Icon size={16} />}
                                label={t.label}
                              value={compactN(v)}
                                title={fullN(v)}
                                sub={t.hint}
                            />
                        </AppButton>
                    );
                })}
            </div>

            {/* ── Daily activity ── */}
            <DailyStatusSection rows={data?.daily || []} />

            {/* ── Contribution lists ── */}
            {!isVendor && (
                <SectionCard id="vnx-top-vendors" title="Top Vendors" sub="by orders in window">
                    <BarList
                        rows={(data?.by_vendor || []).map((v) => ({
                            label: v.vendor_name, value: v.orders, sub: `${fullN(v.items)} items` }))}
                        valueLabel="orders"
                    />
                </SectionCard>
            )}

            <SectionCard id="vnx-by-category" title="By Category" sub="pieces ordered per category">
                <BarList
                    rows={(data?.by_category || []).map((c) => ({
                        label: c.category_display, value: c.pieces || 0,
                        sub: `${fullN(c.line_items)} line${c.line_items === 1 ? '' : 's'}` }))}
                    valueLabel="pcs"
                />
            </SectionCard>

            {!isVendor && (
                <SectionCard id="vnx-by-branch" title="By Branch" sub="orders raised per showroom">
                    <BarList
                        rows={(data?.by_branch || []).map((b) => ({
                            label: [b.branch_code, b.branch_name].filter(Boolean).join(' - ') || '(no branch)',
                            value: b.orders, sub: '' }))}
                        valueLabel="orders"
                    />
                </SectionCard>
            )}

            {/* ── Top products — grid table ── */}
            <SectionCard
                id="vnx-top-products"
                title="Top Products"
                sub={`${(data?.top_products || []).length} products · by order frequency`}
            >
                <TopProductsTable rows={data?.top_products || []} />
            </SectionCard>
            </>
            )}
        </div>
    );
};

/* ─── Subviews ─────────────────────────────────────────────────────── */

const DailyStatusSection = ({ rows }) => {
    const [page, setPage] = useState(1);
    const pageCount = Math.ceil(rows.length / PAGINATION_PAGE_SIZE);
    const safePage = Math.min(page, Math.max(1, pageCount));
    const rangeKey = `${rows[0]?.day || ''}:${rows[rows.length - 1]?.day || ''}`;
    const pageRows = rows.slice(
        (safePage - 1) * PAGINATION_PAGE_SIZE,
        safePage * PAGINATION_PAGE_SIZE,
    );

    useEffect(() => {
        setPage(1);
    }, [rangeKey]);

    useEffect(() => {
        if (page !== safePage) setPage(safePage);
    }, [page, safePage]);

    return (
        <SectionCard
            id="vnx-daily"
            title="Daily Activity"
            sub={`${rows.length} days · order status counts`}
            footer={rows.length > 0 ? (
                <AppPagination
                    page={safePage}
                    pageCount={pageCount}
                    totalRecords={rows.length}
                    onChange={setPage}
                    ariaControls="vnx-daily-table"
                    ariaLabel="Daily order status pagination"
                />
            ) : undefined}
        >
            <DailyStatusTable id="vnx-daily-table" rows={pageRows} />
        </SectionCard>
    );
};

const DailyStatusTable = ({ id, rows }) => {
    if (!rows.length) return <div className="vnx-empty">No orders in this window.</div>;
    return (
        <div id={id} className="vnx-daily" role="table" aria-label="Daily vendor order status counts">
            <div className="vnx-daily__row vnx-daily__head" role="row">
                {DAILY_STATUS_COLUMNS.map((column) => (
                    <span
                        key={column.key}
                        role="columnheader"
                        className={column.numeric ? 'is-number' : undefined}
                    >
                        {column.label}
                    </span>
                ))}
            </div>
            {rows.map((day) => (
                <div key={day.day} className="vnx-daily__row" role="row">
                    {DAILY_STATUS_COLUMNS.map((column, index) => (
                        <span
                            key={column.key}
                            role={index === 0 ? 'rowheader' : 'cell'}
                            className={[
                                'vnx-daily__cell',
                                index === 0 ? 'vnx-daily__day' : '',
                                column.numeric ? 'is-number' : '',
                            ].filter(Boolean).join(' ')}
                        >
                            <span className="vnx-daily__mobile-label">{column.label}</span>
                            <strong>
                                {column.numeric
                                    ? fullN(day[column.key] || 0)
                                    : formatDailyStatusDay(day[column.key])}
                            </strong>
                        </span>
                    ))}
                </div>
            ))}
        </div>
    );
};

const BarList = ({ rows, valueLabel = '' }) => {
    if (!rows.length) return <div className="vnx-empty">No data yet.</div>;
    const max = Math.max(1, ...rows.map((r) => r.value || 0));
    return (
        <ul className="vnx-bars">
            {rows.map((r, i) => (
                <li key={i}>
                    <div className="vnx-bar__row">
                        <span className="vnx-bar__label" title={r.label}>{r.label}</span>
                        <span className="vnx-bar__value">
                            {fullN(r.value)}<small> {valueLabel}</small>
                        </span>
                    </div>
                    <div className="vnx-bar__track">
                        <span className="vnx-bar__fill" style={{ width: `${(r.value / max) * 100}%` }} />
                    </div>
                    {r.sub && <div className="vnx-bar__sub">{r.sub}</div>}
                </li>
            ))}
        </ul>
    );
};

const TopProductsTable = ({ rows }) => {
    if (!rows.length) return <div className="vnx-empty">No ordered products yet.</div>;
    return (
        <div className="vnx-table vnx-table--topprod" role="table" aria-label="Top products">
            <div className="vnx-tr vnx-tr--head" role="row">
                <span role="columnheader">Product</span>
                <span role="columnheader">Design code</span>
                <span role="columnheader" className="num">Pcs</span>
                <span role="columnheader" className="num">Orders</span>
            </div>
            {rows.map((r, i) => (
                <div key={i} className="vnx-tr" role="row">
                    <span role="cell" className="vnx-entity__name" title={r.name}>{r.name}</span>
                    <span role="cell"><span className="vnx-code vnx-code--soft">{r.tag || '—'}</span></span>
                    <span role="cell" className="num">{fullN(r.pcs)}</span>
                    <span role="cell" className="num strong">{fullN(r.times)}</span>
                </div>
            ))}
        </div>
    );
};

export default VendorOrdersDashboard;
