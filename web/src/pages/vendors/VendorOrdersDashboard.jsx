/* ───────────────────────────────────────────────────────────────────────
   Vendor Orders Dashboard — order analytics for both manager and vendor
   modes (detected via useAuth().user.role === 'vendor').

   W6-02 (UIB-25, UIB-26, UIB-27, UIB-10, RCPT-06, RCPT-23):
     - shared AppFilterBar holds the labelled Vendor and Window dropdowns and
       the From/To AppDatePickers, which refuse a reversed range and send no
       request until it is fixed (no raw inputs, no inline widths);
     - a first-load failure is an alert with a working Try again, never an
       endless loader; the tiles and sections show skeletons while loading;
     - every KPI tile drills to the orders list carrying the same status,
       window and vendor, so the list shows what the tile counted;
     - an Ageing matrix (staff) drills to the same list by age basis, bucket
       and group, with the owner's overdue thresholds named;
     - the orders export is one server XLSX for staff and vendors alike
       (U253: the vendor's own list export), never a browser walk of every
       page, and is guarded against a second click; the summary CSV carries
       the SEC-19 report preamble.

   Date filter accepts an explicit range (from/to) OR a rolling preset
   (last 7 / 30 / 90 / 180 / 365 days). Range wins when both are set.
   Backend filters on o.created_at; the same range is applied to every
   chart in this dashboard, to the drill-through and to the export.
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import {
    AppButton, AppDataTable, AppDatePicker, AppDropdown, AppFilterBar,
    AppPagination, KpiCard, MobileDataCard, SectionCard, SelectableKpi,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import {
    IconBox, IconCheck, IconClock, IconDownload, IconLayers,
    IconRefresh, IconSend, IconShield, IconTruck,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { readBlobError } from '../../utils/workbookDownload.js';
import { compactN, fullN, prettyDate } from '../../utils/numberFormat.js';
import { downloadCsv, toCsv, toReportMeta } from '../../utils/csv.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

import '../../styles/vendors-pages.css';

/* Status tile config — each entry drives a clickable shared KpiCard.
   Accents follow the locked order-state tones: draft slate(violet),
   sent amber, confirmed indigo, dispatched blue (in transit), completed
   emerald, rejected rose, cancelled slate(teal). The completed and
   dispatched hints match VendorOrdersList: completion is the vendor's
   commercial close, not stock. */
const STATUS_TILES = [
    { key: 'pending_approval',     label: 'Pending Approval', accent: 'violet', Icon: IconShield, hint: 'Showroom orders awaiting sign-off' },
    { key: 'rejected_by_approver', label: 'Not Approved',   accent: 'rose',    Icon: IconShield, hint: 'Refused by head office' },
    { key: 'draft_cart',           label: 'Draft Carts',    accent: 'teal',    Icon: IconBox,    hint: 'Being built — not sent yet' },
    { key: 'sent_to_vendor',       label: 'Sent · Pending', accent: 'amber',   Icon: IconSend,   hint: 'Waiting on vendor action' },
    { key: 'confirmed_by_vendor',  label: 'Confirmed',      accent: 'indigo',  Icon: IconCheck,  hint: 'Vendor in production' },
    { key: 'dispatched',           label: 'Dispatched',     accent: 'blue',    Icon: IconTruck,  hint: 'In transit — pieces still committed' },
    { key: 'completed',            label: 'Completed',      accent: 'emerald', Icon: IconLayers, hint: 'Vendor marked complete — receipt may be pending' },
    { key: 'rejected_by_vendor',   label: 'Rejected',       accent: 'rose',    Icon: IconShield, hint: 'Declined — reason on file' },
    { key: 'cancelled_by_manager', label: 'Cancelled',      accent: 'teal',    Icon: IconClock,  hint: 'Withdrawn by manager' },
];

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

/* Ageing grid copy. The bucket keys come from the server (ORDER_AGEING_BUCKETS);
   anything it adds later still renders, labelled by its own key. */
const AGEING_GROUP_OPTIONS = [
    { value: 'vendor', label: 'By vendor' },
    { value: 'branch', label: 'By showroom' },
];
const BUCKET_LABELS = {
    '0-7': '0–7 days',
    '8-15': '8–15 days',
    '16-30': '16–30 days',
    '31-60': '31–60 days',
    '61+': 'Over 60 days',
    undated: 'No date recorded',
};

const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const todayYMD = () => IST_DAY.format(new Date());
const shiftYMD = (ymd, deltaDays) => {
    const [year, month, day] = String(ymd).split('-').map(Number);
    const shifted = new Date(Date.UTC(year, month - 1, day) + (deltaDays * 86_400_000));
    return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
};

/* The window every read, drill-through and export shares. An explicit range
   wins; otherwise the rolling preset becomes whole IST days ending today, so
   the exported file covers exactly the window on screen. */
const windowRange = ({ dateFrom, dateTo, days }) => {
    if (dateFrom || dateTo) return { from: dateFrom || '', to: dateTo || '' };
    const span = Number(days) || 0;
    if (!span) return { from: '', to: '' };
    const to = todayYMD();
    return { from: shiftYMD(to, -(span - 1)), to };
};

const formatDailyStatusDay = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value || '—';
    return date.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
    });
};

const saveBlob = (blob, filename) => {
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 100);
};

const loadFailure = (fallback) => (error) => { throw new Error(getApiErrorMessage(error, fallback)); };

export const VendorOrdersDashboard = () => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';

    usePageHeaderSet({
        label: isVendor ? 'Vendor Portal' : 'Vendors',
        title: 'Orders Dashboard',
        tag: 'Order pipeline, ageing and top products for any window.',
    });

    const [vendorF, setVendorF] = useState('');
    const [days, setDays] = useState('30');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo]     = useState('');
    /* { field, message } — a reversed range is refused, so no request is sent
       with it and the offending picker states why. */
    const [rangeError, setRangeError] = useState(null);
    const [exporting, setExporting] = useState(false);
    const exportingRef = useRef(false);
    const [ageingGroup, setAgeingGroup] = useState('vendor');
    const [ageingStage, setAgeingStage] = useState('sent_to_vendor');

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
            return (isVendor ? vendorOrderApi.analyticsMine(params) : vendorOrderApi.analytics(params))
                .catch(loadFailure('Order analytics could not be loaded.'));
        },
        { placeholderData: (prev) => prev, retry: false },
    );
    const data = analyticsQ.data;
    const busy = analyticsQ.isFetching;
    const load = () => analyticsQ.refetch();

    /* Ageing is a staff view: it spans vendors and showrooms, and the vendor
       API has no ageing endpoint. */
    const ageingQ = useApiQuery(
        ['vendors', 'order-ageing', { group_by: ageingGroup, vendor_id: vendorF || null }],
        () => vendorOrderApi.ageing({ group_by: ageingGroup, vendor_id: vendorF || undefined })
            .catch(loadFailure('Order ageing could not be loaded.')),
        { enabled: !isVendor, retry: false, placeholderData: (prev) => prev },
    );

    const counts = data?.counts || {};

    /* When user picks a preset, clear explicit range and let the rolling
       window kick in. When user types in a date input, the preset is
       implicitly "Custom range". */
    const onPickPreset = (next) => {
        const value = next == null ? '' : String(next);
        setDays(value);
        if (value) { setDateFrom(''); setDateTo(''); setRangeError(null); }
    };
    const onDateFrom = (v) => {
        if (v && dateTo && v > dateTo) {
            setRangeError({ field: 'from', message: `Start on or before ${prettyDate(dateTo)}.` });
            return;
        }
        setRangeError(null);
        setDateFrom(v);
        if (v || dateTo) setDays('');
    };
    const onDateTo = (v) => {
        if (v && dateFrom && v < dateFrom) {
            setRangeError({ field: 'to', message: `End on or after ${prettyDate(dateFrom)}.` });
            return;
        }
        setRangeError(null);
        setDateTo(v);
        if (v || dateFrom) setDays('');
    };
    const clearRange = () => { setDateFrom(''); setDateTo(''); setDays('30'); setRangeError(null); };
    const resetFilters = () => { setVendorF(''); clearRange(); };

    const rangeLabel = useMemo(() => {
        if (dateFrom || dateTo) return `${dateFrom ? prettyDate(dateFrom) : '…'} → ${dateTo ? prettyDate(dateTo) : 'today'}`;
        const d = Number(days) || 30;
        return `Last ${d} day${d === 1 ? '' : 's'}`;
    }, [dateFrom, dateTo, days]);

    const range = useMemo(() => windowRange({ dateFrom, dateTo, days }), [dateFrom, dateTo, days]);
    const vendorName = useMemo(
        () => vendors.find((v) => String(v.id) === vendorF)?.vendor_name || (vendorF ? `#${vendorF}` : ''),
        [vendors, vendorF],
    );

    const tiles = isVendor ? VENDOR_STATUS_TILES : STATUS_TILES;
    const ordersListPath = isVendor ? '/vendor/orders' : '/vendors/orders';

    /* Drill-through carries the tile's own status AND the window and vendor
       the tile was counted under, so the list shows exactly those orders. */
    const drillTo = (status) => {
        const params = new URLSearchParams();
        params.set('status', status);
        if (range.from) params.set('from', range.from);
        if (range.to)   params.set('to', range.to);
        if (!isVendor && vendorF) params.set('vendor_id', vendorF);
        return `${ordersListPath}?${params.toString()}`;
    };

    /* ─── Exports ──────────────────────────────────────────────────── */

    /* One server XLSX for everyone (one request, the full window, a Report
       info sheet first). Staff get the receipt and outstanding columns; the
       vendor's own export (U253) forces its own orders and leaves out every
       staff-only column. The single-flight guard stops a second click. */
    const exportOrders = async () => {
        if (exportingRef.current) return;
        exportingRef.current = true;
        setExporting(true);
        const toastId = toast.loading('Preparing the order export…');
        try {
            const params = {};
            if (range.from) params.date_from = range.from;
            if (range.to)   params.date_to   = range.to;
            if (!isVendor && vendorF) params.vendor_id = vendorF;
            const blob = await (isVendor ? vendorOrderApi.exportMineList(params) : vendorOrderApi.exportList(params));
            saveBlob(blob, `${isVendor ? 'my-orders' : 'vendor-orders'}-${todayYMD()}.xlsx`);
            toast.success(`Order export downloaded · ${rangeLabel}.`, { id: toastId });
        } catch (err) {
            /* GAP-11: a refused blob export carries its reason INSIDE the
               downloaded body, so without decoding it the screen showed a
               status fallback ("That request was not valid. Check the
               fields…") instead of the server's own "The export is limited
               to N orders. Narrow the filters and export again." */
            toast.error(getApiErrorMessage(await readBlobError(err), 'Download failed.'), { id: toastId });
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    };

    /* The summary is several tables in one file: the SEC-19 preamble once,
       then each table after a blank line, its first column naming the
       section. Counts are the dashboard's own figures; a value the server did
       not send stays blank, never 0. */
    const downloadSummaryCsv = () => {
        if (!data) return;
        const section = (name) => ({ key: 'section', label: 'Section', format: () => name });
        const tables = [
            {
                name: 'Status',
                rows: tiles.map((tile) => ({ status: tile.label, orders: counts[tile.key] })),
                columns: [section('Status'), { key: 'status', label: 'Status' }, { key: 'orders', label: 'Orders' }],
            },
            ...(isVendor ? [] : [{
                name: 'Top vendors',
                rows: data.by_vendor || [],
                columns: [section('Top vendors'), { key: 'vendor_name', label: 'Vendor' },
                    { key: 'orders', label: 'Orders' }, { key: 'items', label: 'Items' }],
            }]),
            {
                name: 'Categories',
                rows: data.by_category || [],
                columns: [section('Categories'), { key: 'category_display', label: 'Category' },
                    { key: 'line_items', label: 'Line Items' }, { key: 'pieces', label: 'Pieces' }],
            },
            ...(isVendor ? [] : [{
                name: 'Branches',
                rows: data.by_branch || [],
                columns: [section('Branches'), { key: 'branch_code', label: 'Branch Code', text: true },
                    { key: 'branch_name', label: 'Branch', format: (value, row) => value || (row.branch_code ? '' : 'No branch recorded') },
                    { key: 'orders', label: 'Orders' }],
            }]),
            {
                name: 'Daily trend',
                rows: data.daily || [],
                columns: [section('Daily trend'), { key: 'day', label: 'Day' }, { key: 'orders', label: 'Created' },
                    { key: 'sent', label: 'Sent' }, { key: 'confirmed', label: 'Confirmed' },
                    { key: 'completed', label: 'Completed' }, { key: 'dropped', label: 'Dropped' }],
            },
        ];
        const preamble = toReportMeta({
            report: 'Vendor orders summary',
            scope: isVendor ? 'Your own orders, as sent to you' : 'Every vendor order your access allows',
            filters: [
                ...(isVendor ? [] : [['Vendor', vendorF ? vendorName : 'All vendors']]),
                ['Window', rangeLabel],
            ],
            dateBasis: 'Order created date (IST)',
            generatedAt: new Date(),
            coverage: 'The figures on the Orders Dashboard for this window when the file was made.',
            notes: tables.map((table) => [`Rows: ${table.name}`, String(table.rows.length)]),
        });
        const csv = [preamble, ...tables.flatMap((table) => ['', toCsv(table.rows, table.columns)])].join('\n');
        downloadCsv(`vendor-orders-summary-${todayYMD()}.csv`, csv);
        toast.success('Summary downloaded.');
    };

    const activeFilters = [
        !isVendor && vendorF ? { key: 'vendor', label: `Vendor: ${vendorName}`, onRemove: () => setVendorF('') } : null,
        (dateFrom || dateTo) ? { key: 'range', label: `Range: ${rangeLabel}`, onRemove: clearRange } : null,
    ].filter(Boolean);

    const firstLoadFailed = Boolean(analyticsQ.error) && !data;

    return (
        <div className="page vnx">
            <AppFilterBar
                activeFilters={activeFilters}
                onReset={resetFilters}
                mobileTitle="Analytics filters"
                actions={(
                    <>
                        <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />}
                                   onClick={downloadSummaryCsv} disabled={!data}>
                            Summary CSV
                        </AppButton>
                        <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />}
                                   loading={exporting} onClick={exportOrders}>
                            Orders XLSX
                        </AppButton>
                        <AppButton variant="secondary" size="sm" icon={<IconRefresh size={14} />}
                                   loading={busy} onClick={load}>
                            Refresh
                        </AppButton>
                    </>
                )}
            >
                {!isVendor && (
                    <AppDropdown
                        label="Vendor"
                        value={vendorF}
                        onChange={(value) => setVendorF(value == null ? '' : String(value))}
                        options={[{ value: '', label: 'All vendors' },
                                  ...vendors.map((v) => ({ value: String(v.id), label: v.vendor_name }))]}
                        allowClear={false}
                        loading={vendorsQ.loading}
                        placeholder="All vendors"
                    />
                )}
                <AppDropdown
                    label="Window"
                    searchable={false}
                    value={days}
                    onChange={onPickPreset}
                    options={WINDOW_PRESETS}
                    allowClear={false}
                    placeholder="Custom range"
                />
                <AppDatePicker
                    label="From"
                    value={dateFrom}
                    max={dateTo || todayYMD()}
                    onChange={onDateFrom}
                    error={rangeError?.field === 'from' ? rangeError.message : undefined}
                />
                <AppDatePicker
                    label="To"
                    value={dateTo}
                    min={dateFrom || undefined}
                    max={todayYMD()}
                    onChange={onDateTo}
                    error={rangeError?.field === 'to' ? rangeError.message : undefined}
                />
            </AppFilterBar>

            {/* A failed first load is an alert with a working retry — never an
                endless loader (UIB-25). It is the shared SectionCard's own error
                state, not a copy of its markup, so the page cannot drift away
                from the component. Stale data keeps showing with a notice when
                only the refresh failed. */}
            {firstLoadFailed ? (
                <SectionCard
                    id="vnx-analytics-error"
                    title="Order analytics"
                    sub={rangeLabel}
                    error={analyticsQ.error}
                    errorTitle="Could not load order analytics"
                    onRetry={load}
                    retrying={busy}
                />
            ) : (
            <>
            {analyticsQ.backgroundError && (
                <div className="vnx-meta" role="status">
                    <span>Refresh failed · showing the last loaded figures for <strong>{rangeLabel}</strong></span>
                    <AppButton variant="ghost" size="sm" icon={<IconRefresh size={13} />} loading={busy} onClick={load}>
                        Try again
                    </AppButton>
                </div>
            )}
            <div className="vnx-meta" aria-live="polite">
                <span>Showing <strong>{rangeLabel}</strong></span>
                {data?.total != null && (
                    <span><strong>{fullN(data.total)}</strong> order{data.total === 1 ? '' : 's'} in window</span>
                )}
            </div>

            {/* Status tiles — shared KpiCard, each a drill-through link that
                carries the window and vendor it was counted under. */}
            <div className="vnx-kpis">
                {tiles.map((t) => {
                    if (!data) {
                        return (
                            <KpiCard
                                key={t.key}
                                accent={t.accent}
                                icon={<t.Icon size={16} />}
                                label={t.label}
                                loading
                            />
                        );
                    }
                    const v = Number(counts[t.key] || 0);
                    return (
                        <SelectableKpi
                            key={t.key}
                            to={drillTo(t.key)}
                            aria-label={`${t.label}: ${v} orders in ${rangeLabel}. Open the filtered orders list.`}
                        >
                            <KpiCard
                                accent={t.accent}
                                icon={<t.Icon size={16} />}
                                label={t.label}
                                value={compactN(v)}
                                title={fullN(v)}
                                sub={t.hint}
                            />
                        </SelectableKpi>
                    );
                })}
            </div>

            {/* ── Daily activity ── */}
            <DailyStatusSection rows={data?.daily || []} loading={!data} />

            {/* ── Ageing (staff) ── */}
            {!isVendor && (
                <AgeingSection
                    query={ageingQ}
                    group={ageingGroup}
                    onGroup={setAgeingGroup}
                    stageKey={ageingStage}
                    onStage={setAgeingStage}
                    ordersListPath={ordersListPath}
                />
            )}

            {/* ── Contribution lists ── */}
            {!isVendor && (
                <SectionCard id="vnx-top-vendors" title="Top Vendors" sub="by orders in window" loading={!data}>
                    <BarList
                        rows={(data?.by_vendor || []).map((v) => ({
                            label: v.vendor_name, value: v.orders, sub: `${fullN(v.items)} items` }))}
                        valueLabel="orders"
                    />
                </SectionCard>
            )}

            <SectionCard id="vnx-by-category" title="By Category" sub="pieces ordered per category" loading={!data}>
                <BarList
                    rows={(data?.by_category || []).map((c) => ({
                        label: c.category_display, value: c.pieces || 0,
                        sub: `${fullN(c.line_items)} line${c.line_items === 1 ? '' : 's'}` }))}
                    valueLabel="pcs"
                />
            </SectionCard>

            {!isVendor && (
                <SectionCard id="vnx-by-branch" title="By Branch" sub="orders raised per showroom" loading={!data}>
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
                sub={data ? `${(data.top_products || []).length} products · by order frequency` : 'by order frequency'}
                loading={!data}
            >
                <TopProductsTable rows={data?.top_products || []} />
            </SectionCard>
            </>
            )}
        </div>
    );
};

/* ─── Subviews ─────────────────────────────────────────────────────── */

/* Ageing matrix (RCPT-06). Rows are vendors or showrooms, columns the server's
   own day buckets. Every count links to the orders list, which reads the
   drill's status, age basis, age range, undated column, vendor and showroom
   from the URL (U253), so the list returns exactly the orders counted. */
const AgeingSection = ({ query, group, onGroup, stageKey, onStage, ordersListPath }) => {
    const ageing = query.data;
    const stages = ageing?.stages || [];
    const stage = stages.find((item) => item.key === stageKey) || stages[0] || null;
    const buckets = ageing?.buckets || [];
    const groups = useMemo(() => ageing?.groups || [], [ageing]);
    const pager = useClientPager(groups, { searchKeys: ['name', 'code'] });

    const groupName = (row) => (group === 'branch'
        ? (row.code ? `${row.code}${row.name ? ` · ${row.name}` : ''}` : (row.name || 'No showroom recorded'))
        : (row.name || 'Vendor not recorded'));

    const linkFor = (drillParams) => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(drillParams)) {
            if (value !== null && value !== undefined && value !== '') params.set(key, String(value));
        }
        return `${ordersListPath}?${params.toString()}`;
    };

    /* The server states the drill for each stage, bucket and group. A group
       row with no filter of its own ("No showroom recorded") cannot be
       expressed as a list filter at all, so it never links — it would open
       every group's orders. The totals row carries the vendor or showroom
       filter the matrix itself was read under. */
    const paramsFor = (row, base, extra = {}) => {
        if (!base) return null;
        const groupFilter = row.isTotal ? (ageing?.filters || {}) : row.filter;
        if (!groupFilter) return null;
        return { ...base, ...extra, ...groupFilter };
    };

    const cellOf = (row, bucketKey) => {
        const stageRow = stage ? row.stages?.[stage.key] : null;
        if (!stageRow) return null;
        return bucketKey ? stageRow.buckets?.[bucketKey] : stageRow.total;
    };

    const cellNode = (row, bucket) => {
        const cell = cellOf(row, bucket?.key);
        if (!cell) return 'Not available';
        const orders = Number(cell.orders || 0);
        const pieces = cell.pcs == null ? 'pieces not recorded' : `${fullN(cell.pcs)} pcs`;
        const label = bucket ? (BUCKET_LABELS[bucket.key] || bucket.key) : 'total';
        if (!orders) return <span title={`No orders · ${pieces}`}>0</span>;
        const reading = `${fullN(orders)} orders · ${pieces}`;
        const params = paramsFor(row, stage?.drill, bucket ? bucket.drill : {});
        if (!params) return <span title={`${reading} · no showroom or vendor recorded, so no list link`}>{fullN(orders)}</span>;
        return (
            <Link
                to={linkFor(params)}
                title={reading}
                aria-label={`${groupName(row)}, ${stage?.label || 'stage'}, ${label}: ${fullN(orders)} orders, ${pieces}. Open the filtered orders list.`}
            >
                {fullN(orders)}
            </Link>
        );
    };

    const overdueNode = (row) => {
        if (!stage || !stage.overdue_drill) return <span title="No owner threshold for this stage">—</span>;
        const cell = cellOf(row, null);
        if (!cell) return 'Not available';
        const value = Number(cell.overdue || 0);
        if (!value) return <span title={`Nothing past ${stage.sla_days} days`}>0</span>;
        const reading = `${fullN(value)} orders past ${stage.sla_days} days`;
        const params = paramsFor(row, stage.overdue_drill);
        if (!params) return <span title={`${reading} · no showroom or vendor recorded, so no list link`}>{fullN(value)}</span>;
        return (
            <Link
                to={linkFor(params)}
                aria-label={`${groupName(row)}, ${stage.label}, overdue past ${stage.sla_days} days: ${fullN(value)} orders. Open the filtered orders list.`}
            >
                {fullN(value)}
            </Link>
        );
    };

    const columns = [
        {
            key: 'group',
            header: group === 'branch' ? 'Showroom' : 'Vendor',
            render: (row) => (row.isTotal ? <strong>{row.name}</strong> : groupName(row)),
        },
        ...buckets.map((bucket) => ({
            key: bucket.key,
            header: BUCKET_LABELS[bucket.key] || bucket.key,
            align: 'right',
            render: (row) => cellNode(row, bucket),
        })),
        { key: 'total', header: 'Total', align: 'right', render: (row) => cellNode(row, null) },
        { key: 'overdue', header: 'Overdue', align: 'right', render: overdueNode },
    ];

    /* GAP-09 — the phone card for this table, derived from `columns` above so
       it can never drift as the owner's buckets change. The shared fallback
       kept only the first two columns plus indexes 2-5, which on a nine-column
       ageing table silently dropped "No date recorded", "Total" and
       "Overdue" — the two figures that say which vendor to chase — and left
       the first bucket unlabelled in the meta slot. So: every column after the
       group is a LABELLED field, Total and Overdue lead, and the meta slot
       stays unset. The renderers are the desktop ones untouched, so an em dash
       for a stage with no SLA and "Not available" for a missing cell read
       exactly as they do on a desktop, and never as zero. */
    const AGEING_LEAD_KEYS = ['total', 'overdue'];
    const ageingCardColumns = [
        ...columns.slice(1).filter((column) => AGEING_LEAD_KEYS.includes(column.key)),
        ...columns.slice(1).filter((column) => !AGEING_LEAD_KEYS.includes(column.key)),
    ];

    const totalsRow = ageing
        ? { id: '__totals__', isTotal: true, filter: null, name: group === 'branch' ? 'All showrooms' : 'All vendors', stages: ageing.totals?.stages || {} }
        : null;
    const rows = ageing ? [...pager.pageRows, ...(totalsRow ? [totalsRow] : [])] : [];
    const sla = ageing?.sla_days || {};

    return (
        <SectionCard
            id="vnx-ageing"
            title="Ageing"
            sub={ageing && stage ? `${stage.label} · as of ${prettyDate(ageing.as_of_date_ist)} IST` : 'orders and receipts by age'}
            loading={query.loading && !query.error}
            error={query.error}
            onRetry={() => query.refetch()}
            retrying={query.isFetching}
            backgroundError={query.backgroundError}
            updatedAt={query.updatedAt}
        >
            <AppFilterBar mobileTitle="Ageing view">
                <AppDropdown
                    label="Group by"
                    searchable={false}
                    value={group}
                    onChange={(value) => onGroup(value === 'branch' ? 'branch' : 'vendor')}
                    options={AGEING_GROUP_OPTIONS}
                    allowClear={false}
                />
                <AppDropdown
                    label="Stage"
                    searchable={false}
                    value={stage?.key || ''}
                    onChange={(value) => onStage(value == null ? '' : String(value))}
                    options={stages.map((item) => ({ value: item.key, label: item.label }))}
                    allowClear={false}
                    placeholder="Choose a stage"
                    loading={query.loading}
                />
            </AppFilterBar>

            <AppDataTable
                caption={`Order ageing ${group === 'branch' ? 'by showroom' : 'by vendor'}`}
                columns={columns}
                rows={rows}
                getRowId={(row) => (row.isTotal ? '__totals__' : `${group}-${row.id ?? 'none'}`)}
                density="compact"
                mobileCard={(row) => (
                    <MobileDataCard
                        title={columns[0].render(row)}
                        fields={ageingCardColumns.map((column) => ({
                            key: column.key,
                            label: column.header,
                            value: column.render(row),
                        }))}
                    />
                )}
                emptyTitle="Nothing is ageing here"
                emptyMessage="No order or receipt is waiting at this stage."
                pagination={{
                    page: pager.page,
                    pageCount: pager.pages,
                    totalRecords: pager.filteredTotal,
                    onChange: pager.setPage,
                    ariaLabel: 'Ageing pagination',
                }}
            />

            {ageing && stage && (
                <div className="vnx-meta">
                    <span>
                        {stage.counts === 'orders_with_receipts'
                            ? 'Counts orders holding such a receipt; pieces are received pieces.'
                            : 'Counts orders; pieces are pieces still outstanding.'}
                    </span>
                    <span>
                        Each count opens the orders list filtered to exactly these orders: the stage, the age
                        range or undated column, and the vendor or showroom. A row with no showroom recorded has
                        no list filter, so its counts are figures.
                    </span>
                    <span>
                        Overdue: vendor confirms within {sla.confirm_after_send} days of sending, delivers within{' '}
                        {sla.deliver_after_confirm} days of confirmation, receipts are verified within{' '}
                        {sla.verify_after_arrival} days of arrival.
                    </span>
                    <span>Scope: {ageing.scope}</span>
                </div>
            )}
        </SectionCard>
    );
};

const DailyStatusSection = ({ rows, loading = false }) => {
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
            sub={loading ? 'order status counts' : `${rows.length} days · order status counts`}
            loading={loading}
            footer={!loading && rows.length > 0 ? (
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
