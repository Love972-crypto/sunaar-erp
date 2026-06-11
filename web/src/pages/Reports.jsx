import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { reportsApi, runReport } from '../api/reports.js';
import {
    IconPlay, IconStop, IconRefresh, IconRotate,
} from '../components/ui/Icons.jsx';
import { Pagination } from '../components/ui/Pagination.jsx';
import { AppButton, AppDatePicker } from '../components/shared/index.js';
import { cleanUiText, getApiErrorMessage } from '../utils/errorText.js';
import { prettyDate } from '../utils/numberFormat.js';

const todayYMD = () => new Date().toISOString().slice(0, 10);
const PAGE_SIZE = 20;

const fmtCellValue = (v) => {
    if (v === null || v === undefined) return '-';
    if (v instanceof Date)              return prettyDate(v.toISOString().slice(0, 10));
    if (typeof v === 'object')          return JSON.stringify(v);
    if (typeof v === 'number')          return v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return prettyDate(v);
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v)) {
        const d = new Date(v); if (!isNaN(d)) return prettyDate(d.toISOString().slice(0, 10));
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

const fmtElapsed = (ms) => {
    const s = Math.floor(ms / 1000);
    if (s < 60) return `${s}s`;
    return `${Math.floor(s / 60)}m ${s % 60}s`;
};

export const Reports = () => {
    const [catalog, setCatalog]     = useState([]);
    const [activeKey, setActiveKey] = useState(null);
    const [from, setFrom]           = useState('');
    const [to,   setTo]             = useState('');
    const [instNo, setInstNo]       = useState(6);
    const [busy, setBusy]           = useState(false);
    const [elapsed, setElapsed]     = useState(0);
    const [result, setResult]       = useState(null);
    const [error, setError]         = useState(null);
    const [page, setPage]           = useState(1);
    const [perPage, setPerPage]     = useState(PAGE_SIZE);

    const abortRef = useRef(null);
    const timerRef = useRef(null);

    useEffect(() => {
        reportsApi.catalog()
            .then((d) => {
                setCatalog(d.reports || []);
                if (d.reports?.length) setActiveKey(d.reports[0].key);
            })
            .catch((err) => toast.error(getApiErrorMessage(err, 'Could not load reports.')));
    }, []);

    const active = useMemo(
        () => catalog.find((r) => r.key === activeKey) || null,
        [catalog, activeKey],
    );

    useEffect(() => {
        if (!active) return;
        if (active.datesOptional) { setFrom(''); setTo(''); }
        else if (active.needsDates) { setFrom(todayYMD()); setTo(todayYMD()); }
        else { setFrom(''); setTo(''); }
        if (active.needsPrematuredInstNo) setInstNo(active.prematuredInstNoDefault ?? 6);
        setResult(null);
        setError(null);
    }, [activeKey, active?.datesOptional, active?.needsDates, active?.needsPrematuredInstNo]);

    // Cleanup on unmount: abort any in-flight request + clear timer.
    useEffect(() => () => {
        abortRef.current?.abort();
        if (timerRef.current) clearInterval(timerRef.current);
    }, []);

    // Reset pagination when a new report result arrives.
    useEffect(() => { setPage(1); }, [result]);

    const pagedRows = useMemo(() => {
        if (!result?.rows?.length) return [];
        const start = (page - 1) * perPage;
        return result.rows.slice(start, start + perPage);
    }, [result, page, perPage]);

    const onRun = async (opts = {}) => {
        if (!active) return;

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

        // Set up abort + elapsed timer
        const controller = new AbortController();
        abortRef.current = controller;

        const t0 = performance.now();
        setBusy(true);
        setResult(null);
        setError(null);
        setElapsed(0);
        timerRef.current = setInterval(() => {
            setElapsed(Math.round(performance.now() - t0));
        }, 250);

        try {
            const data = await runReport(active.key, {
                fromDate: from || null,
                toDate:   to   || null,
                prematuredInstNo: active.needsPrematuredInstNo ? instNo : undefined,
                signal:   controller.signal,
                ...opts,
            });
            const totalMs = Math.round(performance.now() - t0);
            setResult({ ...data, _totalMs: totalMs });
        } catch (err) {
            if (err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
                toast('Cancelled.', { icon: '!' });
            } else {
                const data = err.response?.data || {};
                const detail = getApiErrorMessage(err, 'Unknown error.');
                setError({
                    message: cleanUiText(data.message || 'Report failed.'),
                    detail,
                    code:    data.code || err.code || null,
                    status:  err.response?.status || null,
                });
                toast.error(detail);
            }
        } finally {
            clearInterval(timerRef.current);
            timerRef.current = null;
            abortRef.current = null;
            setBusy(false);
        }
    };

    const onCancel = () => abortRef.current?.abort();
    const clearDates = () => { setFrom(''); setTo(''); };

    return (
        <div className="page reports-page">
                <section className="greet rise d1">
                    <div className="label">Reports - Business Console</div>
                    <h1 className="name">Reports Console</h1>
                    <p className="tag">Choose a report and date range, then run live business results when you need them.</p>
                </section>

                {/* Tab strip - horizontally scrollable on mobile */}
                <nav className="tab-strip rise d2" role="tablist">
                    {catalog.map((r) => (
                        <button
                            key={r.key}
                            role="tab"
                            aria-selected={r.key === activeKey}
                            className={`tab ${r.key === activeKey ? 'is-active' : ''}`}
                            onClick={() => { setActiveKey(r.key); setResult(null); setError(null); }}
                        >
                            {r.name}
                        </button>
                    ))}
                </nav>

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
                                        <AppDatePicker label="From" value={from} onChange={setFrom} disabled={busy} />
                                        <AppDatePicker label="To" value={to} onChange={setTo} disabled={busy} />
                                    </>
                                )}
                                {active.needsPrematuredInstNo && (
                                    <label className="date-field num-field">
                                        <span>Pre-matured inst. no.</span>
                                        <input
                                            type="number"
                                            min={1}
                                            step={1}
                                            value={instNo}
                                            disabled={busy}
                                            onChange={(e) => {
                                                const v = e.target.value;
                                                setInstNo(v === '' ? '' : Math.max(1, parseInt(v, 10) || 1));
                                            }}
                                            aria-label="Pre-matured instalment number"
                                        />
                                    </label>
                                )}
                                {active.cached && !busy && (
                                    <AppButton
                                        variant="ghost"
                                        size="sm"
                                        icon={<IconRefresh size={13} />}
                                        onClick={() => onRun({ fresh: true })}
                                    >
                                        Refresh
                                    </AppButton>
                                )}
                                {!busy ? (
                                    <AppButton
                                        variant="primary"
                                        size="md"
                                        icon={<IconPlay size={13} />}
                                        onClick={() => onRun()}
                                    >
                                        Run report
                                    </AppButton>
                                ) : (
                                    <AppButton
                                        variant="ghost"
                                        size="md"
                                        icon={<IconStop size={13} />}
                                        onClick={onCancel}
                                    >
                                        Cancel
                                    </AppButton>
                                )}
                            </div>
                        </div>

                        {active.datesOptional && !busy && (
                            <div className="fy-hint">
                                <span>
                                    <strong>Tip:</strong> Leave both dates empty to use the <b>current financial year</b>.
                                    To view a specific financial year, enter any date from that year.
                                </span>
                                {(from || to) && (
                                    <button type="button" className="btn-text" onClick={clearDates}>
                                        Clear - use current FY
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Running state with elapsed timer + skeleton */}
                        {busy && (
                            <div className="running-card">
                                <div className="running-head">
                                    <div className="spinner" aria-hidden />
                                    <div>
                                        <div className="running-title">Preparing report...</div>
                                        <div className="running-sub">
                                            Large reports can take a minute or more. Please keep this page open.
                                        </div>
                                    </div>
                                    <div className="elapsed">{fmtElapsed(elapsed)}</div>
                                </div>
                                <Skeleton />
                            </div>
                        )}

                        {/* Error */}
                        {error && !busy && (
                            <div className="error-block">
                                <div className="err-head">
                                    <span className="err-title">{error.message}</span>
                                    {error.status && <span className="err-pill">HTTP {error.status}</span>}
                                    {error.code && <span className="err-pill">{error.code}</span>}
                                </div>
                                {error.detail && <pre className="err-detail">{error.detail}</pre>}
                                <div className="err-foot">
                                    <AppButton
                                        variant="secondary"
                                        size="sm"
                                        icon={<IconRotate size={13} />}
                                        onClick={() => onRun()}
                                    >
                                        Retry
                                    </AppButton>
                                </div>
                            </div>
                        )}

                        {/* Result meta */}
                        {result && !busy && (
                            <div className="result-meta">
                                <span><strong>{result.rowCount}</strong> rows</span>
                                <span>Report&nbsp;{result.executionMs}&nbsp;ms</span>
                                <span>Total&nbsp;{result._totalMs}&nbsp;ms</span>
                                {result.cached && <span className="meta-pill">cached - {Math.round(result.cacheAgeMs/1000)}s old</span>}
                            </div>
                        )}

                        {/* Table */}
                        {result && !busy && result.rowCount > 0 && (
                            <>
                                <div className="table-wrap result-fade">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                {result.columns.map((c) => (
                                                    <th key={c} className={isNumericColumn(result.rows, c) ? 'num' : ''}>{c}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {pagedRows.map((row, i) => (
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
                                <Pagination
                                    page={page}
                                    pages={Math.max(1, Math.ceil(result.rowCount / perPage))}
                                    total={result.rowCount}
                                    perPage={perPage}
                                    onPage={setPage}
                                    onPerPage={(v) => { setPage(1); setPerPage(v); }}
                                />
                            </>
                        )}

                        {result && !busy && result.rowCount === 0 && (
                            <div className="empty">No rows for this selection.</div>
                        )}

                        {!result && !busy && !error && (
                            <div className="empty">Click <b>Run report</b> to load data.</div>
                        )}
                    </section>
                )}
        </div>
    );
};

const Skeleton = () => (
    <div className="skeleton">
        {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="sk-row">
                <div className="sk-cell sk-cell-w1" />
                <div className="sk-cell sk-cell-w2" />
                <div className="sk-cell sk-cell-w3" />
                <div className="sk-cell sk-cell-w2" />
                <div className="sk-cell sk-cell-w1" />
            </div>
        ))}
    </div>
);

export default Reports;
