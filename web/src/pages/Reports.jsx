import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { reportsApi, runReport } from '../api/reports.js';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageHeaderSet } from '../context/PageHeaderContext.jsx';
import { AppButton, AppDataTable, AppDatePicker, AppDropdown, AppFilterBar, AppInput, MobileDataCard, PageContainer, SectionCard } from '../components/shared/index.js';
import { IconDownload, IconPlay, IconRefresh, IconStop } from '../components/ui/Icons.jsx';
import { PhotoLightbox } from '../components/ui/PhotoLightbox.jsx';
import { getApiErrorMessage } from '../utils/errorText.js';
import { toReportCsv, downloadCsv } from '../utils/csv.js';
import { defaultReportParameters, normalizeReportParameters, reportParameterError, validateReportResponse, reportExactValue, reportCellText, reportCsvColumns, reportCsvMeta, reportPeriodLabel, reportSourceLabel } from '../utils/reportConsole.js';
import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';
import './Reports.css';

export const Reports = () => {
    const { user } = useAuth();
    usePageHeaderSet({ label: 'Reports', title: 'Reports Console', tag: 'Choose a source report, review its parameters and inspect the returned records.' });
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
    const active = catalog?.reports.find(report => report.key === activeKey);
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
        setCatalogLoading(true); setCatalogError('');
        reportsApi.catalog(controller.signal).then(data => {
            if (!current) return;
            if (!Array.isArray(data?.reports)) throw new Error('Report catalog is unavailable.');
            setCatalog(data);
            if (!data.reports.some(report => report.key === activeKeyRef.current)) {
                const selected = data.reports.find(report => report.key === initialUrl.current.get('report')) || data.reports[0];
                const defaults = defaultReportParameters(selected);
                for (const key of Object.keys(defaults)) if (initialUrl.current.has(key)) defaults[key] = initialUrl.current.get(key);
                setParameters(normalizeReportParameters(selected, defaults));
                setActiveKey(selected?.key || '');
            }
        }).catch(reason => { if (current && !controller.signal.aborted) setCatalogError(getApiErrorMessage(reason, 'Could not load reports. Try again.')); })
            .finally(() => { if (current) setCatalogLoading(false); });
        return () => { current = false; controller.abort(); };
    }, [catalogRevision]);

    const chooseReport = key => {
        const next = catalog?.reports.find(report => report.key === key);
        if (!next || key === activeKey) return;
        const stopped = stopJob();
        setBusy(false); setActiveKey(key); setParameters(defaultReportParameters(next));
        setResult(null); setError(''); setInvalid(null); setPage(1); setZoomSrc(null);
        setNotice(stopped ? 'Stopped waiting for the previous report. Its source job may still finish.' : '');
        const nextUrl = new URLSearchParams(); nextUrl.set('report', key); setUrl(nextUrl, { replace: true });
    };
    const changeParameter = (key, value) => { setParameters(previous => ({ ...previous, [key]: value })); setInvalid(null); };
    const validate = () => {
        const issue = reportParameterError(active, parameters, catalog?.branchOptions || []);
        setInvalid(issue);
        if (issue) {
            requestAnimationFrame(() => {
                const controls = [...(workspaceRef.current?.querySelectorAll('[aria-invalid="true"]') || [])];
                const target = controls.find(control => control.getClientRects().length && !control.closest('[inert]'));
                if (target) target.focus();
                else {
                    workspaceRef.current?.querySelector('.app-filter-bar__mobile button[aria-haspopup="dialog"]')?.click();
                    requestAnimationFrame(() => requestAnimationFrame(() => workspaceRef.current?.querySelector('.app-filter-drawer__body [aria-invalid="true"]')?.focus()));
                }
            });
            return false;
        }
        return true;
    };
    const onRun = async ({ fresh = false } = {}) => {
        if (!active || !canRun || job.current || !validate()) return;
        const owner = { controller: new AbortController(), timer: null };
        job.current = owner;
        const start = performance.now(), used = normalizeReportParameters(active, parameters), name = active.name;
        setBusy(true); setResult(null); setError(''); setNotice(''); setElapsed(0); setPage(1); setZoomSrc(null);
        owner.timer = setInterval(() => { if (job.current === owner) setElapsed(Math.floor((performance.now() - start) / 1000)); }, 1000);
        const nextUrl = new URLSearchParams({ report: active.key });
        for (const [key, value] of Object.entries(used)) if (value !== '') nextUrl.set(key, value);
        setUrl(nextUrl, { replace: true });
        try {
            const data = validateReportResponse(await runReport(active.key, {
                fromDate: active.needsDates ? used.fromDate || null : undefined,
                toDate: active.needsDates ? used.toDate || null : undefined,
                prematuredInstNo: active.needsPrematuredInstNo ? used.prematuredInstNo : undefined,
                boid: active.needsBoid ? used.boid || null : undefined,
                fresh, signal: owner.controller.signal,
            }));
            if (job.current !== owner || owner.controller.signal.aborted) return;
            setResult({ ...data, reportKey: active.key, name, parameters: used, receivedAt: new Date().toISOString() });
        } catch (reason) {
            if (job.current === owner && !owner.controller.signal.aborted) setError(getApiErrorMessage(reason, 'Could not load the report. Try again.'));
        } finally {
            clearInterval(owner.timer);
            if (job.current === owner) { job.current = null; setBusy(false); }
        }
    };
    const stopWaiting = () => {
        if (stopJob()) { setBusy(false); setNotice('Stopped waiting. The source job may still finish; no result from that request will appear here.'); }
    };
    const exportRows = () => {
        if (!result || busy) return;
        downloadCsv(`${result.reportKey}-${result.parameters.fromDate || 'source-default'}.csv`, toReportCsv(reportCsvMeta(result), result.rows, reportCsvColumns(result.columns)));
    };
    const cell = (value, column, number) => typeof value === 'string' && value.startsWith('data:image/')
        ? <AppButton variant="ghost" className="reports-console__photo" aria-label={`View ${column} for record ${number}`} onClick={() => setZoomSrc(value)}><img src={value} alt="Product preview" loading="lazy" /></AppButton>
        : <span className="reports-console__value" title={reportExactValue(value)}>{reportCellText(value)}</span>;
    const columns = useMemo(() => (result?.columns || ['Report records']).map(key => ({
        key, header: key, render: item => cell(item.row[key], key, item.number),
    })), [result]);
    const rows = (result?.rows || []).slice((page - 1) * PAGINATION_PAGE_SIZE, page * PAGINATION_PAGE_SIZE)
        .map((row, index) => ({ row, number: (page - 1) * PAGINATION_PAGE_SIZE + index + 1 }));
    const optionError = catalog?.branchOptionsError;
    const branchOptions = [{ value: '', label: 'Source default showrooms' }, ...(catalog?.branchOptions || []).map(option => ({
        value: option.status === 'mapped' ? String(option.boid) : `unavailable-${option.id}`,
        label: `${option.code} · ${option.name || option.code}${option.status === 'mapped' ? '' : option.status === 'mapping_ambiguous' ? ' · Ambiguous routing' : ' · No source mapping'}`,
        disabled: option.status !== 'mapped',
    }))];
    const pendingDifferent = result && JSON.stringify(result.parameters) !== JSON.stringify(parameters);
    return <PageContainer as="div" className="reports-console"><div ref={workspaceRef}>
        <div className="reports-console__chooser">
            <AppDropdown label="Report" value={activeKey} onChange={chooseReport} options={(catalog?.reports || []).map(report => ({ value: report.key, label: report.name }))}
                allowClear={false} disabled={catalogLoading} placeholder={catalogLoading ? 'Loading reports…' : 'Choose a report'} />
            {active && <p>{active.desc}</p>}
        </div>
        {catalogError && <p role="alert" className="reports-console__notice">{catalogError} <AppButton variant="secondary" onClick={() => setCatalogRevision(value => value + 1)}>Retry catalog</AppButton></p>}
        {catalog && !canRun && <p className="reports-console__notice">Only a super administrator can run these source reports. You can browse the catalog.</p>}
        {active && <>
            {(active.needsDates || active.needsBoid || active.needsPrematuredInstNo) && <AppFilterBar mobileTitle="Report parameters" applyLabel="Use parameters" onApply={validate} className="reports-console__parameters"
                onReset={() => { if (!busy) { setParameters(defaultReportParameters(active)); setInvalid(null); } }}
                activeCount={Number(Boolean(active.needsDates && (parameters.fromDate || parameters.toDate))) + Number(Boolean(active.needsBoid && parameters.boid)) + Number(Boolean(active.needsPrematuredInstNo && parameters.prematuredInstNo !== String(active.prematuredInstNoDefault ?? 6)))}>
                {active.needsDates && <>
                    <AppDatePicker label="Start date" value={parameters.fromDate} onChange={value => changeParameter('fromDate', value)} disabled={busy} error={invalid?.field === 'fromDate' ? invalid.message : undefined} />
                    <AppDatePicker label="End date" value={parameters.toDate} onChange={value => changeParameter('toDate', value)} disabled={busy} error={invalid?.field === 'toDate' ? invalid.message : undefined} />
                </>}
                {active.needsPrematuredInstNo && <AppInput label="Pre-matured instalment cutoff" inputMode="numeric" value={parameters.prematuredInstNo} onChange={value => changeParameter('prematuredInstNo', value)} disabled={busy} error={invalid?.field === 'prematuredInstNo' ? invalid.message : undefined} />}
                {active.needsBoid && <AppDropdown label="Showroom" value={parameters.boid} onChange={value => changeParameter('boid', value)} options={branchOptions} disabled={busy} error={invalid?.field === 'boid' ? invalid.message : undefined} />}
                {active.datesOptional && <p>Choose both dates or leave both empty for the source default period.</p>}
            </AppFilterBar>}
            {active.needsBoid && optionError && <p role="alert" className="reports-console__notice">{optionError} <AppButton variant="secondary" disabled={catalogLoading} onClick={() => setCatalogRevision(value => value + 1)}>Retry showroom routing</AppButton></p>}
            <div className="reports-console__actions">
                <AppButton variant="primary" icon={<IconPlay size={16} />} disabled={!canRun || busy || catalogLoading} onClick={() => onRun()}>Run report</AppButton>
                {active.cached && <AppButton variant="secondary" icon={<IconRefresh size={16} />} disabled={!canRun || busy || catalogLoading} onClick={() => onRun({ fresh: true })}>Run fresh</AppButton>}
                {busy && <AppButton variant="secondary" icon={<IconStop size={16} />} onClick={stopWaiting}>Stop waiting</AppButton>}
                <span role="status">{busy ? `Waiting for source · ${elapsed}s` : pendingDifferent ? 'Parameters changed. Run to update results.' : ''}</span>
            </div>
        </>}
        {notice && <p className="reports-console__notice" role="status">{notice}</p>}
        <SectionCard id="reports-console-results" title="Report results" sub={result ? `${result.rowCount.toLocaleString('en-IN')} returned records` : 'Source records'}
            right={<AppButton variant="secondary" icon={<IconDownload size={16} />} disabled={!result?.rows.length || busy} onClick={exportRows}>Export CSV</AppButton>}>
            {result && <div className="reports-console__meta">
                <strong>{result.name}</strong><span>Requested: {reportPeriodLabel(result.parameters)}</span>
                {result.parameters.boid && <span>Requested showroom source ID: {result.parameters.boid}</span>}
                <span>{reportSourceLabel(result.source)} · {result.cached ? result.cacheAgeMs == null ? 'Cached · age unavailable' : `Cached · ${Math.round(result.cacheAgeMs / 1000)}s old` : 'Retrieved for this run'}</span>
                <span>Source reporting window and full showroom coverage are not independently confirmed.</span>
                {result.warning && <p role="status" className="reports-console__notice">{result.warning}</p>}
            </div>}
            <AppDataTable columns={columns} rows={rows} caption={result?.name || 'Report records'} getRowId={item => item.number}
                loading={busy || catalogLoading} error={error || (!catalog && catalogError)} onRetry={error ? () => onRun() : catalogError ? () => setCatalogRevision(value => value + 1) : undefined}
                emptyTitle={result ? 'No records returned' : catalog?.reports.length === 0 ? 'No reports available' : 'Ready to run'}
                emptyMessage={result ? 'The source returned no records for these parameters. This does not prove zero business activity.' : 'Choose a report and use Run report to load its source records.'}
                pagination={{ page, pageCount: result?.rowCount ? Math.ceil(result.rowCount / PAGINATION_PAGE_SIZE) : 0, totalRecords: result?.rowCount ?? 0, onChange: setPage, ariaLabel: 'Report result pagination' }}
                mobileCard={item => <MobileDataCard title={`Record ${item.number}`} fields={(result?.columns || []).map(key => ({ key, label: key, value: cell(item.row[key], key, item.number) }))} />} />
        </SectionCard>
        <PhotoLightbox open={Boolean(zoomSrc)} src={zoomSrc} onClose={() => setZoomSrc(null)} alt="Report product photo" caption="Product photo from report source" />
    </div></PageContainer>;
}
export default Reports;
