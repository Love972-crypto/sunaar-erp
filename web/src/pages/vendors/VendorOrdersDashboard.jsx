/* ───────────────────────────────────────────────────────────────────────
   Vendor Orders Dashboard — order analytics for both manager and vendor
   modes (detected via useAuth().user.role === 'vendor').

   Shows: status KPIs, daily trend with status breakdown, top vendors /
   categories / branches, top products by frequency, and CSV downloads
   of the raw orders list + the current summary.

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
import { AppButton, AppDropdown } from '../../components/shared/index.js';
import {
    IconBox, IconCheck, IconClock, IconDownload, IconLayers,
    IconRefresh, IconSend, IconShield, IconX,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import { compactN, fullN } from '../../utils/numberFormat.js';

/* Status tile config — each entry drives a unified `kpi-card`. Accent
   colour comes from tokens; icon is from the shared icon set. */
const STATUS_TILES = [
    { key: 'draft_cart',          label: 'Draft Carts',     tone: 'slate',  Icon: IconBox,     accent: null                    },
    { key: 'sent_to_vendor',      label: 'Sent · Pending',  tone: 'amber',  Icon: IconSend,    accent: 'var(--gold)'           },
    { key: 'confirmed_by_vendor', label: 'Confirmed',       tone: 'blue',   Icon: IconCheck,   accent: 'var(--color-info)'     },
    { key: 'completed',           label: 'Completed',       tone: 'green',  Icon: IconLayers,  accent: 'var(--success)'        },
    { key: 'rejected_by_vendor',  label: 'Rejected',        tone: 'rose',   Icon: IconShield,  accent: 'var(--danger)'         },
    { key: 'cancelled_by_manager',label: 'Cancelled',       tone: 'slate',  Icon: IconClock,   accent: null                    },
];

/* Vendor side never sees draft_cart (those exist only on the manager
   side until "sent") or cancelled_by_manager from another angle. We
   still surface them in the tile grid but skip drafts because vendor
   has nothing to do with them. */
const VENDOR_STATUS_TILES = STATUS_TILES.filter((t) => t.key !== 'draft_cart');

const WINDOW_PRESETS = [
    { value: '',    label: 'Custom range' },
    { value: '7',   label: 'Last 7 days'  },
    { value: '30',  label: 'Last 30 days' },
    { value: '90',  label: 'Last 90 days' },
    { value: '180', label: 'Last 180 days'},
    { value: '365', label: 'Last 365 days'},
];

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
        tag: '',
    });

    const [data, setData] = useState(null);
    const [busy, setBusy] = useState(true);
    const [vendorF, setVendorF] = useState('');
    const [days, setDays] = useState('30');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo]     = useState('');
    const [vendors, setVendors] = useState([]);

    /* Vendor dropdown only for managers. */
    useEffect(() => {
        if (!isVendor) {
            vendorApi.list({ perPage: 200 })
                .then((r) => setVendors(r.data || []))
                .catch(() => {});
        }
    }, [isVendor]);

    const load = async () => {
        setBusy(true);
        try {
            const params = {};
            if (dateFrom) params.date_from = dateFrom;
            if (dateTo)   params.date_to   = dateTo;
            if (!dateFrom && !dateTo && days) params.days = days;
            if (!isVendor && vendorF) params.vendor_id = vendorF;
            const res = isVendor
                ? await vendorOrderApi.analyticsMine(params)
                : await vendorOrderApi.analytics(params);
            setData(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load analytics.'));
        } finally { setBusy(false); }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [vendorF, days, dateFrom, dateTo]);
    useAutoRefresh(load);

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
            const params = { perPage: 5000, page: 1 };
            if (dateFrom) params.date_from = dateFrom;
            if (dateTo)   params.date_to   = dateTo;
            if (!isVendor && vendorF) params.vendor_id = vendorF;
            const res = isVendor
                ? await vendorOrderApi.listMine(params)
                : await vendorOrderApi.list(params);
            const rows = [
                ['Order #','Vendor','Branch','Status','Items','Created','Sent','Confirmed','Completed','Cancelled','Rejected'],
                ...((res.data || []).map((r) => [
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
            toast.success(`Downloaded ${(res.data || []).length} orders.`);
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
        <div className="page">
            <div className="vod-toolbar">
                <div className="vod-toolbar__filters">
                    {!isVendor && (
                        <div style={{ minWidth: 200 }}>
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
                    <div style={{ minWidth: 160 }}>
                        <AppDropdown
                            value={days}
                            onChange={onPickPreset}
                            options={WINDOW_PRESETS}
                            allowClear={false}
                        />
                    </div>
                    <div className="vod-daterange" role="group" aria-label="Date range">
                        <input type="date" value={dateFrom} onChange={(e) => onDateFrom(e.target.value)}
                               aria-label="From date" className="vod-date" />
                        <span className="vod-daterange__sep">→</span>
                        <input type="date" value={dateTo} onChange={(e) => onDateTo(e.target.value)}
                               aria-label="To date" className="vod-date" />
                        {(dateFrom || dateTo) && (
                            <button type="button" onClick={clearRange} className="vod-daterange__clear"
                                    aria-label="Clear date range" title="Clear range">
                                <IconX size={11} />
                            </button>
                        )}
                    </div>
                    <AppButton variant="ghost" size="sm" icon={<IconRefresh size={13} />}
                               loading={busy} onClick={load}>
                        Refresh
                    </AppButton>
                </div>
                <div className="vod-toolbar__actions">
                    <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />}
                               onClick={downloadSummaryCsv} disabled={!data}>
                        Download summary
                    </AppButton>
                    <AppButton variant="primary" size="sm" icon={<IconDownload size={13} />}
                               onClick={downloadOrdersCsv}>
                        Download orders
                    </AppButton>
                </div>
            </div>

            <div className="vod-rangeline" aria-live="polite">
                <span>Showing</span> <strong>{rangeLabel}</strong>
                {data?.total != null && <span> · {data.total} order{data.total === 1 ? '' : 's'}</span>}
            </div>

            {/* Status tiles — unified `kpi-card` pattern. Still clickable
                for filter navigation; rendered as <button> for a11y. */}
            <section className="kpi-grid vo-kpi-grid" style={{ marginTop: 12 }}>
                {tiles.map((t) => {
                    const v = Number(counts[t.key] || 0);
                    const Icon = t.Icon;
                    return (
                        <button
                            key={t.key}
                            type="button"
                            className="kpi-card vo-kpi"
                            style={t.accent ? { borderTop: `var(--app-border-width) solid ${t.accent}` } : undefined}
                            onClick={() => navigate(`${ordersListPath}?status=${t.key}`)}
                            aria-label={`${t.label}: ${v} orders. Click to filter.`}
                        >
                            <div className="label">{t.label}</div>
                            <div className="value" title={fullN(v)}>{busy ? '–' : compactN(v)}</div>
                            <p className="hint">Click to filter orders.</p>
                            {Icon && <span className="sales-kpi-icon" aria-hidden><Icon /></span>}
                        </button>
                    );
                })}
            </section>

            <div className="vod-grid">
                <DashCard title={`Daily activity · ${rangeLabel}`} span={2}>
                    <DailyChart rows={data?.daily || []} />
                </DashCard>

                {!isVendor && (
                    <DashCard title="Top vendors">
                        <BarList
                            rows={(data?.by_vendor || []).map((v) => ({
                                label: v.vendor_name, value: v.orders, sub: `${v.items} items` }))}
                            valueLabel="orders"
                        />
                    </DashCard>
                )}

                <DashCard title="By category">
                    <BarList
                        rows={(data?.by_category || []).map((c) => ({
                            label: c.category_display, value: c.pieces || 0, sub: `${c.line_items} line${c.line_items === 1 ? '' : 's'}` }))}
                        valueLabel="pcs"
                    />
                </DashCard>

                {!isVendor && (
                    <DashCard title="By branch">
                        <BarList
                            rows={(data?.by_branch || []).map((b) => ({
                                label: [b.branch_code, b.branch_name].filter(Boolean).join(' - ') || '(no branch)',
                                value: b.orders, sub: '' }))}
                            valueLabel="orders"
                        />
                    </DashCard>
                )}

                <DashCard title="Top products" span={isVendor ? 2 : 2}>
                    <TopProductsList rows={data?.top_products || []} />
                </DashCard>
            </div>
        </div>
    );
};

/* ─── Subviews ─────────────────────────────────────────────────────── */

const DashCard = ({ title, children, span = 1 }) => (
    <section className={`vod-card${span === 2 ? ' vod-card--wide' : ''}`}>
        <header className="vod-card__head">
            <h3>{title}</h3>
        </header>
        <div className="vod-card__body">{children}</div>
    </section>
);

const DailyChart = ({ rows }) => {
    if (!rows.length) return <EmptyState text="No orders in this window." />;
    const max = Math.max(1, ...rows.map((r) => r.orders || 0));
    return (
        <div className="vod-chart">
            <div className="vod-chart__grid">
                {rows.map((d) => {
                    const h = Math.round((d.orders / max) * 100);
                    /* Stacked completed segment grows from the bottom. */
                    const ch = d.orders ? Math.round(((d.completed || 0) / d.orders) * h) : 0;
                    const title = `${d.day} · ${d.orders} created (sent: ${d.sent || 0}, confirmed: ${d.confirmed || 0}, completed: ${d.completed || 0}${d.dropped ? `, dropped: ${d.dropped}` : ''})`;
                    return (
                        <div key={d.day} className="vod-chart__col" title={title}>
                            <div className="vod-chart__bar" style={{ height: `${h}%` }}>
                                <div className="vod-chart__bar-done" style={{ height: `${ch}%` }} />
                            </div>
                        </div>
                    );
                })}
            </div>
            <div className="vod-chart__legend">
                <span><i className="vod-dot vod-dot--all" />Created</span>
                <span><i className="vod-dot vod-dot--done" />Completed</span>
            </div>
        </div>
    );
};

const BarList = ({ rows, valueLabel = '' }) => {
    if (!rows.length) return <EmptyState text="No data yet." />;
    const max = Math.max(1, ...rows.map((r) => r.value || 0));
    return (
        <ul className="vod-bars">
            {rows.map((r, i) => (
                <li key={i} className="vod-bar">
                    <div className="vod-bar__row">
                        <span className="vod-bar__label" title={r.label}>{r.label}</span>
                        <span className="vod-bar__value">{r.value}<small> {valueLabel}</small></span>
                    </div>
                    <div className="vod-bar__track">
                        <div className="vod-bar__fill" style={{ width: `${(r.value / max) * 100}%` }} />
                    </div>
                    {r.sub && <div className="vod-bar__sub">{r.sub}</div>}
                </li>
            ))}
        </ul>
    );
};

const TopProductsList = ({ rows }) => {
    if (!rows.length) return <EmptyState text="No ordered products yet." />;
    return (
        <table className="vod-table">
            <thead>
                <tr><th>Product</th><th>Design Code</th><th>Pcs</th><th>Orders</th></tr>
            </thead>
            <tbody>
                {rows.map((r, i) => (
                    <tr key={i}>
                        <td>{r.name}</td>
                        <td>{r.tag}</td>
                        <td>{r.pcs}</td>
                        <td>{r.times}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
};

const EmptyState = ({ text }) => (
    <div className="vod-empty">{text}</div>
);

export default VendorOrdersDashboard;
