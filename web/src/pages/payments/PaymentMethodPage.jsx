import { useEffect, useState } from 'react';
import { useParams, Navigate, Link } from 'react-router-dom';
import toast from 'react-hot-toast';

import { paymentsApi } from '../../api/payments.js';
import { IconReports, IconRotate } from '../../components/ui/Icons.jsx';
import { SalesDateField } from '../../components/sales/SalesDateField.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { compactRs, fullRs, fullN, prettyDate, prettyMonth }
    from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';

/* ─── View configuration ─────────────────────────────────────────────── */

const VIEW_META = {
    'dashboard': {
        label:  'Payments Dashboard',
        tag:    'Sabhi modes pe collection KPIs — branches, RSOs, customers.',
        accent: '#c8a15a',
        amountLabel: 'Total Collection',
    },
    'gep': {
        label:  'GEP Collections',
        tag:    'Gold Exchange Program — sirf wo bills jin me GEP component hai.',
        accent: '#c89537',
        amountLabel: 'GEP Amount',
    },
    'sls': {
        label:  'SLS Collections',
        tag:    'Sales-linked-savings collections.',
        accent: '#e11d48',
        amountLabel: 'SLS Amount',
    },
    'advance': {
        label:  'Advance Collections',
        tag:    'Advance bookings aur partial payments.',
        accent: '#16a34a',
        amountLabel: 'Advance Amount',
    },
    'booking': {
        label:  'Booking Collections',
        tag:    'Order-booking payments.',
        accent: '#0ea5e9',
        amountLabel: 'Booking Amount',
    },
    'customer-order': {
        label:  'Customer Order Payments',
        tag:    'Customer special-order payments (COA).',
        accent: '#7c3aed',
        amountLabel: 'COA Amount',
    },
    'others': {
        label:  'Other Payments',
        tag:    'Cash / Cheque / UPI / NEFT / Card / App / Credit / CN / GRN / IBT / SEP.',
        accent: '#475569',
        amountLabel: 'Others Amount',
    },
};

const VIEW_LIST = Object.keys(VIEW_META);

/* ─── Date helpers (matches sales conventions) ───────────────────────── */
const todayYMD = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const firstOfMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

/* ─── Small presentational components ────────────────────────────────── */

/** Single-color amount bar (with optional label/value above). */
const AmountBar = ({ value, max, color = '#c8a15a', height = 6 }) => {
    const pct = max > 0 ? Math.min(100, (Math.abs(value) / max) * 100) : 0;
    return (
        <div style={{
            height, background: '#eef0f3', borderRadius: 999, overflow: 'hidden',
        }}>
            <div style={{
                height: '100%', width: `${pct}%`, background: color,
                borderRadius: 999, transition: 'width 240ms ease',
            }} />
        </div>
    );
};

/** Mode-mix legend bar — stacked horizontal showing all 16 modes. */
const ModeMixBar = ({ modes = [], height = 10 }) => {
    const totalAbs = modes.reduce((s, m) => s + Math.abs(m.value || 0), 0);
    if (totalAbs <= 0) {
        return <div style={{ height, background: '#eef0f3', borderRadius: 999 }} />;
    }
    return (
        <div style={{ display: 'flex', height, borderRadius: 999, overflow: 'hidden', background: '#eef0f3' }}>
            {modes.map((m, i) => {
                const pct = Math.abs(m.value) / totalAbs * 100;
                if (pct < 0.3) return null;
                return (
                    <div key={m.mode}
                         title={`${m.label}: ${fullRs(m.value)} (${pct.toFixed(1)}%)`}
                         style={{
                             width: `${pct}%`,
                             background: MODE_COLORS[i % MODE_COLORS.length],
                         }} />
                );
            })}
        </div>
    );
};

const MODE_COLORS = [
    '#c8a15a', '#0ea5e9', '#16a34a', '#dc2626', '#7c3aed', '#f97316',
    '#0891b2', '#65a30d', '#db2777', '#475569', '#facc15', '#06b6d4',
    '#8b5cf6', '#ea580c', '#10b981', '#64748b',
];

/* ─── Main page ──────────────────────────────────────────────────────── */

export const PaymentMethodPage = () => {
    const { view } = useParams();
    if (!VIEW_META[view]) return <Navigate to="/payments/dashboard" replace />;
    const meta = VIEW_META[view];

    const [from, setFrom] = useState(firstOfMonth());
    const [to,   setTo]   = useState(todayYMD());
    const [busy, setBusy] = useState(false);
    const [ready, setReady] = useState(false);
    const [data, setData] = useState(null);
    const [refreshKey, setRefreshKey] = useState(0);

    /* Fetch insights whenever view / range / refreshKey changes. */
    useEffect(() => {
        let cancelled = false;
        const fetchData = async () => {
            setBusy(true);
            try {
                const r = await paymentsApi.insights({ view, from, to });
                if (cancelled) return;
                setData(r);
                setReady(true);
            } catch (err) {
                if (cancelled) return;
                toast.error(getApiErrorMessage(err));
            } finally {
                if (!cancelled) setBusy(false);
            }
        };
        fetchData();
        return () => { cancelled = true; };
    }, [view, from, to, refreshKey]);

    const totals = data?.totals || {};
    const byMode = data?.byMode || [];
    const branches = data?.branches || [];
    const rsos = data?.rsos || [];
    const customers = data?.customers || [];
    const dailyTrend = data?.dailyTrend || [];
    const monthlyTrend = data?.monthlyTrend || [];

    /* Max values for visual scaling */
    const maxBranch   = Math.max(1, ...branches.map((b) => Math.abs(b.value || 0)));
    const maxRso      = Math.max(1, ...rsos.map((r) => Math.abs(r.value || 0)));
    const maxCustomer = Math.max(1, ...customers.map((c) => Math.abs(c.value || 0)));
    const maxMonth    = Math.max(1, ...monthlyTrend.map((m) => Math.abs(m.value || 0)));
    const maxDay      = Math.max(1, ...dailyTrend.map((d) => Math.abs(d.value || 0)));

    const onReset = () => {
        setFrom(firstOfMonth());
        setTo(todayYMD());
        setRefreshKey((k) => k + 1);
    };

    const onApply = () => setRefreshKey((k) => k + 1);

    return (
        <div className="page payments-page">
            {/* ── Greet header ── */}
            <section className="greet rise d1">
                <div className="label">
                    <IconReports size={11} />&nbsp;PAYMENTS — {view.replace(/-/g, ' ').toUpperCase()}
                </div>
                <h1 className="name">{meta.label}</h1>
                <p className="tag">{meta.tag}</p>
            </section>

            {/* ── View-tab strip ── */}
            <section className="rise d1 payments-tabstrip" style={{ marginBottom: 18 }}>
                <div className="payments-tabs">
                    {VIEW_LIST.map((v) => (
                        <Link key={v}
                              to={`/payments/${v}`}
                              className={`payments-tab ${v === view ? 'is-active' : ''}`}
                              style={v === view ? { borderColor: VIEW_META[v].accent } : undefined}>
                            {VIEW_META[v].label.replace(/ Collections?| Payments| Dashboard/g, '').trim() || VIEW_META[v].label}
                        </Link>
                    ))}
                </div>
            </section>

            {/* ── Date range controls ── */}
            <section className="rise d2 payments-range-controls">
                <div className="payments-range-row">
                    <SalesDateField label="From" value={from} onChange={setFrom} />
                    <SalesDateField label="To"   value={to}   onChange={setTo} />
                    <button type="button" className="btn btn-secondary" onClick={onApply} disabled={busy}>
                        Apply
                    </button>
                    <button type="button" className="btn btn-ghost" onClick={onReset} disabled={busy}>
                        <IconRotate size={13} /> MTD
                    </button>
                </div>
                <div className="payments-range-meta">
                    {data && (
                        <span>{prettyDate(data.range?.from)} → {prettyDate(data.range?.to)}
                              · {fullN(totals.rows || 0)} rows</span>
                    )}
                </div>
            </section>

            {/* ── KPI cards ── */}
            <section className="rise d2" style={{ marginBottom: 24 }}>
                <AsyncContentRegion busy={busy} ready={ready} minHeight={160}>
                    <div className="kpi-grid payments-kpi-grid">
                        <KpiCard color={meta.accent}
                                 label={meta.amountLabel}
                                 valueRs={totals.value}
                                 hint={`${fullN(totals.bills || 0)} bills · ${fullN(totals.customers || 0)} customers`} />
                        <KpiCard color="#0ea5e9"
                                 label="Branches"
                                 valueRaw={fullN(totals.branches || 0)}
                                 hint={`${fullN(totals.rsos || 0)} RSOs active`} />
                        <KpiCard color="#16a34a"
                                 label="Avg per Bill"
                                 valueRs={totals.avg_bill}
                                 hint={`${fullN(totals.bills || 0)} bills`} />
                        <KpiCard color="#7c3aed"
                                 label="Customers Touched"
                                 valueRaw={fullN(totals.customers || 0)}
                                 hint={`${fullN(totals.rows || 0)} collection rows`} />
                    </div>
                </AsyncContentRegion>
            </section>

            {/* ── Two-column: Mode mix + Monthly trend ── */}
            <section className="rise d2 payments-twocol">
                {/* Mode mix */}
                <div className="panel payments-panel">
                    <div className="payments-panel-head">
                        <h3>Payment Mode Mix</h3>
                        <span>Top contributors first</span>
                    </div>
                    <AsyncContentRegion busy={busy} ready={ready} minHeight={280}>
                        <div style={{ marginBottom: 14 }}>
                            <ModeMixBar modes={byMode} />
                        </div>
                        <div className="payments-mode-list">
                            {byMode.slice(0, 8).filter((m) => Math.abs(m.value) > 0).map((m, i) => (
                                <div key={m.mode} className="payments-mode-row">
                                    <span className="payments-mode-dot"
                                          style={{ background: MODE_COLORS[i % MODE_COLORS.length] }} />
                                    <span className="payments-mode-label">{m.label}</span>
                                    <span className="payments-mode-value" title={fullRs(m.value)}>
                                        {compactRs(m.value)}
                                    </span>
                                    <span className="payments-mode-pct">{m.pct.toFixed(1)}%</span>
                                </div>
                            ))}
                            {byMode.every((m) => !m.value) && (
                                <p className="empty-text">No collections in this range.</p>
                            )}
                        </div>
                    </AsyncContentRegion>
                </div>

                {/* Monthly trend */}
                <div className="panel payments-panel">
                    <div className="payments-panel-head">
                        <h3>13-Month Trend</h3>
                        <span>Rolling window</span>
                    </div>
                    <AsyncContentRegion busy={busy} ready={ready} minHeight={280}>
                        <div className="payments-month-bars">
                            {monthlyTrend.length === 0 && <p className="empty-text">No monthly data.</p>}
                            {monthlyTrend.map((m) => (
                                <div key={m.month} className="payments-month-bar"
                                     title={`${prettyMonth(m.month)} · ${fullRs(m.value)} · ${fullN(m.bills)} bills`}>
                                    <div className="payments-month-fill"
                                         style={{
                                             height: `${(Math.abs(m.value) / maxMonth) * 100}%`,
                                             background: meta.accent,
                                         }} />
                                    <span className="payments-month-label">{m.month.slice(5)}</span>
                                </div>
                            ))}
                        </div>
                        <div className="payments-month-meta">
                            {monthlyTrend.length > 0 && (
                                <span>
                                    Peak: {compactRs(maxMonth)} in {prettyMonth(
                                        monthlyTrend.reduce((p, c) => (Math.abs(c.value) > Math.abs(p.value) ? c : p)).month
                                    )}
                                </span>
                            )}
                        </div>
                    </AsyncContentRegion>
                </div>
            </section>

            {/* ── Daily trend (mini-line) ── */}
            <section className="rise d2 panel payments-panel" style={{ marginTop: 18 }}>
                <div className="payments-panel-head">
                    <h3>Daily Collection — {prettyDate(data?.range?.from)} → {prettyDate(data?.range?.to)}</h3>
                    <span>{dailyTrend.length} days</span>
                </div>
                <AsyncContentRegion busy={busy} ready={ready} minHeight={180}>
                    <div className="payments-daily-bars">
                        {dailyTrend.length === 0 && <p className="empty-text">No daily data.</p>}
                        {dailyTrend.map((d) => (
                            <div key={d.date} className="payments-daily-bar"
                                 title={`${prettyDate(d.date)} · ${fullRs(d.value)} · ${fullN(d.bills)} bills`}>
                                <div className="payments-daily-fill"
                                     style={{
                                         height: `${(Math.abs(d.value) / maxDay) * 100}%`,
                                         background: meta.accent,
                                     }} />
                            </div>
                        ))}
                    </div>
                </AsyncContentRegion>
            </section>

            {/* ── Top Branches ── */}
            <section className="rise d2 panel payments-panel" style={{ marginTop: 18 }}>
                <div className="payments-panel-head">
                    <h3>Top Showrooms</h3>
                    <span>{branches.length} branches</span>
                </div>
                <AsyncContentRegion busy={busy} ready={ready} minHeight={200}>
                    <div className="payments-table-wrap">
                        <table className="payments-table">
                            <colgroup>
                                <col style={{ width: 56 }} />
                                <col />
                                <col style={{ width: 130 }} />
                                <col style={{ width: 90 }} />
                                <col style={{ width: 100 }} />
                                <col style={{ width: 220 }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Showroom</th>
                                    <th style={{ textAlign: 'right' }}>{meta.amountLabel}</th>
                                    <th style={{ textAlign: 'right' }}>Bills</th>
                                    <th style={{ textAlign: 'right' }}>Customers</th>
                                    <th>Share</th>
                                </tr>
                            </thead>
                            <tbody>
                                {branches.length === 0 && (
                                    <tr><td colSpan={6} className="empty-cell">No showroom data.</td></tr>
                                )}
                                {branches.map((b, i) => (
                                    <tr key={b.code}>
                                        <td className="dim">{i + 1}</td>
                                        <td>
                                            <div className="payments-cell-primary">{b.name}</div>
                                            <div className="payments-cell-sub">{b.code}</div>
                                        </td>
                                        <td style={{ textAlign: 'right' }} title={fullRs(b.value)}>
                                            {compactRs(b.value)}
                                        </td>
                                        <td style={{ textAlign: 'right' }}>{fullN(b.bills)}</td>
                                        <td style={{ textAlign: 'right' }}>{fullN(b.customers)}</td>
                                        <td>
                                            <AmountBar value={b.value} max={maxBranch} color={meta.accent} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </AsyncContentRegion>
            </section>

            {/* ── Top RSOs ── */}
            <section className="rise d2 panel payments-panel" style={{ marginTop: 18 }}>
                <div className="payments-panel-head">
                    <h3>Top RSOs</h3>
                    <span>{rsos.length} RSOs</span>
                </div>
                <AsyncContentRegion busy={busy} ready={ready} minHeight={200}>
                    <div className="payments-table-wrap">
                        <table className="payments-table">
                            <colgroup>
                                <col style={{ width: 56 }} />
                                <col />
                                <col style={{ width: 130 }} />
                                <col style={{ width: 90 }} />
                                <col style={{ width: 100 }} />
                                <col style={{ width: 220 }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>RSO</th>
                                    <th style={{ textAlign: 'right' }}>{meta.amountLabel}</th>
                                    <th style={{ textAlign: 'right' }}>Bills</th>
                                    <th style={{ textAlign: 'right' }}>Customers</th>
                                    <th>Share</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rsos.length === 0 && (
                                    <tr><td colSpan={6} className="empty-cell">No RSO data.</td></tr>
                                )}
                                {rsos.map((r, i) => (
                                    <tr key={r.name}>
                                        <td className="dim">{i + 1}</td>
                                        <td>{r.name}</td>
                                        <td style={{ textAlign: 'right' }} title={fullRs(r.value)}>
                                            {compactRs(r.value)}
                                        </td>
                                        <td style={{ textAlign: 'right' }}>{fullN(r.bills)}</td>
                                        <td style={{ textAlign: 'right' }}>{fullN(r.customers)}</td>
                                        <td>
                                            <AmountBar value={r.value} max={maxRso} color={meta.accent} />
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </AsyncContentRegion>
            </section>

            {/* ── Top Customers ── */}
            <section className="rise d2 panel payments-panel" style={{ marginTop: 18 }}>
                <div className="payments-panel-head">
                    <h3>Top Customers</h3>
                    <span>{customers.length} customers</span>
                </div>
                <AsyncContentRegion busy={busy} ready={ready} minHeight={200}>
                    <div className="payments-table-wrap">
                        <table className="payments-table">
                            <colgroup>
                                <col style={{ width: 56 }} />
                                <col />
                                <col style={{ width: 110 }} />
                                <col style={{ width: 130 }} />
                                <col style={{ width: 80 }} />
                                <col style={{ width: 110 }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Customer</th>
                                    <th>Branch</th>
                                    <th style={{ textAlign: 'right' }}>{meta.amountLabel}</th>
                                    <th style={{ textAlign: 'right' }}>Bills</th>
                                    <th>Last Date</th>
                                </tr>
                            </thead>
                            <tbody>
                                {customers.length === 0 && (
                                    <tr><td colSpan={6} className="empty-cell">No customer data.</td></tr>
                                )}
                                {customers.map((c, i) => (
                                    <tr key={c.id}>
                                        <td className="dim">{i + 1}</td>
                                        <td>
                                            <div className="payments-cell-primary">{c.name || '—'}</div>
                                            <div className="payments-cell-sub">{c.id}</div>
                                        </td>
                                        <td className="dim">{c.branch_code}</td>
                                        <td style={{ textAlign: 'right' }} title={fullRs(c.value)}>
                                            {compactRs(c.value)}
                                        </td>
                                        <td style={{ textAlign: 'right' }}>{fullN(c.bills)}</td>
                                        <td className="dim">{prettyDate(c.last_date)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </AsyncContentRegion>
            </section>
        </div>
    );
};

/* ─── KPI card ───────────────────────────────────────────────────────── */
const KpiCard = ({ color, label, valueRs, valueRaw, hint }) => (
    <article className="kpi-card payments-kpi" style={{ borderTop: `3px solid ${color}` }}>
        <div className="label">{label}</div>
        <div className="value" title={valueRs !== undefined ? fullRs(valueRs) : undefined}>
            {valueRs !== undefined ? compactRs(valueRs) : valueRaw}
        </div>
        {hint && <p className="hint">{hint}</p>}
    </article>
);

export default PaymentMethodPage;
