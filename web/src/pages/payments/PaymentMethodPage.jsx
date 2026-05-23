import { Fragment, useEffect, useState } from 'react';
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

/* ─── Showroom Health drilldown — shown when a row is expanded ──────────
 *  Two compact tables: DIFF bills (sales vs payments value mismatch) and
 *  MISSING bills (sale recorded but no payment record). Customer + RSO +
 *  date so the CEO can call the right person. */
const ShowroomHealthDrilldown = ({ code, name, detail, from, to }) => {
    if (!detail || detail.busy) {
        return (
            <div style={{ padding: '12px 16px', color: 'var(--text-muted)', fontSize: 13 }}>
                Loading bill details for {name} ({code})…
            </div>
        );
    }
    const diff = detail.diffBills || [];
    const miss = detail.missingBills || [];
    if (!diff.length && !miss.length) {
        return (
            <div style={{ padding: '12px 16px', color: '#15803d', fontSize: 13 }}>
                ✓ All {code} bills match between sales and payments for {from} → {to}.
            </div>
        );
    }
    return (
        <div className="payments-health-drilldown" style={{
            padding: '12px 16px 16px',
            background: 'color-mix(in srgb, var(--gold-soft) 30%, transparent)',
            borderTop: '1px dashed var(--glass-border)',
            borderBottom: '1px dashed var(--glass-border)',
        }}>
            {!!miss.length && (
                <div style={{ marginBottom: diff.length ? 14 : 0 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#dc2626', textTransform: 'uppercase',
                                  letterSpacing: '0.06em', marginBottom: 6 }}>
                        Missing in payments — {miss.length} bill{miss.length === 1 ? '' : 's'} (sale recorded, no payment voucher synced)
                    </div>
                    <div className="payments-table-wrap">
                        <table className="payments-table" style={{ fontSize: 13 }}>
                            <thead>
                                <tr>
                                    <th>Bill #</th>
                                    <th>Date</th>
                                    <th>Customer</th>
                                    <th>RSO</th>
                                    <th style={{ textAlign: 'right' }}>Sale ₹</th>
                                </tr>
                            </thead>
                            <tbody>
                                {miss.map((b) => (
                                    <tr key={b.unique_bill_id}>
                                        <td style={{ fontFamily: 'monospace' }}>{b.invoice_no}</td>
                                        <td>{prettyDate(b.sale_date)}</td>
                                        <td>
                                            <strong>{b.customer_name || '—'}</strong>
                                            {b.customer_id && (
                                                <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>
                                                    #{b.customer_id}
                                                </span>
                                            )}
                                        </td>
                                        <td style={{ color: 'var(--text-muted)' }}>{b.rso_name || '—'}</td>
                                        <td style={{ textAlign: 'right', fontWeight: 600 }} title={fullRs(b.sale_net_value)}>
                                            {compactRs(b.sale_net_value)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
            {!!diff.length && (
                <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: '#b45309', textTransform: 'uppercase',
                                  letterSpacing: '0.06em', marginBottom: 6 }}>
                        Diff — {diff.length} bill{diff.length === 1 ? '' : 's'} (sale value ≠ payment value)
                    </div>
                    <div className="payments-table-wrap">
                        <table className="payments-table" style={{ fontSize: 13 }}>
                            <thead>
                                <tr>
                                    <th>Bill #</th>
                                    <th>Date</th>
                                    <th>Customer</th>
                                    <th>RSO</th>
                                    <th style={{ textAlign: 'right' }}>Sales ₹</th>
                                    <th style={{ textAlign: 'right' }}>Pay ₹</th>
                                    <th style={{ textAlign: 'right' }}>Diff</th>
                                </tr>
                            </thead>
                            <tbody>
                                {diff.map((b) => {
                                    const big = Math.abs(b.net_value_diff || 0) > 100;
                                    return (
                                        <tr key={b.unique_bill_id}>
                                            <td style={{ fontFamily: 'monospace' }}>{b.invoice_no}</td>
                                            <td>{prettyDate(b.sale_date)}</td>
                                            <td>
                                                <strong>{b.customer_name || '—'}</strong>
                                                {b.customer_id && (
                                                    <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>
                                                        #{b.customer_id}
                                                    </span>
                                                )}
                                            </td>
                                            <td style={{ color: 'var(--text-muted)' }}>{b.rso_name || '—'}</td>
                                            <td style={{ textAlign: 'right' }} title={fullRs(b.sale_net_value)}>
                                                {compactRs(b.sale_net_value)}
                                            </td>
                                            <td style={{ textAlign: 'right' }} title={fullRs(b.pay_net_value)}>
                                                {compactRs(b.pay_net_value)}
                                            </td>
                                            <td style={{
                                                textAlign: 'right',
                                                color: big ? '#dc2626' : 'var(--text-muted)',
                                                fontWeight: big ? 700 : 500,
                                            }} title={fullRs(b.net_value_diff)}>
                                                {b.net_value_diff > 0 ? '+' : ''}{compactRs(b.net_value_diff)}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
};

/* ─── Main page ──────────────────────────────────────────────────────── */

export const PaymentMethodPage = () => {
    const { view } = useParams();
    if (!VIEW_META[view]) return <Navigate to="/payments/dashboard" replace />;
    const meta = VIEW_META[view];

    const [from, setFrom] = useState(firstOfMonth());
    const [to,   setTo]   = useState(todayYMD());
    const [netOnly, setNetOnly] = useState(false);
    const [branchCode, setBranchCode] = useState('');     // '' = all showrooms
    const [showrooms, setShowrooms] = useState([]);
    const [busy, setBusy] = useState(false);
    const [ready, setReady] = useState(false);
    const [data, setData] = useState(null);
    const [refreshKey, setRefreshKey] = useState(0);

    /* Load showroom catalog once. */
    useEffect(() => {
        let cancelled = false;
        paymentsApi.showrooms()
            .then((r) => { if (!cancelled) setShowrooms(r.showrooms || []); })
            .catch(() => { /* non-fatal — dropdown falls back to "All" */ });
        return () => { cancelled = true; };
    }, []);

    /* Fetch insights whenever view / range / netOnly / branch / refresh changes. */
    useEffect(() => {
        let cancelled = false;
        const fetchData = async () => {
            setBusy(true);
            try {
                const r = await paymentsApi.insights({
                    view, from, to,
                    net: netOnly ? 1 : undefined,
                    branchCode: branchCode || undefined,
                });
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
    }, [view, from, to, netOnly, branchCode, refreshKey]);

    const totals = data?.totals || {};
    const byMode = data?.byMode || [];
    const branches = data?.branches || [];
    const rsos = data?.rsos || [];
    const customers = data?.customers || [];
    const dailyTrend = data?.dailyTrend || [];
    const monthlyTrend = data?.monthlyTrend || [];
    const returns = data?.returns || {};
    const showroomHealth = data?.showroomHealth || [];
    const recon = data?.reconciliation || null;

    /* Drilldown state — when a Showroom Health row is clicked, fetch the
       actual DIFF + MISSING bills for that branch. Cached per (branch,
       from, to) so reopening is instant. */
    const [openHealthCode, setOpenHealthCode] = useState(null);
    const [healthDetails,  setHealthDetails]  = useState({}); // { 'CHK:from:to': { diffBills:[], missingBills:[], busy } }
    const cacheKey = (code) => `${code}:${from}:${to}`;
    const toggleHealthRow = async (code) => {
        if (openHealthCode === code) { setOpenHealthCode(null); return; }
        setOpenHealthCode(code);
        const key = cacheKey(code);
        if (healthDetails[key]?.loaded) return;
        setHealthDetails((s) => ({ ...s, [key]: { ...(s[key] || {}), busy: true } }));
        try {
            const [diff, miss] = await Promise.all([
                paymentsApi.billHealth({ from, to, branchCode: code, status: 'DIFF',    perPage: 200 }),
                paymentsApi.billHealth({ from, to, branchCode: code, status: 'MISSING', perPage: 200 }),
            ]);
            setHealthDetails((s) => ({
                ...s,
                [key]: { diffBills: diff.rows || [], missingBills: miss.rows || [], loaded: true, busy: false },
            }));
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load bill details.'));
            setHealthDetails((s) => ({ ...s, [key]: { ...(s[key] || {}), busy: false } }));
        }
    };

    /* For the "dashboard" view (all collections) the headline number is the
       SALES-MATCHED net: payment gross + sales returns. The user's payment
       SP doesn't emit return rows, so without this correction the dashboard
       total would always exceed sales by the return amount.
       Mode-specific views (GEP/SLS/...) can't be corrected mode-by-mode
       since sales doesn't carry per-mode return info — they keep showing
       gross with a hint. */
    const headlineValue = view === 'dashboard'
        ? (returns?.net_value ?? totals.value)
        : totals.value;
    const headlineHint = view === 'dashboard'
        ? `Gross ${compactRs(returns?.gross_value || 0)} − Returns ${compactRs(Math.abs(returns?.return_value || 0))} = Net (matches sales)`
        : `${fullN(totals.bills || 0)} bills · ${fullN(totals.customers || 0)} customers`;

    const selectedShowroom = branchCode
        ? showrooms.find((s) => s.code === branchCode) || { code: branchCode, name: branchCode }
        : null;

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

            {/* ── Date range + Showroom selector ── */}
            <section className="rise d2 payments-range-controls">
                <div className="payments-range-row">
                    <SalesDateField label="From" value={from} onChange={setFrom} />
                    <SalesDateField label="To"   value={to}   onChange={setTo} />
                    <div className="payments-showroom-picker">
                        <label className="payments-picker-label">Showroom</label>
                        <select className="payments-picker-select"
                                value={branchCode}
                                onChange={(e) => setBranchCode(e.target.value)}>
                            <option value="">All Showrooms</option>
                            {showrooms.map((s) => (
                                <option key={s.code} value={s.code}>
                                    {s.code} — {s.name}
                                </option>
                            ))}
                        </select>
                    </div>
                    <button type="button" className="btn btn-secondary" onClick={onApply} disabled={busy}>
                        Apply
                    </button>
                    <button type="button" className="btn btn-ghost" onClick={onReset} disabled={busy}>
                        <IconRotate size={13} /> MTD
                    </button>
                    <div className="payments-mode-toggle" role="tablist">
                        <button type="button"
                                role="tab"
                                aria-selected={!netOnly}
                                className={`payments-toggle-btn ${!netOnly ? 'is-active' : ''}`}
                                onClick={() => setNetOnly(false)}
                                title="Show all bills including fully-returned ones. Returns net out via signed SUM.">
                            Gross
                        </button>
                        <button type="button"
                                role="tab"
                                aria-selected={netOnly}
                                className={`payments-toggle-btn ${netOnly ? 'is-active' : ''}`}
                                onClick={() => setNetOnly(true)}
                                title="Hide fully-returned bills (where sale and return cancel out to 0). Live collection only.">
                            Net
                        </button>
                    </div>
                </div>
                <div className="payments-range-meta">
                    {data && (
                        <span>
                            {prettyDate(data.range?.from)} → {prettyDate(data.range?.to)}
                            {' · '}{fullN(totals.rows || 0)} rows
                            {selectedShowroom && (
                                <> · scope: <strong>{selectedShowroom.code}</strong>{' '}
                                   {selectedShowroom.name && <span>({selectedShowroom.name})</span>}</>
                            )}
                            {netOnly ? ' · fully-returned bills hidden' : ''}
                        </span>
                    )}
                </div>
            </section>

            {/* ── Returns / Health strip ── */}
            <section className="rise d2 payments-returns-strip" style={{ marginBottom: 18 }}>
                <AsyncContentRegion busy={busy} ready={ready} minHeight={56}>
                    <div className="payments-returns-row">
                        <div className="payments-returns-cell">
                            <span className="label">Total Bills</span>
                            <span className="value">{fullN(returns.bills_total || 0)}</span>
                        </div>
                        <div className="payments-returns-cell">
                            <span className="label">With Return</span>
                            <span className="value">{fullN(returns.bills_with_return || 0)}</span>
                        </div>
                        <div className="payments-returns-cell warn">
                            <span className="label">Fully Returned</span>
                            <span className="value">{fullN(returns.bills_fully_returned || 0)}</span>
                        </div>
                        <div className="payments-returns-cell">
                            <span className="label">Partial Return</span>
                            <span className="value">{fullN(returns.bills_partial_return || 0)}</span>
                        </div>
                        <div className="payments-returns-cell">
                            <span className="label">Gross</span>
                            <span className="value" title={fullRs(returns.gross_value)}>
                                {compactRs(returns.gross_value || 0)}
                            </span>
                        </div>
                        <div className="payments-returns-cell danger">
                            <span className="label">Returns</span>
                            <span className="value" title={fullRs(returns.return_value)}>
                                {compactRs(returns.return_value || 0)}
                            </span>
                        </div>
                        <div className="payments-returns-cell strong">
                            <span className="label">Net</span>
                            <span className="value" title={fullRs(returns.net_value)}>
                                {compactRs(returns.net_value || 0)}
                            </span>
                        </div>
                    </div>
                </AsyncContentRegion>
            </section>

            {/* ── Reconciliation: Sales ↔ Payments value match ── */}
            {recon && (
                <section className="rise d2 payments-recon-panel" style={{ marginBottom: 18 }}>
                    <AsyncContentRegion busy={busy} ready={ready} minHeight={120}>
                        <div className="payments-recon-head">
                            <h3>Reconciliation — Sales vs Payments</h3>
                            <span>
                                {Math.abs(recon.diff_net || 0) < 1
                                    ? <span style={{ color: '#15803d' }}>✓ Match</span>
                                    : <span style={{ color: '#dc2626' }}>⚠ Diff {compactRs(Math.abs(recon.diff_net))}</span>}
                            </span>
                        </div>
                        <div className="payments-recon-grid">
                            <div className="payments-recon-cell sales">
                                <span className="head">SALES SIDE</span>
                                <span className="big" title={fullRs(recon.sales_net)}>{compactRs(recon.sales_net)}</span>
                                <span className="sub">
                                    {fullN(recon.sales_bills)} bills · gross {compactRs(recon.sales_gross)} · return {compactRs(recon.sales_return)}
                                </span>
                                <span className="meta">Sale lines on this date: gross (qty&gt;0 × price) − returns (|price| where qty&lt;0)</span>
                            </div>
                            <div className="payments-recon-cell pay">
                                <span className="head">PAYMENTS SIDE</span>
                                <span className="big" title={fullRs(recon.pay_net)}>{compactRs(recon.pay_net)}</span>
                                <span className="sub">
                                    {fullN(recon.pay_bills)} bills · gross {compactRs(recon.pay_gross)} − returns {compactRs(Math.abs(recon.pay_return || 0))}
                                </span>
                                <span className="meta">Payment vouchers in this date window: SUM(invoice_amt)</span>
                            </div>
                            <div className={`payments-recon-cell diff ${Math.abs(recon.diff_net || 0) < 1 ? 'good' : 'bad'}`}>
                                <span className="head">DIFF</span>
                                <span className="big" title={fullRs(recon.diff_net)}>{compactRs(recon.diff_net)}</span>
                                <span className="sub">
                                    {Math.abs(recon.diff_net || 0) < 1
                                        ? 'Sales aur Payments match kar rahe hain.'
                                        : 'Sales aur Payments alag values dikha rahe hain. Showroom Health panel me check karo.'}
                                </span>
                                <span className="meta">
                                    Legacy invoice_amt SUM: {compactRs(recon.legacy_invoice_net)} (debug only)
                                </span>
                            </div>
                        </div>
                    </AsyncContentRegion>
                </section>
            )}

            {/* ── KPI cards ── */}
            <section className="rise d2" style={{ marginBottom: 24 }}>
                <AsyncContentRegion busy={busy} ready={ready} minHeight={160}>
                    <div className="kpi-grid payments-kpi-grid">
                        <KpiCard color={meta.accent}
                                 label={meta.amountLabel}
                                 valueRs={headlineValue}
                                 hint={headlineHint} />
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
                                    <tr key={b.code}
                                        className="payments-row-clickable"
                                        onClick={() => setBranchCode(b.code === branchCode ? '' : b.code)}
                                        title={b.code === branchCode ? 'Click to clear filter' : `Filter dashboard to ${b.code}`}>
                                        <td className="dim">{i + 1}</td>
                                        <td>
                                            <div className="payments-cell-primary">{b.name}</div>
                                            <div className="payments-cell-sub">{b.code}{b.code === branchCode ? ' · selected' : ''}</div>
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

            {/* ── Showroom Health (sales ↔ payments match per showroom) ── */}
            <section className="rise d2 panel payments-panel" style={{ marginTop: 18 }}>
                <div className="payments-panel-head">
                    <h3>Showroom Health — Sales ↔ Payments Match</h3>
                    <span>{showroomHealth.length} showrooms</span>
                </div>
                <AsyncContentRegion busy={busy} ready={ready} minHeight={200}>
                    <div className="payments-table-wrap">
                        <table className="payments-table payments-health-table">
                            <colgroup>
                                <col style={{ width: 56 }} />
                                <col />
                                <col style={{ width: 80 }} />
                                <col style={{ width: 80 }} />
                                <col style={{ width: 80 }} />
                                <col style={{ width: 80 }} />
                                <col style={{ width: 120 }} />
                                <col style={{ width: 120 }} />
                                <col style={{ width: 120 }} />
                            </colgroup>
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Showroom</th>
                                    <th style={{ textAlign: 'right' }}>Bills</th>
                                    <th style={{ textAlign: 'right' }}>Match</th>
                                    <th style={{ textAlign: 'right' }}>Diff</th>
                                    <th style={{ textAlign: 'right' }}>Missing</th>
                                    <th style={{ textAlign: 'right' }}>Sales Net</th>
                                    <th style={{ textAlign: 'right' }}>Payments Net</th>
                                    <th style={{ textAlign: 'right' }}>Diff (₹)</th>
                                </tr>
                            </thead>
                            <tbody>
                                {showroomHealth.length === 0 && (
                                    <tr><td colSpan={9} className="empty-cell">
                                        No sales-vs-payments cross-check data for this window.
                                    </td></tr>
                                )}
                                {showroomHealth.map((s, i) => {
                                    const matchPct = s.bills_total > 0
                                        ? (s.bills_match / s.bills_total) * 100 : 0;
                                    const isOpen = openHealthCode === s.code;
                                    const detail = healthDetails[cacheKey(s.code)];
                                    const hasIssues = (s.bills_diff || 0) + (s.bills_missing || 0) > 0;
                                    return (
                                        <Fragment key={s.code}>
                                            <tr className={`payments-row-clickable${isOpen ? ' is-open' : ''}`}
                                                onClick={() => toggleHealthRow(s.code)}
                                                title={hasIssues
                                                    ? (isOpen ? 'Click to collapse' : 'Click to see the offending bills')
                                                    : '100% match — no diff or missing bills'}>
                                                <td className="dim">{i + 1}</td>
                                                <td>
                                                    <div className="payments-cell-primary">
                                                        {hasIssues && <span style={{ marginRight: 6 }}>{isOpen ? '▾' : '▸'}</span>}
                                                        {s.name}
                                                    </div>
                                                    <div className="payments-cell-sub">
                                                        {s.code} · {matchPct.toFixed(1)}% match
                                                    </div>
                                                </td>
                                                <td style={{ textAlign: 'right' }}>{fullN(s.bills_total)}</td>
                                                <td style={{ textAlign: 'right', color: '#15803d' }}>
                                                    {fullN(s.bills_match)}
                                                </td>
                                                <td style={{ textAlign: 'right', color: s.bills_diff > 0 ? '#b45309' : 'inherit' }}>
                                                    {fullN(s.bills_diff)}
                                                </td>
                                                <td style={{ textAlign: 'right', color: s.bills_missing > 0 ? '#dc2626' : 'inherit' }}>
                                                    {fullN(s.bills_missing)}
                                                </td>
                                                <td style={{ textAlign: 'right' }} title={fullRs(s.sale_net_value)}>
                                                    {compactRs(s.sale_net_value)}
                                                </td>
                                                <td style={{ textAlign: 'right' }} title={fullRs(s.pay_net_value)}>
                                                    {compactRs(s.pay_net_value)}
                                                </td>
                                                <td style={{
                                                    textAlign: 'right',
                                                    color: Math.abs(s.value_diff) > 1 ? '#dc2626' : 'inherit',
                                                    fontWeight: Math.abs(s.value_diff) > 1 ? 600 : 400,
                                                }} title={fullRs(s.value_diff)}>
                                                    {compactRs(s.value_diff)}
                                                </td>
                                            </tr>
                                            {isOpen && (
                                                <tr className="payments-health-drilldown-row">
                                                    <td colSpan={9} style={{ padding: 0 }}>
                                                        <ShowroomHealthDrilldown
                                                            code={s.code}
                                                            name={s.name}
                                                            detail={detail}
                                                            from={from}
                                                            to={to}
                                                        />
                                                    </td>
                                                </tr>
                                            )}
                                        </Fragment>
                                    );
                                })}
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
