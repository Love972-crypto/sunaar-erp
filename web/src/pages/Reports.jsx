/* Reports console — Anvatrix layer. Same report APIs; results open in the row. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { reportsApi, runReport } from '../api/reports.js';
import { useAuth } from '../context/AuthContext.jsx';
import { PhotoLightbox } from '../components/ui/PhotoLightbox.jsx';
import { getApiErrorMessage } from '../utils/errorText.js';
import { toReportCsv, downloadCsv } from '../utils/csv.js';
import {
    defaultReportParameters, normalizeReportParameters, reportParameterError, validateReportResponse,
    reportCell, reportCellText, reportCsvColumns, reportCsvMeta, reportPeriodLabel, reportSourceLabel,
} from '../utils/reportConsole.js';
import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';
import { Surface, PageHeader, Tools } from '../anvatrix/Chrome.jsx';
import { Button } from '../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../anvatrix/Data.jsx';
import { MISSING, formatDate } from '../anvatrix/format.js';

export const Reports = () => {
    const { user } = useAuth();
    const actor = `${user?.account_type}:${user?.id}:${user?.role}:${JSON.stringify(user?.branch_ids || [])}`;
    return <ReportWorkspace key={actor} user={user} />;
};

function ReportWorkspace({ user }) {
    const [url, setUrl] = useSearchParams();
    const [catalog, setCatalog] = useState(null);
    const [catalogLoading, setCatalogLoading] = useState(true);
    const [catalogError, setCatalogError] = useState('');
    const [catalogRevision, setCatalogRevision] = useState(0);
    const [activeKey, setActiveKey] = useState('');
    const [parameters, setParameters] = useState(defaultReportParameters(null));
    const [invalid, setInvalid] = useState(null);
    const [busy, setBusy] = useState(false);
    const [elapsed, setElapsed] = useState(0);
    const [result, setResult] = useState(null);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [page, setPage] = useState(1);
    const [zoomSrc, setZoomSrc] = useState(null);
    const job = useRef(null);
    const workspaceRef = useRef(null);
    const initialUrl = useRef(new URLSearchParams(url));
    const activeKeyRef = useRef(activeKey);
    activeKeyRef.current = activeKey;
    const active = catalog?.reports.find((report) => report.key === activeKey);
    const canRun = catalog?.canRun === true && user?.role === 'super_admin';

    const stopJob = () => {
        const old = job.current;
        job.current = null;
        if (old) { clearInterval(old.timer); old.controller.abort(); }
        return Boolean(old);
    };
    useEffect(() => () => { stopJob(); }, []);
    useEffect(() => {
        const controller = new AbortController();
        let current = true;
        setCatalogLoading(true);
        setCatalogError('');
        reportsApi.catalog(controller.signal).then((data) => {
            if (!current) return;
            if (!Array.isArray(data?.reports)) throw new Error('Report catalog is unavailable.');
            setCatalog(data);
            if (!data.reports.some((report) => report.key === activeKeyRef.current)) {
                const selected = data.reports.find((report) => report.key === initialUrl.current.get('report')) || data.reports[0];
                const defaults = defaultReportParameters(selected);
                for (const key of Object.keys(defaults)) {
                    if (initialUrl.current.has(key)) defaults[key] = initialUrl.current.get(key);
                }
                setParameters(normalizeReportParameters(selected, defaults));
                setActiveKey(selected?.key || '');
            }
        }).catch((reason) => {
            if (current && !controller.signal.aborted) {
                setCatalogError(getApiErrorMessage(reason, 'Could not load reports. Try again.'));
            }
        }).finally(() => { if (current) setCatalogLoading(false); });
        return () => { current = false; controller.abort(); };
    }, [catalogRevision]);

    const chooseReport = (key) => {
        const next = catalog?.reports.find((report) => report.key === key);
        if (!next || key === activeKey) return;
        const stopped = stopJob();
        setBusy(false);
        setActiveKey(key);
        setParameters(defaultReportParameters(next));
        setResult(null);
        setError('');
        setInvalid(null);
        setPage(1);
        setZoomSrc(null);
        setNotice(stopped ? 'Stopped waiting for the previous report. Its source job may still finish.' : '');
        const nextUrl = new URLSearchParams();
        nextUrl.set('report', key);
        setUrl(nextUrl, { replace: true });
    };
    const changeParameter = (key, value) => {
        setParameters((previous) => ({ ...previous, [key]: value }));
        setInvalid(null);
    };
    const validate = () => {
        const issue = reportParameterError(active, parameters, catalog?.branchOptions || []);
        setInvalid(issue);
        if (issue) {
            requestAnimationFrame(() => {
                workspaceRef.current?.querySelector('[aria-invalid="true"]')?.focus();
            });
            return false;
        }
        return true;
    };
    const onRun = async ({ fresh = false } = {}) => {
        if (!active || !canRun || job.current || !validate()) return;
        const owner = { controller: new AbortController(), timer: null };
        job.current = owner;
        const start = performance.now();
        const used = normalizeReportParameters(active, parameters);
        const name = active.name;
        setBusy(true);
        setResult(null);
        setError('');
        setNotice('');
        setElapsed(0);
        setPage(1);
        setZoomSrc(null);
        owner.timer = setInterval(() => {
            if (job.current === owner) setElapsed(Math.floor((performance.now() - start) / 1000));
        }, 1000);
        const nextUrl = new URLSearchParams({ report: active.key });
        for (const [key, value] of Object.entries(used)) {
            if (value !== '') nextUrl.set(key, value);
        }
        setUrl(nextUrl, { replace: true });
        try {
            const data = validateReportResponse(await runReport(active.key, {
                fromDate: active.needsDates ? used.fromDate || null : undefined,
                toDate: active.needsDates ? used.toDate || null : undefined,
                prematuredInstNo: active.needsPrematuredInstNo ? used.prematuredInstNo : undefined,
                boid: active.needsBoid ? used.boid || null : undefined,
                fresh,
                signal: owner.controller.signal,
            }));
            if (job.current !== owner || owner.controller.signal.aborted) return;
            setResult({
                ...data,
                reportKey: active.key,
                name,
                parameters: used,
                receivedAt: new Date().toISOString(),
            });
        } catch (reason) {
            if (job.current === owner && !owner.controller.signal.aborted) {
                setError(getApiErrorMessage(reason, 'Could not load the report. Try again.'));
            }
        } finally {
            clearInterval(owner.timer);
            if (job.current === owner) { job.current = null; setBusy(false); }
        }
    };
    const stopWaiting = () => {
        if (stopJob()) {
            setBusy(false);
            setNotice('Stopped waiting. The source job may still finish; no result from that request will appear here.');
        }
    };
    const exportRows = () => {
        if (!result || busy) return;
        downloadCsv(
            `${result.reportKey}-${result.parameters.fromDate || 'source-default'}.csv`,
            toReportCsv(reportCsvMeta(result), result.rows, reportCsvColumns(result.columns)),
        );
    };

    const optionError = catalog?.branchOptionsError;
    const branchOptions = [
        { value: '', label: 'Source default showrooms' },
        ...(catalog?.branchOptions || []).map((option) => ({
            value: option.status === 'mapped' ? String(option.boid) : `unavailable-${option.id}`,
            label: `${option.code} · ${option.name || option.code}${option.status === 'mapped' ? '' : option.status === 'mapping_ambiguous' ? ' · Ambiguous routing' : ' · No source mapping'}`,
            disabled: option.status !== 'mapped',
        })),
    ];
    const pendingDifferent = result && JSON.stringify(result.parameters) !== JSON.stringify(parameters);
    const pages = result?.rowCount ? Math.ceil(result.rowCount / PAGINATION_PAGE_SIZE) : 0;
    const pageRows = (result?.rows || []).slice(
        (page - 1) * PAGINATION_PAGE_SIZE,
        page * PAGINATION_PAGE_SIZE,
    );
    const listItems = useMemo(() => pageRows.map((row, index) => {
        const number = (page - 1) * PAGINATION_PAGE_SIZE + index + 1;
        const columns = result?.columns || Object.keys(row);
        const titleKey = columns[0];
        const title = reportCellText(row[titleKey]);
        /* Every column the source returned (RPT-01): a wide report (tag-level
           sales, stock snapshot, product orders) used to lose column 13 on. */
        const facts = columns.map((key) => {
            const value = row[key];
            if (typeof value === 'string' && value.startsWith('data:image/')) {
                return {
                    k: key,
                    v: (
                        <Button
                            label={`View ${key} for record ${number}`}
                            variant="ghost"
                            size="sm"
                            onClick={() => setZoomSrc(value)}
                        />
                    ),
                };
            }
            /* RPT-02: a rounded or compact number carries its exact source
               value - on hover, and (a phone has no hover) on its own line
               under it in the opened record. */
            const { text, exact } = reportCell(value);
            if (exact) {
                return {
                    k: key,
                    v: (
                        <span title={exact}>
                            {text}
                            <span className="ax-muted" data-exact="" style={{ display: 'block' }}>{exact}</span>
                        </span>
                    ),
                };
            }
            return { k: key, v: text === '' || text == null ? MISSING.noData : text };
        });
        return {
            id: String(number),
            title: title || `Record ${number}`,
            meta: `Record ${number}`,
            facts,
        };
    }), [pageRows, page, result]);

    const reportOptions = (catalog?.reports || []).map((report) => ({
        value: report.key,
        label: report.name,
    }));

    return (
        <Surface>
            <div ref={workspaceRef} className="reports-console">
                <PageHeader
                    title="Reports"
                    subtitle={active ? active.desc : 'Choose a source report, set parameters, and inspect returned records.'}
                    primary={(
                        <Button label="Run report" disabled={!canRun || busy || catalogLoading || !active} onClick={() => onRun()} />
                    )}
                    secondary={result ? (
                        <Button label="Export CSV" variant="outline" disabled={!result?.rows?.length || busy} onClick={exportRows} />
                    ) : null}
                />

                {catalogLoading ? <SkeletonRows count={3} /> : null}
                {catalogError ? (
                    <Banner
                        tone="danger"
                        title="Catalog unavailable"
                        body={catalogError}
                        onDismiss={undefined}
                    />
                ) : null}
                {catalogError ? (
                    <div className="ax-inline-actions">
                        <Button label="Retry catalog" variant="outline" onClick={() => setCatalogRevision((value) => value + 1)} />
                    </div>
                ) : null}
                {catalog && !canRun ? (
                    <Banner title="View only" body="Only a super administrator can run these source reports. You can browse the catalog." />
                ) : null}

                <Tools
                    ariaLabel="Report parameters"
                    filters={[
                        {
                            type: 'select',
                            key: 'report',
                            label: 'Report',
                            value: activeKey,
                            options: reportOptions,
                            onChange: chooseReport,
                            placeholder: catalogLoading ? 'Loading reports…' : 'Choose a report',
                        },
                        ...(active?.needsDates ? [
                            {
                                type: 'date',
                                key: 'fromDate',
                                label: 'Start date',
                                value: parameters.fromDate,
                                onChange: (value) => changeParameter('fromDate', value),
                            },
                            {
                                type: 'date',
                                key: 'toDate',
                                label: 'End date',
                                value: parameters.toDate,
                                onChange: (value) => changeParameter('toDate', value),
                            },
                        ] : []),
                        ...(active?.needsBoid ? [
                            {
                                type: 'select',
                                key: 'boid',
                                label: 'Showroom',
                                value: parameters.boid,
                                options: branchOptions,
                                onChange: (value) => changeParameter('boid', value),
                                placeholder: 'Source default showrooms',
                            },
                        ] : []),
                        ...(active?.needsPrematuredInstNo ? [
                            {
                                type: 'text',
                                key: 'prematuredInstNo',
                                label: 'Pre-matured instalment cutoff',
                                value: parameters.prematuredInstNo,
                                onChange: (value) => changeParameter('prematuredInstNo', value),
                                error: invalid?.field === 'prematuredInstNo' ? invalid.message : undefined,
                            },
                        ] : []),
                    ]}
                    actions={(
                        <>
                            <Button label="Run report" disabled={!canRun || busy || catalogLoading || !active} onClick={() => onRun()} />
                            {active?.cached && canRun ? (
                                <Button label="Run fresh" variant="outline" disabled={busy || catalogLoading} onClick={() => onRun({ fresh: true })} />
                            ) : null}
                            {busy ? <Button label="Stop waiting" variant="ghost" onClick={stopWaiting} /> : null}
                        </>
                    )}
                />

                {active?.datesOptional ? (
                    <p className="ax-section-sub">Choose both dates or leave both empty for the source default period.</p>
                ) : null}
                {invalid ? <Banner tone="danger" title="Check parameters" body={invalid.message} /> : null}
                {active?.needsBoid && optionError ? (
                    <Banner tone="danger" title="Showroom routing" body={optionError} />
                ) : null}



                {notice ? <Banner title="Notice" body={notice} /> : null}
                {error ? (
                    <Banner tone="danger" title="Report failed" body={error} />
                ) : null}

                <section className="ax-section" id="reports-console-results">
                    <h2 className="ax-section-title">Report results</h2>
                    <p className="ax-section-sub">
                        {result
                            ? `${result.name} · ${result.rowCount.toLocaleString('en-IN')} returned records · ${result.columns.length.toLocaleString('en-IN')} ${result.columns.length === 1 ? 'column' : 'columns'} · Requested ${reportPeriodLabel(result.parameters)}${result.parameters.boid ? ` · showroom source ID ${result.parameters.boid}` : ''}`
                            : 'Source records open in the row. Closed row shows decision fields only.'}
                    </p>
                    {result?.warning ? <Banner title="Source note" body={result.warning} /> : null}
                    {busy ? <SkeletonRows count={5} /> : null}
                    {!busy && result && listItems.length === 0 ? (
                        <EmptyState
                            title="No records returned"
                            body="The source returned no records for these parameters. This does not prove zero business activity."
                        />
                    ) : null}
                    {!busy && !result && !error ? (
                        <EmptyState
                            title={catalog?.reports?.length === 0 ? 'No reports available' : 'Ready to run'}
                            body="Choose a report and use Run report to load its source records."
                        />
                    ) : null}
                    {!busy && listItems.length ? (
                        <>
                            <RecordList items={listItems} />
                            <Pager
                                page={page}
                                pages={Math.max(pages, 1)}
                                records={result?.rowCount ?? 0}
                                onGo={setPage}
                            />
                        </>
                    ) : null}
                    {result ? (
                        <p className="ax-section-sub">
                            {`Received ${formatDate(result.receivedAt)} · Source reporting window and full showroom coverage are not independently confirmed.`}
                        </p>
                    ) : null}
                </section>

                <PhotoLightbox
                    open={Boolean(zoomSrc)}
                    src={zoomSrc}
                    onClose={() => setZoomSrc(null)}
                    alt="Report product photo"
                    caption="Product photo from report source"
                />
            </div>
        </Surface>
    );
}

export default Reports;
