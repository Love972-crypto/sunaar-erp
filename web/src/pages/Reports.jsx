import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { BrandMini } from '../components/Brand.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { reportsApi, runReport } from '../api/reports.js';

const todayYMD = () => new Date().toISOString().slice(0, 10);

const fmtCellValue = (v) => {
    if (v === null || v === undefined) return '—';
    if (v instanceof Date)              return v.toLocaleDateString('en-IN');
    if (typeof v === 'object')          return JSON.stringify(v);
    if (typeof v === 'number')          return v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
        const d = new Date(v); if (!isNaN(d)) return d.toLocaleDateString('en-IN');
    }
    return String(v);
};

const isNumericColumn = (rows, col) => {
    for (let i = 0; i < Math.min(rows.length, 20); i++) {
        const v = rows[i]?.[col];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v !== 'number') return false;
    }
    return true;
};

export const Reports = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();

    const [catalog, setCatalog]   = useState([]);
    const [activeKey, setActiveKey] = useState(null);
    const [from, setFrom]         = useState('');
    const [to,   setTo]           = useState('');
    const [busy, setBusy]         = useState(false);
    const [result, setResult]     = useState(null);   // { rows, columns, ... }
    const [error, setError]       = useState(null);   // { message, detail, code }

    useEffect(() => {
        reportsApi.catalog()
            .then((d) => {
                setCatalog(d.reports || []);
                if (d.reports?.length) setActiveKey(d.reports[0].key);
            })
            .catch((err) => toast.error(err.response?.data?.message || 'Could not load reports.'));
    }, []);

    const active = useMemo(
        () => catalog.find((r) => r.key === activeKey) || null,
        [catalog, activeKey],
    );

    // ─── When switching reports, reset dates appropriately ─────────────
    //   • datesOptional report (e.g. FY)  → leave empty → SP gets NULL → current FY
    //   • dates-required report           → default to today
    useEffect(() => {
        if (!active) return;
        if (active.datesOptional) {
            setFrom(''); setTo('');
        } else if (active.needsDates) {
            setFrom(todayYMD()); setTo(todayYMD());
        } else {
            setFrom(''); setTo('');
        }
        setResult(null);
        setError(null);
    }, [activeKey, active?.datesOptional, active?.needsDates]);

    const onRun = async (opts = {}) => {
        if (!active) return;

        // Date validation
        if (active.needsDates) {
            const bothSet   = from && to;
            const bothEmpty = !from && !to;
            if (active.datesOptional) {
                if (!bothSet && !bothEmpty) {
                    toast.error('Either fill both dates or leave both empty (for current FY).');
                    return;
                }
            } else if (!bothSet) {
                toast.error('Please pick both dates.');
                return;
            }
        }

        setBusy(true);
        setResult(null);
        setError(null);
        try {
            const t0 = performance.now();
            // Send empty strings as null so the SP gets a real NULL.
            const data = await runReport(active.key, {
                fromDate: from || null,
                toDate:   to   || null,
                ...opts,
            });
            const totalMs = Math.round(performance.now() - t0);
            setResult({ ...data, _totalMs: totalMs });
        } catch (err) {
            const data = err.response?.data || {};
            const detail = data.detail || err.message || 'Unknown error.';
            setError({
                message: data.message || 'Report failed.',
                detail,
                code:    data.code || err.code || null,
                status:  err.response?.status || null,
            });
            toast.error(detail);
        } finally {
            setBusy(false);
        }
    };

    const clearDates = () => { setFrom(''); setTo(''); };

    const onLogout = () => {
        logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    return (
        <div className="stage app-shell">
            <header className="topbar">
                <BrandMini />
                <div className="user-block">
                    <Link to="/dashboard" className="btn btn-ghost"
                          style={{ padding: '10px 16px', fontSize: 11 }}>← Dashboard</Link>
                    <span className="role-chip"><span className="dot" />{user?.role_display}</span>
                    <button className="btn btn-ghost" onClick={onLogout}
                            style={{ padding: '10px 16px', fontSize: 11 }}>Sign out</button>
                </div>
            </header>

            <main className="page reports-page">
                <section className="greet rise d1">
                    <div className="label">Reports — JewelDB</div>
                    <h1 className="name">Reports Console</h1>
                    <p className="tag">Pick a report and a date range. Data fetched live from the in-house server.</p>
                </section>

                {/* Tab strip */}
                <nav className="tab-strip rise d2" role="tablist">
                    {catalog.map((r) => (
                        <button
                            key={r.key}
                            role="tab"
                            aria-selected={r.key === activeKey}
                            className={`tab ${r.key === activeKey ? 'is-active' : ''}`}
                            onClick={() => { setActiveKey(r.key); setResult(null); }}
                        >
                            {r.name}
                        </button>
                    ))}
                </nav>

                {/* Controls + result */}
                {active && (
                    <section className="panel rise d3" style={{ marginTop: 18 }}>
                        <div className="report-head">
                            <div>
                                <h3>{active.name}</h3>
                                <p>{active.desc}</p>
                            </div>
                            <div className="report-controls">
                                {active.needsDates && (
                                    <>
                                        <label className="date-field">
                                            <span>From</span>
                                            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                                        </label>
                                        <label className="date-field">
                                            <span>To</span>
                                            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                                        </label>
                                    </>
                                )}
                                {active.cached && (
                                    <button className="btn btn-ghost" disabled={busy}
                                            onClick={() => onRun({ fresh: true })}
                                            style={{ padding: '10px 16px', fontSize: 11 }}>
                                        Refresh
                                    </button>
                                )}
                                <button className="btn btn-primary" disabled={busy}
                                        onClick={() => onRun()}
                                        style={{ padding: '12px 22px', fontSize: 12 }}>
                                    {busy ? 'Running…' : 'Run report'}
                                </button>
                            </div>
                        </div>

                        {/* FY-style hint: dates optional, NULL means current FY */}
                        {active.datesOptional && (
                            <div className="fy-hint">
                                <span>
                                    <strong>Tip:</strong> Dono dates khali rakhne par <b>current financial year</b> aata hai.
                                    Specific FY dekhna ho toh us FY ki koi bhi date pass karein (e.g. 01/04/2025 → 31/03/2026).
                                </span>
                                {(from || to) && (
                                    <button type="button" className="btn-text" onClick={clearDates}>
                                        Clear · use current FY
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Error block — shows the actual SQL Server error so we can debug */}
                        {error && (
                            <div className="error-block">
                                <div className="err-head">
                                    <span className="err-title">{error.message}</span>
                                    {error.status && <span className="err-pill">HTTP {error.status}</span>}
                                    {error.code && <span className="err-pill">{error.code}</span>}
                                </div>
                                {error.detail && (
                                    <pre className="err-detail">{error.detail}</pre>
                                )}
                                <div className="err-foot">
                                    <button className="btn btn-ghost" onClick={() => onRun()}
                                            style={{ padding: '8px 16px', fontSize: 11 }}>
                                        Retry
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Meta line */}
                        {result && (
                            <div className="result-meta">
                                <span><strong>{result.rowCount}</strong> rows</span>
                                <span>SP&nbsp;{result.executionMs}&nbsp;ms</span>
                                <span>Total&nbsp;{result._totalMs}&nbsp;ms</span>
                                {result.cached && <span className="meta-pill">cached · {Math.round(result.cacheAgeMs/1000)}s old</span>}
                            </div>
                        )}

                        {/* Results table */}
                        {result && result.rowCount > 0 && (
                            <div className="table-wrap">
                                <table className="data-table">
                                    <thead>
                                        <tr>
                                            {result.columns.map((c) => (
                                                <th key={c} className={isNumericColumn(result.rows, c) ? 'num' : ''}>{c}</th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {result.rows.map((row, i) => (
                                            <tr key={i}>
                                                {result.columns.map((c) => (
                                                    <td key={c} className={isNumericColumn(result.rows, c) ? 'num' : ''}>
                                                        {fmtCellValue(row[c])}
                                                    </td>
                                                ))}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}

                        {result && result.rowCount === 0 && (
                            <div className="empty">No rows for this selection.</div>
                        )}

                        {!result && !busy && (
                            <div className="empty">Click <b>Run report</b> to load data.</div>
                        )}
                    </section>
                )}
            </main>
        </div>
    );
};

export default Reports;
