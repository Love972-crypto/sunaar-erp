/* Reports Console — on-demand legacy report runner.
 *
 * Catalog chips (sov-chip row) switch the active report; the active
 * report shows as a dbx-link-style identity tile above the run
 * controls. All run mechanics kept 1:1: AbortController cancel,
 * elapsed timer, cached refresh (`fresh: 1`), FY-optional dates,
 * pre-matured instalment number, client-side result pagination.
 *
 * ONE BrandLoader, gated on catalogReady (the catalog request has
 * settled) — never a blank chip strip while the list loads.
 *
 * Styles: styles/payments-pages.css (.pmx) + global .sov-* primitives.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';

import { reportsApi, runReport } from '../api/reports.js';
import { useApiQuery } from '../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
import { AppInput, AppPagination, BrandLoader, AppButton, EntityEmptyState, SectionCard as Section } from '../components/shared/index.js';
import {
    IconBox, IconCard, IconCart, IconCoins, IconFile, IconPlay, IconRefresh, IconReports,
    IconRotate, IconStop, IconTags, IconUserCheck, IconUsers,
} from '../components/ui/Icons.jsx';
import { PhotoLightbox } from '../components/ui/PhotoLightbox.jsx';
import { cleanUiText, getApiErrorMessage } from '../utils/errorText.js';
import { fullN, prettyDate } from '../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';
import '../styles/payments-pages.css';

const todayYMD = () => new Date().toISOString().slice(0, 10);

/* Existing icons only (reuse mandate) — one identity per report. */
const REPORT_ICONS = {
    'stock-all-branches':           IconBox,
    'product-order-status-ho':      IconCart,
    'payment-wise-collection':      IconCard,
    'rso-daily-performance':        IconUsers,
    'tag-wise-sale-details-ho':     IconTags,
    'sale-summary-prev-fy':         IconReports,
    'new-customer-create-datewise': IconUserCheck,
    'rso-wise-new-prematured':      IconCoins,
};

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

const RunSkeleton = () => (
    <div className="pmx-skel" aria-hidden>
        <span className="sk-cell" /><span className="sk-cell" /><span className="sk-cell" />
        <span className="sk-cell" /><span className="sk-cell" /><span className="sk-cell" />
    </div>
);

export const Reports = () => {
    usePageHeaderSet({
        label: 'Reports',
        title: 'Reports Console',
        tag: 'Choose a report and date range, then run live business results when you need them.',
    });

    const catalogQ = useApiQuery(['reports', 'catalog'], () => reportsApi.catalog());
    const catalog = useMemo(() => catalogQ.data?.reports || [], [catalogQ.data]);
    const catalogReady = !catalogQ.loading;
    const [activeKey, setActiveKey] = useState(null);
    const [from, setFrom]           = useState('');
    const [to,   setTo]             = useState('');
    const [instNo, setInstNo]       = useState(6);
    const [boid, setBoid]           = useState('');     // optional @BOID (branch-office id); '' = SP default
    const [busy, setBusy]           = useState(false);
    const [elapsed, setElapsed]     = useState(0);
    const [result, setResult]       = useState(null);
    const [error, setError]         = useState(null);
    const [page, setPage]           = useState(1);
    const [zoomSrc, setZoomSrc]     = useState(null);   // product photo lightbox src

    const abortRef = useRef(null);
    const timerRef = useRef(null);
    const runSequence = useRef(0);

    useEffect(() => {
        if (catalog.length) setActiveKey(current => catalog.some(report => report.key === current) ? current : catalog[0].key);
    }, [catalog]);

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
        setBoid('');                       // always start on the SP's own default
        setResult(null);
        setError(null);
    }, [activeKey, active?.datesOptional, active?.needsDates, active?.needsPrematuredInstNo]);

    // Cleanup on unmount: abort any in-flight request + clear timer.
    useEffect(() => () => {
        runSequence.current += 1;
        abortRef.current?.abort();
        if (timerRef.current) clearInterval(timerRef.current);
    }, []);

    // Reset pagination when a new report result arrives.
    useEffect(() => { setPage(1); }, [result]);

    const pagedRows = useMemo(() => {
        if (!result?.rows?.length) return [];
        const start = (page - 1) * PAGINATION_PAGE_SIZE;
        return result.rows.slice(start, start + PAGINATION_PAGE_SIZE);
    }, [result, page]);

    const onRun = async (opts = {}) => {
        if (!active || abortRef.current) return;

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
        const sequence = ++runSequence.current;
        abortRef.current = controller;

        const t0 = performance.now();
        setBusy(true);
        setResult(null);
        setError(null);
        setElapsed(0);
        const timer = setInterval(() => {
            setElapsed(Math.round(performance.now() - t0));
        }, 250);
        timerRef.current = timer;

        try {
            const data = await runReport(active.key, {
                fromDate: from || null,
                toDate:   to   || null,
                prematuredInstNo: active.needsPrematuredInstNo ? instNo : undefined,
                boid:     active.needsBoid ? (boid === '' ? null : boid) : undefined,
                signal:   controller.signal,
                ...opts,
            });
            if (sequence !== runSequence.current || controller.signal.aborted) return;
            const totalMs = Math.round(performance.now() - t0);
            setResult({ ...data, _totalMs: totalMs });
        } catch (err) {
            if (sequence !== runSequence.current) return;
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
            clearInterval(timer);
            if (sequence === runSequence.current) {
                timerRef.current = null;
                abortRef.current = null;
                setBusy(false);
            }
        }
    };

    const onCancel = () => abortRef.current?.abort();
    const selectReport = (key) => {
        if (key === activeKey) return;
        runSequence.current += 1;
        abortRef.current?.abort();
        abortRef.current = null;
        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = null;
        setBusy(false); setActiveKey(key); setResult(null); setError(null);
    };
    const clearDates = () => { setFrom(''); setTo(''); };

    const ActiveIcon = (active && REPORT_ICONS[active.key]) || IconFile;
    const pages = result ? Math.max(1, Math.ceil(result.rowCount / PAGINATION_PAGE_SIZE)) : 0;
    const numericCols = useMemo(() => {
        if (!result?.columns) return {};
        const map = {};
        for (const c of result.columns) map[c] = isNumericColumn(result.rows || [], c);
        return map;
    }, [result]);

    return (
        <div className="page pmx pmx--reports">
            {/* ONE Brand loader while the catalog loads — never a blank
               chip strip. */}
            {!catalogReady ? (
                <BrandLoader label="Loading reports…" className="sov-pageloader" />
            ) : (
            <>
            {(catalogQ.error || catalogQ.backgroundError) && <div role="alert">
                <EntityEmptyState title={catalog.length ? 'Report list could not refresh' : 'Could not load reports'}
                    hint={catalog.length ? 'Your previous report list is still available.' : (catalogQ.error || catalogQ.backgroundError)}
                    action={<AppButton variant="secondary" onClick={catalogQ.refetch} loading={catalogQ.isFetching}>Retry reports</AppButton>} />
            </div>}
            {catalog.length === 0 && !catalogQ.error && (
                <EntityEmptyState title="No reports available" hint="No reports are currently assigned to your role."
                    action={<AppButton variant="secondary" onClick={catalogQ.refetch} loading={catalogQ.isFetching}>Refresh reports</AppButton>} />
            )}

            {/* Catalog — sov-chip row (was the old tab strip) */}
            {catalog.length > 0 && (
                <div className="sov-toolbar" role="tablist" aria-label="Report catalog">
                    <div className="sov-toolbar__presets">
                        {catalog.map((r) => (
                            <AppButton variant="ghost" contentLayout="grid"
                                key={r.key}
                                type="button"
                                role="tab"
                                aria-selected={r.key === activeKey}
                                className={`sov-chip ${r.key === activeKey ? 'is-on' : ''}`}
                                onClick={() => selectReport(r.key)}
                            >
                                {r.name}
                            </AppButton>
                        ))}
                    </div>
                </div>
            )}

            {active && (
                <Section
                    id="pmx-report-runner"
                    title="Run Report"
                    sub={`${fullN(catalog.length)} reports in catalog`}
                    right={!busy ? (
                        <AppButton variant="primary" size="sm" onClick={() => onRun()} icon={<IconPlay size={13} />}>
                            Run report
                        </AppButton>
                    ) : (
                        <AppButton variant="secondary" size="sm" onClick={onCancel} icon={<IconStop size={13} />}>
                            Cancel
                        </AppButton>
                    )}
                    footer={(
                        <AppPagination
                            page={result ? page : 1}
                            pageCount={result ? pages : 0}
                            totalRecords={result?.rowCount || 0}
                            onChange={setPage}
                            loading={busy}
                            ariaControls="pmx-report-result"
                            ariaLabel="Report result pagination"
                        />
                    )}
                >
                    {/* Active report identity — dbx-link-style tile */}
                    <div className="pmx-rpt">
                        <span className="pmx-rpt__icon" aria-hidden><ActiveIcon size={17} /></span>
                        <span className="pmx-rpt__body">
                            <span className="pmx-rpt__name">{active.name}</span>
                            <span className="pmx-rpt__desc">{active.desc}</span>
                        </span>
                    </div>

                    {/* Run controls — 36px rhythm */}
                    {(active.needsDates || active.needsPrematuredInstNo || active.needsBoid || active.cached) && (
                        <div className="pmx-runbar">
                            {active.needsDates && (
                                <>
                                    <div className="pmx-field">
                                        <label htmlFor="pmx-rpt-from">From</label>
                                        <AppInput layout="inline"
                                            id="pmx-rpt-from"
                                            type="date" className="sov-date" value={from}
                                            disabled={busy}
                                            onChange={(_value, e) => setFrom(e.target.value)}
                                        />
                                    </div>
                                    <div className="pmx-field">
                                        <label htmlFor="pmx-rpt-to">To</label>
                                        <AppInput layout="inline"
                                            id="pmx-rpt-to"
                                            type="date" className="sov-date" value={to}
                                            disabled={busy}
                                            onChange={(_value, e) => setTo(e.target.value)}
                                        />
                                    </div>
                                </>
                            )}
                            {active.needsPrematuredInstNo && (
                                <div className="pmx-field">
                                    <label htmlFor="pmx-rpt-inst">Pre-matured inst. no.</label>
                                    <AppInput layout="inline"
                                        id="pmx-rpt-inst"
                                        type="number"
                                        className="sov-date pmx-numinput"
                                        min={1}
                                        step={1}
                                        value={instNo}
                                        disabled={busy}
                                        onChange={(_value, e) => {
                                            const v = e.target.value;
                                            setInstNo(v === '' ? '' : Math.max(1, parseInt(v, 10) || 1));
                                        }}
                                        aria-label="Pre-matured instalment number"
                                    />
                                </div>
                            )}
                            {active.needsBoid && (
                                <div className="pmx-field">
                                    <label htmlFor="pmx-rpt-boid">BOID (optional)</label>
                                    <AppInput layout="inline"
                                        id="pmx-rpt-boid"
                                        type="number"
                                        className="sov-date pmx-numinput"
                                        step={1}
                                        placeholder="all"
                                        value={boid}
                                        disabled={busy}
                                        onChange={(_value, e) => setBoid(e.target.value)}
                                        aria-label="Branch office id (BOID)"
                                    />
                                </div>
                            )}
                            {active.cached && !busy && (
                                <div className="pmx-runbar__actions">
                                    <AppButton variant="ghost" size="sm" onClick={() => onRun({ fresh: true })} icon={<IconRefresh size={13} />}>
                                        Refresh
                                    </AppButton>
                                </div>
                            )}
                        </div>
                    )}

                    {active.datesOptional && !busy && (
                        <div className="pmx-hint">
                            <span>
                                <strong>Tip:</strong> Leave both dates empty to use the <b>current financial year</b>.
                                To view a specific financial year, enter any date from that year.
                            </span>
                            {(from || to) && (
                                <AppButton variant="ghost" contentLayout="grid" type="button" onClick={clearDates}>
                                    Clear - use current FY
                                </AppButton>
                            )}
                        </div>
                    )}

                    {active.needsBoid && active.boidHint && !busy && (
                        <div className="pmx-hint">
                            <span><strong>Tip:</strong> {active.boidHint}</span>
                            {boid !== '' && (
                                <AppButton variant="ghost" contentLayout="grid" type="button" onClick={() => setBoid('')}>
                                    Clear - use SP default
                                </AppButton>
                            )}
                        </div>
                    )}

                    {/* Running state with elapsed timer + skeleton */}
                    {busy && (
                        <div className="pmx-running">
                            <div className="pmx-running__head">
                                <span className="pmx-spinner" aria-hidden />
                                <div>
                                    <div className="pmx-running__title">Preparing report...</div>
                                    <div className="pmx-running__sub">
                                        Large reports can take a minute or more. Please keep this page open.
                                    </div>
                                </div>
                                <span className="pmx-elapsed">{fmtElapsed(elapsed)}</span>
                            </div>
                            <RunSkeleton />
                        </div>
                    )}

                    {/* Error */}
                    {error && !busy && (
                        <div className="pmx-errblock" role="alert">
                            <div className="pmx-errblock__head">
                                <span className="pmx-errblock__title">{error.message}</span>
                                {error.status && <span className="pmx-pill pmx-pill--rose">HTTP {error.status}</span>}
                                {error.code && <span className="pmx-pill pmx-pill--muted">{error.code}</span>}
                            </div>
                            {error.detail && <pre>{error.detail}</pre>}
                            <div>
                                <AppButton variant="secondary" size="sm" onClick={() => onRun()} icon={<IconRotate size={13} />}>
                                    Retry
                                </AppButton>
                            </div>
                        </div>
                    )}

                    {/* Source / staleness disclosure. The API returns `warning`
                        and `source` (reports.controller.js), and the service sets
                        `_source: 'postgres-crm-cache'` with a warning when the
                        live source is unreachable. Dropping that presented cached
                        rows as a live report — a decision could be made on stale
                        figures with no way to tell. */}
                    {result && !busy && (result.warning || (result.source && result.source !== 'mssql')) && (
                        <div className="pmx-source-warning" role="status">
                            <strong>
                                {result.source && result.source !== 'mssql'
                                    ? 'This report was not served from the live source.'
                                    : 'Source notice'}
                            </strong>
                            {result.warning && <span>{result.warning}</span>}
                            {result.source && result.source !== 'mssql' && (
                                <span>
                                    Served from <code>{result.source}</code>
                                    {result.cached && Number.isFinite(result.cacheAgeMs)
                                        ? ` · ${Math.round(result.cacheAgeMs / 1000)}s old` : ''}
                                    . Re-run once the live source is reachable before acting on these figures.
                                </span>
                            )}
                        </div>
                    )}

                    {/* Result meta */}
                    {result && !busy && (
                        <div className="pmx-runmeta">
                            <span><strong>{fullN(result.rowCount)}</strong> rows</span>
                            <span>Report <strong>{fullN(result.executionMs)}</strong> ms</span>
                            <span>Total <strong>{fullN(result._totalMs)}</strong> ms</span>
                            {result.cached && (
                                <span className="pmx-pill pmx-pill--indigo">
                                    cached · {Math.round(result.cacheAgeMs / 1000)}s old
                                </span>
                            )}
                        </div>
                    )}

                    {/* Result table — inner scroll, sticky header */}
                    <div id="pmx-report-result" aria-busy={busy || undefined}>
                    {result && !busy && result.rowCount > 0 && (
                        <>
                            <div className="pmx-rawwrap">
                                <table className="pmx-rawtable">
                                    <thead>
                                        <tr>
                                            {result.columns.map((c) => (
                                                <th key={c} className={numericCols[c] ? 'num' : ''}>{c}</th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {pagedRows.map((row, i) => (
                                            <tr key={i}>
                                                {result.columns.map((c) => {
                                                    const val = row[c];
                                                    const isImg = typeof val === 'string' && val.startsWith('data:image');
                                                    return (
                                                        <td key={c} className={isImg ? 'img' : (numericCols[c] ? 'num' : '')}>
                                                            {isImg ? (
                                                                <AppButton variant="ghost" contentLayout="grid"
                                                                    type="button"
                                                                    className="pmx-thumbbtn"
                                                                    onClick={() => setZoomSrc(val)}
                                                                    title="Click to enlarge"
                                                                >
                                                                    <img className="pmx-thumb" src={val} alt="Product" loading="lazy" />
                                                                </AppButton>
                                                            ) : fmtCellValue(val)}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    )}

                    {result && !busy && result.rowCount === 0 && (
                        <div className="sov-empty">No rows for this selection.</div>
                    )}

                    {!result && !busy && !error && (
                        <div className="sov-empty">Click <b>Run report</b> to load data.</div>
                    )}
                    </div>
                </Section>
            )}

            {/* Product photo zoom — reused PhotoLightbox (single-image mode) */}
            <PhotoLightbox
                open={!!zoomSrc}
                src={zoomSrc}
                onClose={() => setZoomSrc(null)}
                alt="Product photo"
                caption="Product photo"
            />
            </>
            )}
        </div>
    );
};

export default Reports;
