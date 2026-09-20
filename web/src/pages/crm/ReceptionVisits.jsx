/* Reception Visits — the reception register (walk-in visit) import. W11-01.
 *
 * Showroom receptions keep a register of every walk-in. A branch manager (or
 * admin) uploads it here: choose the showroom and file, confirm which column
 * holds each field, check the rows (nothing is saved), stage the import, then
 * publish it. Publishing adds each visit once: re-uploading the same file adds
 * 0, and a visit that already exists is never changed.
 *
 * Owner decisions (14-Sep-2026): one visit = showroom + visit date + mobile
 * number, using the register serial when the sheet has one; branch managers
 * and above upload for their own showrooms; same-day and 7-day conversion are
 * reported separately and only to admin and above. No sample register exists
 * yet, so the column list is PROVISIONAL and labelled so on the page.
 *
 * Data: /api/crm/visits (api/receptionVisits.js), scoped server-side.
 * States (AGENTS rules 8, 12, 27, 28):
 *   • KPIs and the showroom table render from the metrics query only:
 *     skeleton while pending, one inline error with retry, "No data" for a
 *     showroom-period without an import — never 0; a period only partly
 *     imported reads "Partial: imported <ranges inside the period>" and the
 *     totals say they are partial. A showroom that never sold (the KHO
 *     warehouse) is "no register expected", never missing.
 *   • Import history renders inside AppDataTable (skeleton / error / empty in
 *     the same container, cards on phones), fixed 15 per page.
 *   • The import and review drawers are FormDrawers: an unsaved file choice
 *     is guarded by isDirty, and publish / discard confirm through
 *     ConfirmDialog (never window.confirm).
 * Walk-ins here are register visits. They are never mixed with "Customer IDs
 * registered" (customer-ID creation), which the CRM dashboards report.
 * Styles: styles/crm-pages.css (.crx) and shared components only.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { receptionVisitsApi } from '../../api/receptionVisits.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    SectionCard, AppSearchBar, AppButton, AppDropdown, AppDataTable, AppFilterBar,
    MobileDataCard, PageContainer, ResponsiveGrid,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import {
    IconUpload, IconUsers, IconUserCheck, IconCalendar, IconCoins, IconBag, IconCheck, IconX, IconFile,
} from '../../components/ui/Icons.jsx';
import {
    CrmToolbar, CrmKpiCard, CrmErrorBanner, CrmMetrics,
    todayYMD, firstOfMonthYMD, fmtN, formatDate, isKnownNumber,
} from './components/CrmShared.jsx';
import '../../styles/crm-pages.css';

const QUERY_ROOT = ['crm', 'reception-visits'];
const refreshAll = () => queryClient.invalidateQueries({ queryKey: QUERY_ROOT });

/* ─── Formatting: missing is never zero ─────────────────────────────── */

const kpiCount = (value) => (isKnownNumber(value) ? fmtN(value) : null);           // null → KpiCard "No data"
const cellCount = (value) => (isKnownNumber(value) ? fmtN(value) : 'No data');
const rateText = (figure) => (figure && isKnownNumber(figure.rate) ? `${Number(figure.rate).toFixed(1)}%` : null);
const rateBasis = (figure) => {
    if (!figure) return undefined;
    const open = figure.open ? ` · ${fmtN(figure.open)} still inside the window` : '';
    return `${fmtN(figure.converted)} of ${fmtN(figure.eligible)} linked visits${open}`;
};
const dateText = (ymd) => (ymd ? formatDate(ymd) : '—');
const rangeText = (from, to) => (from && to ? (from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`) : '—');
const istStamp = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const stampText = (iso) => {
    if (!iso) return '—';
    const date = new Date(iso);
    return Number.isFinite(date.getTime()) ? `${istStamp.format(date)} IST` : '—';
};
const sizeText = (bytes) => (bytes < 1024 ? `${fmtN(bytes)} bytes` : `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(bytes / 1024)} KB`);

const STATUS = {
    staged: { label: 'Staged', tone: 'crx-pill--partial' },
    published: { label: 'Published', tone: 'crx-pill--closed' },
    failed: { label: 'Publish failed', tone: 'crx-pill--full' },
    discarded: { label: 'Discarded', tone: '' },
};
const StatusPill = ({ status }) => (
    <span className={['crx-pill', STATUS[status]?.tone].filter(Boolean).join(' ')}>{STATUS[status]?.label || status}</span>
);
const STATUS_OPTIONS = [
    { value: '', label: 'All statuses' },
    ...Object.entries(STATUS).map(([value, meta]) => ({ value, label: meta.label })),
];
const resultText = (batch) => {
    const counts = batch.counts || {};
    if (batch.status === 'published') return `${fmtN(counts.inserted_rows)} new · ${fmtN(counts.skipped_existing_rows)} already imported`;
    if (batch.status === 'staged') return `${fmtN(counts.valid_rows)} ready · ${fmtN(counts.already_imported_at_stage)} already imported`;
    if (batch.status === 'failed') return 'Nothing saved';
    return 'Withdrawn before publishing';
};

const SEVERITY = {
    error: 'Not imported',
    warning: 'Imported with a note',
    duplicate: 'Duplicate in this file',
};
/* Coverage is the imported days INSIDE the period (server-computed islands),
   never an all-time range: a gap between imports is "not imported", not 0. */
const rangesText = (ranges) => (ranges?.length ? ranges.map((range) => rangeText(range.from, range.through)).join(', ') : '—');
const COVERAGE = {
    covered: (row) => `Imported ${rangesText(row.coverage?.ranges)}`,
    partial: (row) => {
        const days = row.coverage ? ` (${fmtN(row.coverage.covered_days)} of ${fmtN(row.coverage.expected_days)} days)` : '';
        return `Partial: imported ${rangesText(row.coverage?.ranges)}${days}`;
    },
    no_import: () => 'No import for this period',
    not_open: () => 'Not open in this period',
    not_expected: () => 'No sales recorded: no register expected',
};
const coverageText = (row) => (COVERAGE[row.state] || (() => row.state))(row);
const SAMPLE_STATUS = {
    new: 'New',
    already_imported: 'Already imported',
    already_imported_other_rule: 'Already imported (other identity rule)',
    not_checked: 'Not checked',
};

/* crypto.randomUUID needs a secure context; the showroom LAN may be plain
   HTTP, where only getRandomValues exists. Both match the server pattern. */
const newRequestKey = () => {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

const ALLOWED_FILE_RE = /\.(xlsx|xls|csv)$/i;

const issueColumns = (fieldLabel) => [
    { key: 'row', label: 'File row', align: 'right', render: (issue) => <span className="crx-count">{issue.row}</span> },
    { key: 'field', label: 'Column', render: (issue) => fieldLabel(issue.field) },
    { key: 'message', label: 'What to check', render: (issue) => issue.message },
    { key: 'severity', label: 'Result', render: (issue) => SEVERITY[issue.severity] || issue.severity },
];
const issueCard = (fieldLabel) => (issue) => (
    <MobileDataCard
        title={`File row ${issue.row}`}
        meta={SEVERITY[issue.severity] || issue.severity}
        fields={[
            { key: 'column', label: 'Column', value: fieldLabel(issue.field) },
            { key: 'issue', label: 'What to check', value: issue.message },
        ]}
    />
);

/* ─── Import drawer: showroom + file → columns → check → stage ──────── */

function ImportDrawer({ open, onClose, showrooms, contract, storage, maxFileBytes, onStaged }) {
    const [branchId, setBranchId] = useState('');
    const [file, setFile] = useState(null);
    const [fileError, setFileError] = useState('');
    const [mapping, setMapping] = useState(null);
    const [preview, setPreview] = useState(null);
    const [checking, setChecking] = useState(false);
    const [checkError, setCheckError] = useState('');
    const [staging, setStaging] = useState(false);
    const [stageError, setStageError] = useState('');
    const [issuePage, setIssuePage] = useState(1);
    const fileRef = useRef(null);
    const chooseRef = useRef(null);
    const sequence = useRef(0);
    const stageKey = useRef(null);
    const fields = contract?.fields || [];

    useEffect(() => {
        if (!open) return;
        sequence.current += 1;
        setBranchId(showrooms.length === 1 ? String(showrooms[0].id) : '');
        setFile(null); setFileError(''); setMapping(null); setPreview(null);
        setChecking(false); setCheckError(''); setStaging(false); setStageError(''); setIssuePage(1);
        stageKey.current = null;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    /* Each check re-sends the file; only the newest answer is shown. */
    const runCheck = useCallback(async (nextFile, nextBranch, nextMapping) => {
        if (!nextFile || !nextBranch) return;
        const ticket = ++sequence.current;
        setChecking(true); setCheckError(''); setStageError('');
        try {
            const result = await receptionVisitsApi.preview({ file: nextFile, branchId: nextBranch, mapping: nextMapping });
            if (ticket !== sequence.current) return;
            setPreview(result);
            setMapping(result.mapping);
            setIssuePage(1);
        } catch (error) {
            if (ticket !== sequence.current) return;
            setPreview(null);
            setCheckError(getApiErrorMessage(error, 'The register could not be checked. Try again.'));
        } finally {
            if (ticket === sequence.current) setChecking(false);
        }
    }, []);

    const chooseFile = (selected) => {
        if (!selected || staging) return;
        if (!ALLOWED_FILE_RE.test(selected.name)) { setFileError('Choose an .xlsx, .xls or .csv file.'); return; }
        if (!selected.size) { setFileError('This file is empty. Choose the completed register.'); return; }
        if (maxFileBytes && selected.size > maxFileBytes) { setFileError('This file is larger than 5 MB. Split the register by month.'); return; }
        setFileError(''); setFile(selected); setMapping(null); setPreview(null);
        runCheck(selected, branchId, null);
    };
    const changeBranch = (value) => {
        setBranchId(value);
        if (file) runCheck(file, value, mapping);
    };
    const changeField = (key, value) => {
        const next = { ...(mapping || {}), [key]: value || null };
        setMapping(next);
        runCheck(file, branchId, next);
    };

    const headers = preview?.file?.headers || [];
    const headerOptions = useMemo(() => [
        { value: '', label: 'Not in this sheet' },
        ...headers.map((header) => ({ value: header.name, label: `${header.name} · column ${header.column}` })),
    ], [headers]);
    const samplesFor = (headerName) => headers.find((header) => header.name === headerName)?.samples || [];
    const fieldLabel = useCallback((key) => fields.find((field) => field.key === key)?.label || 'Whole row', [fields]);
    const counts = preview?.counts || null;
    const storageReady = storage === 'ok' && preview?.storage === 'ok';
    const issues = preview?.issues || [];
    const issueRows = issues.slice((issuePage - 1) * PAGINATION_PAGE_SIZE, issuePage * PAGINATION_PAGE_SIZE);
    const canStage = Boolean(preview?.ready && counts?.valid_rows > 0 && storageReady && !checking && !staging);
    const footHint = !file ? 'Choose the showroom and the register file.'
        : checking ? 'Checking the register…'
            : preview && !preview.ready ? preview.mapping_message
                : preview && !storageReady ? 'Visit storage is not set up yet, so this file can be checked but not staged.'
                    : preview && counts?.valid_rows === 0 ? 'No row can be imported. Fix the file and choose it again.'
                        : '';

    const stage = async () => {
        if (!canStage) return;
        const signature = JSON.stringify({ branchId, mapping, name: file.name, size: file.size, modified: file.lastModified });
        if (stageKey.current?.signature !== signature) stageKey.current = { signature, key: newRequestKey() };
        setStaging(true); setStageError('');
        try {
            const result = await receptionVisitsApi.stage({ file, branchId, mapping, requestKey: stageKey.current.key });
            toast.success(result.reused
                ? 'This file with these columns is already staged. Opening it.'
                : 'Staged. Check the counts, then publish.');
            onStaged(result.batch);
        } catch (error) {
            setStageError(getApiErrorMessage(error, 'The register could not be staged. Try again.'));
        } finally {
            setStaging(false);
        }
    };

    const showroomOptions = showrooms.map((row) => ({ value: String(row.id), label: `${row.code} · ${row.name}` }));

    return (
        <FormDrawer
            open={open}
            className="crx"
            title="Import Reception Register"
            sub="Nothing is saved until you stage and then publish the import."
            onClose={onClose}
            busy={staging}
            isDirty={Boolean(file) && !staging}
            discardTitle="Discard this register?"
            discardMessage="The file and column choices have not been staged. Close and discard them?"
            discardConfirmLabel="Discard"
            width={760}
            initialFocusRef={chooseRef}
            footer={({ requestClose }) => (
                <div className="entity-form-foot">
                    {footHint && <span className="entity-form-foot__hint" role="status">{footHint}</span>}
                    <div className="entity-form-foot__actions">
                        <AppButton variant="ghost" size="md" onClick={requestClose} disabled={staging} icon={<IconX size={13} />}>
                            Cancel
                        </AppButton>
                        <AppButton variant="primary" size="md" onClick={stage} loading={staging} disabled={!canStage} icon={<IconCheck size={13} />}>
                            {staging ? 'Staging…' : counts?.valid_rows ? `Stage ${fmtN(counts.valid_rows)} rows` : 'Stage import'}
                        </AppButton>
                    </div>
                </div>
            )}
        >
            <div className="drawer-form">
                <p className="crx-register-note" role="note">{contract?.note} {contract?.identity_note}</p>
                {storage !== 'ok' && (
                    <CrmErrorBanner title="Visit storage is not set up yet" message="You can check files now. Staging and publishing need the approved reception visits migration." />
                )}

                <SectionCard id="rv-import-file" title="1. Showroom and File" defaultOpen>
                    <ResponsiveGrid mobile={1} tablet={2} desktop={2}>
                        <AppDropdown
                            label="Showroom" required
                            value={branchId}
                            onChange={changeBranch}
                            options={showroomOptions}
                            allowClear={false}
                            disabled={staging || !showroomOptions.length}
                            placeholder={showroomOptions.length ? 'Choose the showroom…' : 'No showroom to import for'}
                            hint="Import each showroom's register separately."
                        />
                        <div className="app-field">
                            <span className="app-field__label">Register file *</span>
                            <AppButton ref={chooseRef} variant="secondary" onClick={() => { fileRef.current.value = ''; fileRef.current.click(); }}
                                disabled={staging || !branchId} icon={<IconFile size={14} />}>
                                {file ? 'Choose another file' : 'Choose file'}
                            </AppButton>
                            <input ref={fileRef} type="file" hidden accept=".xlsx,.xls,.csv" aria-label="Register file"
                                onChange={(event) => chooseFile(event.target.files?.[0])} />
                            <p className="app-field__hint" aria-live="polite">
                                {file ? `${file.name} · ${sizeText(file.size)}` : branchId ? '.xlsx, .xls or .csv, up to 5 MB.' : 'Choose the showroom first.'}
                            </p>
                            {fileError && <p className="app-field__error" role="alert">{fileError}</p>}
                        </div>
                    </ResponsiveGrid>
                </SectionCard>

                {file && (
                    <SectionCard
                        id="rv-import-columns"
                        title="2. Columns"
                        sub={preview ? `${fmtN(headers.length)} columns · header on row ${preview.file.header_row}` : undefined}
                        loading={checking && !preview}
                        skeletonRows={4}
                        error={!preview && checkError ? checkError : null}
                        errorTitle="The register could not be read"
                        onRetry={() => runCheck(file, branchId, mapping)}
                        retrying={checking}
                        defaultOpen
                    >
                        {preview && (
                            <>
                                <p className="crx-register-note">
                                    {preview.mapping_source === 'suggested'
                                        ? 'Columns were pre-selected from the header names. Confirm each one.'
                                        : 'Your column choices. Changing one checks the rows again.'}
                                    {' '}Visit identity: {preview.identity}.
                                </p>
                                <ResponsiveGrid mobile={1} tablet={2} desktop={2}>
                                    {fields.map((field) => {
                                        const chosen = mapping?.[field.key] || '';
                                        const samples = chosen ? samplesFor(chosen) : [];
                                        const missing = preview.missing_fields?.includes(field.key);
                                        return (
                                            <AppDropdown
                                                key={field.key}
                                                label={field.label}
                                                required={field.required}
                                                value={chosen}
                                                onChange={(value) => changeField(field.key, value)}
                                                options={headerOptions}
                                                allowClear={false}
                                                disabled={staging}
                                                error={missing ? preview.mapping_message : undefined}
                                                hint={samples.length ? `Sample: ${samples.join(', ')}` : field.hint}
                                            />
                                        );
                                    })}
                                </ResponsiveGrid>
                            </>
                        )}
                    </SectionCard>
                )}

                {preview?.ready && (
                    <SectionCard
                        id="rv-import-check"
                        title="3. Check"
                        sub={checking ? 'Checking again…' : `${fmtN(counts.total_rows)} rows · nothing saved yet`}
                        defaultOpen
                    >
                        {checkError && <CrmErrorBanner title="The last check failed" message={checkError} onRetry={() => runCheck(file, branchId, mapping)} retrying={checking} />}
                        <CrmMetrics items={[
                            { label: 'Rows in file', value: fmtN(counts.total_rows) },
                            { label: 'New visits', value: isKnownNumber(counts.new_visits) ? fmtN(counts.new_visits) : 'Not checked' },
                            {
                                label: 'Already imported',
                                value: !isKnownNumber(counts.already_imported) ? 'Not checked'
                                    : counts.already_imported_other_rule > 0
                                        ? `${fmtN(counts.already_imported)} (${fmtN(counts.already_imported_other_rule)} under the other identity rule)`
                                        : fmtN(counts.already_imported),
                            },
                            { label: 'Duplicates in file', value: fmtN(counts.duplicate_in_file) },
                            { label: 'Rows not imported', value: fmtN(counts.error_rows) },
                            { label: 'Imported with a note', value: fmtN(counts.warning_rows) },
                            { label: 'Linked to a customer', value: fmtN(counts.customer_linked) },
                            { label: 'Visit dates', value: rangeText(preview.first_visit_date, preview.last_visit_date) },
                        ]} />
                        {stageError && <CrmErrorBanner title="Not staged" message={stageError} />}
                        <AppDataTable
                            caption="Rows to check"
                            density="compact"
                            columns={issueColumns(fieldLabel)}
                            rows={issueRows}
                            getRowId={(issue, index) => `${issue.row}-${issue.field}-${index}`}
                            refreshing={checking}
                            emptyTitle="Every row can be imported"
                            emptyMessage="No row has an error, a note or a duplicate."
                            pagination={{
                                page: issuePage,
                                pageCount: Math.ceil(issues.length / PAGINATION_PAGE_SIZE),
                                totalRecords: issues.length,
                                onChange: setIssuePage,
                                ariaLabel: 'Rows to check pagination',
                            }}
                            mobileCard={issueCard(fieldLabel)}
                        />
                        {preview.issues_total > issues.length && (
                            <p className="crx-register-note" role="note">
                                Showing the first {fmtN(issues.length)} of {fmtN(preview.issues_total)} rows to check.
                            </p>
                        )}
                        <AppDataTable
                            caption="First visits in the file"
                            density="compact"
                            columns={[
                                { key: 'row', label: 'Row', align: 'right', render: (row) => <span className="crx-count">{row.row}</span> },
                                { key: 'visit_date', label: 'Date', render: (row) => <span className="crx-date">{dateText(row.visit_date)}</span> },
                                { key: 'visit_time', label: 'Time', render: (row) => (row.visit_time ? row.visit_time.slice(0, 5) : '—') },
                                { key: 'visitor_name', label: 'Visitor', render: (row) => row.visitor_name || '—' },
                                { key: 'visitor_mobile', label: 'Mobile', render: (row) => <span className="crx-mono">{row.visitor_mobile || '—'}</span> },
                                { key: 'customer_code', label: 'Customer code', render: (row) => (row.customer_code ? `${row.customer_code}${row.customer_linked ? '' : ' (not found)'}` : '—') },
                                { key: 'status', label: 'Result', render: (row) => SAMPLE_STATUS[row.status] || row.status },
                            ]}
                            rows={preview.sample_rows || []}
                            getRowId={(row) => row.row}
                            emptyTitle="No visit can be imported"
                            emptyMessage="Fix the rows listed above and choose the file again."
                            mobileCard={(row) => (
                                <MobileDataCard
                                    title={row.visitor_name || `File row ${row.row}`}
                                    meta={`${dateText(row.visit_date)}${row.visit_time ? ` · ${row.visit_time.slice(0, 5)}` : ''}`}
                                    fields={[
                                        { key: 'mobile', label: 'Mobile', value: row.visitor_mobile || '—' },
                                        { key: 'code', label: 'Customer code', value: row.customer_code || '—' },
                                        { key: 'status', label: 'Result', value: SAMPLE_STATUS[row.status] || row.status },
                                    ]}
                                />
                            )}
                        />
                    </SectionCard>
                )}
            </div>
        </FormDrawer>
    );
}

/* ─── Review drawer: one import, publish or discard ─────────────────── */

function BatchDrawer({ batchId, onClose, fields }) {
    const open = Boolean(batchId);
    const [page, setPage] = useState(1);
    const [confirm, setConfirm] = useState(null);
    const [acting, setActing] = useState(false);
    const publishKeys = useRef(new Map());
    useEffect(() => { setPage(1); setConfirm(null); }, [batchId]);

    const batchQ = useApiQuery(
        [...QUERY_ROOT, 'batch', batchId, { page }],
        () => receptionVisitsApi.importBatch(batchId, { page }),
        { enabled: open, placeholderData: (previous, previousQuery) => (previousQuery?.queryKey?.[3] === batchId ? previous : undefined) },
    );
    const batch = batchQ.data?.batch || null;
    const issues = batchQ.data?.issues || null;
    const actionable = batch && ['staged', 'failed'].includes(batch.status);
    const fieldLabel = useCallback((key) => fields.find((field) => field.key === key)?.label || 'Whole row', [fields]);

    const publish = async () => {
        if (!batch || acting) return;
        if (!publishKeys.current.has(batch.id)) publishKeys.current.set(batch.id, newRequestKey());
        setActing(true);
        try {
            const result = await receptionVisitsApi.publish(batch.id, { requestKey: publishKeys.current.get(batch.id) });
            const counts = result.batch.counts;
            toast.success(`Published ${result.batch.showroom_code}: ${fmtN(counts.inserted_rows)} new visits · ${fmtN(counts.skipped_existing_rows)} already imported.`);
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Publishing failed. Nothing from this file was saved.'));
        } finally {
            setActing(false);
            setConfirm(null);
            refreshAll();
        }
    };
    const discard = async () => {
        if (!batch || acting) return;
        setActing(true);
        try {
            await receptionVisitsApi.discard(batch.id);
            toast.success('Import discarded. Nothing from this file was saved.');
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'The import could not be discarded. Try again.'));
        } finally {
            setActing(false);
            setConfirm(null);
            refreshAll();
        }
    };

    const counts = batch?.counts || {};
    const summary = batch ? [
        { label: 'Showroom', value: `${batch.showroom_code}${batch.showroom_closed ? ' (Closed showroom)' : ''}` },
        { label: 'Visit dates', value: rangeText(batch.first_visit_date, batch.last_visit_date) },
        { label: 'Uploaded', value: `${stampText(batch.created_at)}${batch.uploaded_by?.name ? ` · ${batch.uploaded_by.name}` : ''}` },
        { label: 'Rows in file', value: fmtN(counts.total_rows) },
        { label: 'Valid visits', value: fmtN(counts.valid_rows) },
        { label: 'Rows not imported', value: fmtN(counts.error_rows) },
        { label: 'Duplicates in file', value: fmtN(counts.duplicate_in_file) },
        batch.status === 'published'
            ? { label: 'New visits added', value: fmtN(counts.inserted_rows) }
            : { label: 'Already imported when staged', value: fmtN(counts.already_imported_at_stage) },
        ...(batch.status === 'published' ? [
            { label: 'Skipped, already imported', value: fmtN(counts.skipped_existing_rows) },
            { label: 'Published', value: `${stampText(batch.published_at)}${batch.published_by?.name ? ` · ${batch.published_by.name}` : ''}` },
        ] : []),
        { label: 'Linked to a customer', value: fmtN(batch.status === 'published' ? counts.linked_inserted_rows : counts.customer_linked_rows) },
        { label: 'Visit identity', value: batch.identity || '—' },
    ] : [];

    return (
        <>
            <FormDrawer
                open={open}
                className="crx"
                title={batch ? batch.file_name : 'Import'}
                sub={batch ? `${batch.showroom_code} · ${STATUS[batch.status]?.label || batch.status}` : 'Loading the import…'}
                onClose={onClose}
                busy={acting}
                width={720}
                footer={({ requestClose }) => (
                    <div className="entity-form-foot">
                        <div className="entity-form-foot__actions">
                            {actionable ? (
                                <>
                                    <AppButton variant="ghost" size="md" onClick={() => setConfirm('discard')} disabled={acting} icon={<IconX size={13} />}>
                                        Discard import
                                    </AppButton>
                                    <AppButton variant="primary" size="md" onClick={() => setConfirm('publish')} loading={acting && confirm === 'publish'}
                                        disabled={acting || batch.showroom_closed} icon={<IconCheck size={13} />}>
                                        Publish visits
                                    </AppButton>
                                </>
                            ) : (
                                <AppButton variant="secondary" size="md" onClick={requestClose} disabled={acting}>Close</AppButton>
                            )}
                        </div>
                    </div>
                )}
            >
                <div className="drawer-form">
                    {batchQ.error && !batch ? (
                        <CrmErrorBanner title="This import could not load" message={batchQ.error} onRetry={batchQ.refetch} retrying={batchQ.isFetching} />
                    ) : !batch ? (
                        <SectionCard id="rv-batch-loading" title="Import" loading skeletonRows={6} />
                    ) : (
                        <>
                            <div className="crx-tools">
                                <StatusPill status={batch.status} />
                                <span className="crx-register-note">{resultText(batch)}</span>
                            </div>
                            {batch.status === 'failed' && (
                                <CrmErrorBanner title="The last publish failed" message={batch.failure} />
                            )}
                            {batch.showroom_closed && actionable && (
                                <CrmErrorBanner title="Closed showroom" message="This showroom is closed, so its register can no longer be published. Discard the import." />
                            )}
                            <SectionCard id="rv-batch-summary" title="Summary" defaultOpen>
                                <CrmMetrics items={summary} />
                            </SectionCard>
                            <SectionCard id="rv-batch-mapping" title="Columns Used" sub={batch.contract_version} defaultOpen={false}>
                                <CrmMetrics items={fields.map((field) => ({ label: field.label, value: batch.mapping?.[field.key] || 'Not in this sheet' }))} />
                            </SectionCard>
                            <SectionCard
                                id="rv-batch-issues"
                                title="Rows to Check"
                                sub={issues ? `${fmtN(issues.all_issues)} rows${issues.all_issues > issues.total ? ` · first ${fmtN(issues.total)} kept` : ''}` : undefined}
                                defaultOpen
                            >
                                <AppDataTable
                                    caption="Rows to check"
                                    density="compact"
                                    columns={issueColumns(fieldLabel)}
                                    rows={issues?.rows || []}
                                    getRowId={(issue, index) => `${issue.row}-${issue.field}-${index}`}
                                    loading={batchQ.loading}
                                    refreshing={batchQ.isFetching && Boolean(batchQ.data)}
                                    error={batchQ.error && batch ? 'Rows to check could not load.' : null}
                                    onRetry={batchQ.refetch}
                                    emptyTitle="Every row could be imported"
                                    emptyMessage="This file had no error, note or duplicate."
                                    pagination={{
                                        page: issues?.page || 1,
                                        pageCount: issues?.pages || 0,
                                        totalRecords: issues?.total || 0,
                                        onChange: setPage,
                                        loading: batchQ.isFetching,
                                        ariaLabel: 'Import rows to check pagination',
                                    }}
                                    mobileCard={issueCard(fieldLabel)}
                                />
                            </SectionCard>
                        </>
                    )}
                </div>
            </FormDrawer>
            <ConfirmDialog
                open={confirm === 'publish'}
                tone="primary"
                title={batch ? `Publish visits to ${batch.showroom_code}?` : 'Publish visits?'}
                message={batch
                    ? `Adds up to ${fmtN(counts.valid_rows)} visits. Visits already imported are skipped and never changed. Publishing cannot be undone.`
                    : ''}
                confirmLabel="Publish visits"
                cancelLabel="Not now"
                busy={acting}
                onConfirm={publish}
                onCancel={() => setConfirm(null)}
            />
            <ConfirmDialog
                open={confirm === 'discard'}
                tone="danger"
                title="Discard this import?"
                message="Nothing from this file has been saved. The history keeps it as discarded."
                confirmLabel="Discard import"
                cancelLabel="Keep it"
                busy={acting}
                onConfirm={discard}
                onCancel={() => setConfirm(null)}
            />
        </>
    );
}

/* ─── Page ──────────────────────────────────────────────────────────── */

export default function ReceptionVisits() {
    usePageHeaderSet({
        label: 'Walk-ins',
        title: 'Reception Visits',
        tag: 'Reception register imports — one visit per showroom, date and mobile number.',
    });

    const [searchParams, setSearchParams] = useSearchParams();
    const [from, setFrom] = useState(searchParams.get('from') || firstOfMonthYMD());
    const [to, setTo] = useState(searchParams.get('to') || todayYMD());
    const [historyBranch, setHistoryBranch] = useState(searchParams.get('branchId') || '');
    const [historyStatus, setHistoryStatus] = useState(searchParams.get('status') || '');
    const [historyPage, setHistoryPage] = useState(() => Math.max(1, Math.trunc(Number(searchParams.get('page')) || 1)));
    const [importOpen, setImportOpen] = useState(false);
    const [batchId, setBatchId] = useState(null);

    /* A filter change returns to page 1 here, in its handlers, not in an
       effect: an effect also runs on mount and would reset a ?page=3 link. */
    const changeHistoryBranch = (value) => { setHistoryBranch(value); setHistoryPage(1); };
    const changeHistoryStatus = (value) => { setHistoryStatus(value); setHistoryPage(1); };
    const clearHistoryFilters = () => { setHistoryBranch(''); setHistoryStatus(''); setHistoryPage(1); };
    useEffect(() => {
        const next = new URLSearchParams(searchParams);
        next.set('from', from);
        next.set('to', to);
        if (historyBranch) next.set('branchId', historyBranch); else next.delete('branchId');
        if (historyStatus) next.set('status', historyStatus); else next.delete('status');
        next.set('page', String(historyPage));
        setSearchParams(next, { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [from, to, historyBranch, historyStatus, historyPage]);

    const optionsQ = useApiQuery([...QUERY_ROOT, 'options'], () => receptionVisitsApi.options());
    const metricsQ = useApiQuery([...QUERY_ROOT, 'metrics', { from, to }], () => receptionVisitsApi.metrics({ from, to }));
    const historyQ = useApiQuery(
        [...QUERY_ROOT, 'imports', { branchId: historyBranch, status: historyStatus, page: historyPage }],
        () => receptionVisitsApi.imports({ branchId: historyBranch, status: historyStatus, page: historyPage }),
        { placeholderData: (previous) => previous },
    );

    const options = optionsQ.data;
    const metrics = metricsQ.data;
    const totals = metrics?.totals || null;
    const conversionVisible = Boolean(metrics?.conversion_visible);
    const storage = options?.storage || metrics?.storage || null;
    const fields = options?.contract?.fields || [];
    const showrooms = options?.showrooms || [];

    const history = historyQ.data;
    const historyRows = history?.rows || [];
    const historyTotal = isKnownNumber(history?.total) ? Number(history.total) : 0;
    useEffect(() => {
        if (!history || historyQ.isFetching) return;
        const served = Math.max(1, Number(history.page) || 1);
        if (historyTotal && served !== historyPage) setHistoryPage(served);
    }, [history, historyQ.isFetching, historyPage, historyTotal]);

    const showroomRows = useClientPager(metrics?.showrooms || [], { searchKeys: ['code', 'name'] });

    const kpiSub = (() => {
        if (!totals) return undefined;
        if (totals.coverage === 'none') return totals.expected_showrooms ? 'No import for this period' : 'No showroom trading in this period';
        const full = `${fmtN(totals.covered_showrooms)} of ${fmtN(totals.expected_showrooms)} showrooms fully imported`;
        return totals.coverage === 'partial' ? `Partial figure · ${full}` : full;
    })();
    const partialNote = totals?.partial_showrooms?.length
        ? `${totals.partial_showrooms.join(', ')} ${totals.partial_showrooms.length === 1 ? 'is' : 'are'} only partly imported for this period: figures count the imported days only.`
        : '';
    const missingNote = totals?.missing_showrooms?.length
        ? `No reception register imported for ${totals.missing_showrooms.join(', ')} in this period: their walk-ins show No data, not 0.`
        : '';
    const coverageNote = [partialNote, missingNote].filter(Boolean).join(' ');
    const conversion = totals?.conversion || null;

    const historyShowroomOptions = [{ value: '', label: 'All showrooms' }, ...showrooms.map((row) => ({ value: String(row.id), label: row.code }))];
    const activeFilters = [
        historyBranch ? { key: 'branch', label: `Showroom: ${showrooms.find((row) => String(row.id) === historyBranch)?.code || historyBranch}`, onRemove: () => changeHistoryBranch('') } : null,
        historyStatus ? { key: 'status', label: `Status: ${STATUS[historyStatus]?.label || historyStatus}`, onRemove: () => changeHistoryStatus('') } : null,
    ].filter(Boolean);

    const showroomColumns = [
        {
            key: 'code', label: 'Showroom',
            render: (row) => (
                <span className="sov-entity">
                    <span className="sov-code">{row.code}</span>
                    <span className="sov-entity__name" title={row.name}>{row.closed ? `${row.name} · Closed showroom` : row.name}</span>
                </span>
            ),
        },
        { key: 'state', label: 'Import coverage', render: coverageText },
        { key: 'visits', label: 'Visits', align: 'right', render: (row) => <span className="crx-count">{cellCount(row.visits)}</span> },
        { key: 'distinct_visitors', label: 'Distinct visitors', align: 'right', render: (row) => cellCount(row.distinct_visitors) },
        { key: 'linked_visits', label: 'Linked to a customer', align: 'right', render: (row) => cellCount(row.linked_visits) },
        ...(conversionVisible ? [
            { key: 'same_day', label: 'Same-day purchase', align: 'right', render: (row) => <span title={rateBasis(row.conversion?.same_day)}>{rateText(row.conversion?.same_day) || '—'}</span> },
            { key: 'seven_day', label: '7-day purchase', align: 'right', render: (row) => <span title={rateBasis(row.conversion?.seven_day)}>{rateText(row.conversion?.seven_day) || '—'}</span> },
            { key: 'kitty', label: 'Kitty enrolment (7-day)', align: 'right', render: (row) => <span title={rateBasis(row.conversion?.kitty_seven_day)}>{rateText(row.conversion?.kitty_seven_day) || '—'}</span> },
        ] : []),
    ];

    const historyColumns = [
        { key: 'created_at', label: 'Uploaded', render: (row) => <span className="crx-date">{stampText(row.created_at)}</span> },
        { key: 'showroom', label: 'Showroom', render: (row) => <span className="sov-code" title={row.showroom_closed ? 'Closed showroom' : row.showroom_name}>{row.showroom_code}</span> },
        { key: 'file', label: 'File', render: (row) => <span className="sov-entity__name" title={row.file_name}>{row.file_name}</span> },
        { key: 'status', label: 'Status', render: (row) => <StatusPill status={row.status} /> },
        { key: 'rows', label: 'Rows', align: 'right', render: (row) => <span title={`${fmtN(row.counts.valid_rows)} valid · ${fmtN(row.counts.error_rows)} not imported · ${fmtN(row.counts.duplicate_in_file)} duplicates`}>{fmtN(row.counts.total_rows)}</span> },
        { key: 'result', label: 'Result', render: (row) => resultText(row) },
        { key: 'dates', label: 'Visit dates', render: (row) => rangeText(row.first_visit_date, row.last_visit_date) },
        { key: 'by', label: 'Uploaded by', render: (row) => row.uploaded_by?.name || '—' },
    ];

    const historyEmpty = historyBranch || historyStatus
        ? { title: 'No import matches these filters', message: 'Clear the filters to see every import.', action: <AppButton variant="secondary" size="sm" onClick={clearHistoryFilters}>Clear filters</AppButton> }
        : history?.storage === 'not_configured'
            ? { title: 'Visit storage is not set up yet', message: 'Imports appear here once the approved reception visits migration is applied.', action: null }
            : { title: 'No import yet', message: 'Import a reception register to start counting walk-in visits.', action: null };

    const onStaged = (batch) => {
        setImportOpen(false);
        refreshAll();
        setBatchId(batch.id);
    };

    return (
        <PageContainer as="div" className="page crx rv-page">
            <CrmToolbar
                from={from} to={to} onFrom={setFrom} onTo={setTo}
                onRefresh={refreshAll}
                busy={metricsQ.isFetching || historyQ.isFetching}
                ariaLabel="Walk-in visit period"
                end={(
                    <AppButton
                        variant="primary" size="sm"
                        onClick={() => setImportOpen(true)}
                        disabled={!options || !showrooms.length}
                        title={options && !showrooms.length ? 'You have no active showroom to import for.' : undefined}
                        icon={<IconUpload size={13} />}
                    >
                        Import register
                    </AppButton>
                )}
            />

            <p className="crx-register-note" role="note">
                {options?.contract?.note || 'Provisional column list: every import confirms which column holds each field.'}
                {' '}{options?.contract?.identity_note || ''}
                {' '}Walk-ins here are reception register visits; they are never mixed with Customer IDs registered.
            </p>
            {optionsQ.error && (
                <CrmErrorBanner title="Import options could not load" message="The showroom list is unavailable, so a register cannot be imported right now. Figures below are unaffected." onRetry={optionsQ.refetch} retrying={optionsQ.isFetching} />
            )}
            {storage === 'not_configured' && (
                <CrmErrorBanner title="Visit storage is not set up yet" message="Files can be checked, but staging, publishing and figures need the approved reception visits migration. Ask an administrator to apply it." />
            )}

            <section className="crx-kpi-slot" aria-label="Walk-in visit totals" aria-busy={metricsQ.loading || undefined}>
                {metricsQ.error ? (
                    <CrmErrorBanner
                        title="Walk-in figures could not load"
                        message="The totals and the showroom table are unavailable. The import history below is unaffected."
                        onRetry={metricsQ.refetch}
                        retrying={metricsQ.isFetching}
                    />
                ) : (
                    <div className="sov-kpis">
                        <CrmKpiCard loading={metricsQ.loading} accent="neutral" icon={<IconUsers size={16} />}
                            label="Walk-in Visits" value={kpiCount(totals?.visits)} sub={kpiSub} />
                        <CrmKpiCard loading={metricsQ.loading} accent="neutral" icon={<IconUserCheck size={16} />}
                            label="Distinct Visitors" value={kpiCount(totals?.distinct_visitors)}
                            sub={isKnownNumber(totals?.unidentified_visits) && totals.unidentified_visits > 0
                                ? `${fmtN(totals.unidentified_visits)} visits had no mobile or customer`
                                : 'By mobile number, else linked customer'} />
                        {conversionVisible && (
                            <>
                                <CrmKpiCard loading={metricsQ.loading} accent="neutral" icon={<IconBag size={16} />}
                                    label="Same-day Purchase" value={rateText(conversion?.same_day)} title={rateBasis(conversion?.same_day)}
                                    sub={conversion ? `${fmtN(conversion.same_day.converted)} of ${fmtN(conversion.same_day.eligible)} linked visits` : undefined} />
                                <CrmKpiCard loading={metricsQ.loading} accent="neutral" icon={<IconCalendar size={16} />}
                                    label="7-day Purchase" value={rateText(conversion?.seven_day)} title={rateBasis(conversion?.seven_day)}
                                    sub={conversion ? `${fmtN(conversion.seven_day.converted)} of ${fmtN(conversion.seven_day.eligible)} linked visits` : undefined} />
                                <CrmKpiCard loading={metricsQ.loading} accent="neutral" icon={<IconCoins size={16} />}
                                    label="Kitty Enrolment (7-day)" value={rateText(conversion?.kitty_seven_day)} title={rateBasis(conversion?.kitty_seven_day)}
                                    sub={conversion ? `Same day ${fmtN(conversion.kitty_same_day.converted)} · instalments not counted` : undefined} />
                            </>
                        )}
                    </div>
                )}
            </section>
            {metrics && (
                <p className="crx-register-note" role="note">
                    {conversionVisible
                        ? `Conversion counts only visits linked to a customer by an exact customer code: a qualifying purchase on the visit day, or from the visit day to ${metrics.basis?.window_days ?? 7} days after it, once that window has ended. Kitty counts new enrolments only.`
                        : metrics.conversion_note}
                    {coverageNote ? ` ${coverageNote}` : ''}
                </p>
            )}

            <SectionCard
                id="rv-showrooms"
                title="Showroom-wise"
                sub={metrics ? `${fmtN(showroomRows.total)} showrooms · ${rangeText(metrics.period?.from, metrics.period?.to)}` : undefined}
                right={showroomRows.total > 0 ? (
                    <div className="crx-tools">
                        <AppSearchBar value={showroomRows.q} onChange={showroomRows.setQ} placeholder="Search showroom…" ariaLabel="Search showrooms" />
                    </div>
                ) : undefined}
                defaultOpen
            >
                <AppDataTable
                    caption="Walk-in visits by showroom"
                    className="rv-showrooms"
                    columns={showroomColumns}
                    rows={showroomRows.pageRows}
                    getRowId={(row) => row.branch_id}
                    loading={metricsQ.loading}
                    refreshing={metricsQ.isFetching && Boolean(metrics)}
                    error={metricsQ.error ? 'Walk-in figures could not load.' : null}
                    onRetry={metricsQ.refetch}
                    emptyTitle={showroomRows.qx ? 'No matching showroom' : 'No showroom to show'}
                    emptyMessage={showroomRows.qx ? `No showroom matches “${showroomRows.q}”.` : 'You have no showroom in scope.'}
                    pagination={{
                        page: showroomRows.page,
                        pageCount: showroomRows.filteredTotal ? showroomRows.pages : 0,
                        totalRecords: showroomRows.filteredTotal,
                        onChange: showroomRows.setPage,
                        ariaLabel: 'Showroom-wise pagination',
                    }}
                    mobileCard={(row) => (
                        <MobileDataCard
                            title={`${row.code} · ${row.name}`}
                            meta={coverageText(row)}
                            fields={[
                                { key: 'visits', label: 'Visits', value: cellCount(row.visits) },
                                { key: 'distinct', label: 'Distinct visitors', value: cellCount(row.distinct_visitors) },
                                { key: 'linked', label: 'Linked to a customer', value: cellCount(row.linked_visits) },
                                ...(conversionVisible ? [
                                    { key: 'same', label: 'Same-day purchase', value: rateText(row.conversion?.same_day) || '—' },
                                    { key: 'seven', label: '7-day purchase', value: rateText(row.conversion?.seven_day) || '—' },
                                    { key: 'kitty', label: 'Kitty enrolment (7-day)', value: rateText(row.conversion?.kitty_seven_day) || '—' },
                                ] : []),
                            ]}
                        />
                    )}
                />
            </SectionCard>

            <SectionCard
                id="rv-history"
                title="Import History"
                sub={history ? (isKnownNumber(history.total) ? `${fmtN(historyTotal)} imports · newest first` : 'Storage not set up') : undefined}
                defaultOpen
            >
                <AppFilterBar
                    className="crx-register-filters"
                    activeFilters={activeFilters}
                    onReset={clearHistoryFilters}
                    onApply={() => setHistoryPage(1)}
                    mobileTitle="Import filters"
                >
                    {showrooms.length > 1 && (
                        <AppDropdown label="Showroom" value={historyBranch} onChange={changeHistoryBranch} options={historyShowroomOptions} allowClear={false} />
                    )}
                    <AppDropdown label="Status" value={historyStatus} onChange={changeHistoryStatus} options={STATUS_OPTIONS} allowClear={false} searchable={false} />
                </AppFilterBar>
                {historyQ.backgroundError && (
                    <p className="crx-register-note" role="status">Refresh failed. The imports shown were loaded earlier.</p>
                )}
                <AppDataTable
                    caption="Reception register imports"
                    className="rv-history"
                    columns={historyColumns}
                    rows={historyRows}
                    getRowId={(row) => row.id}
                    loading={historyQ.loading}
                    refreshing={historyQ.isFetching && Boolean(history)}
                    error={historyQ.error ? 'Import history could not load.' : null}
                    onRetry={historyQ.refetch}
                    emptyTitle={historyEmpty.title}
                    emptyMessage={historyEmpty.message}
                    emptyAction={historyEmpty.action}
                    actions={(row) => (
                        <AppButton variant={['staged', 'failed'].includes(row.status) ? 'primary' : 'secondary'} size="sm"
                            onClick={() => setBatchId(row.id)} aria-label={`Open import ${row.file_name}`}>
                            {['staged', 'failed'].includes(row.status) ? 'Review' : 'Details'}
                        </AppButton>
                    )}
                    pagination={{
                        page: historyPage,
                        pageCount: history?.pages || 0,
                        totalRecords: historyTotal,
                        onChange: setHistoryPage,
                        loading: historyQ.isFetching,
                        ariaLabel: 'Import history pagination',
                    }}
                    mobileCard={(row) => (
                        <MobileDataCard
                            title={row.file_name}
                            meta={`${row.showroom_code} · ${stampText(row.created_at)}`}
                            fields={[
                                { key: 'status', label: 'Status', value: <StatusPill status={row.status} /> },
                                { key: 'result', label: 'Result', value: resultText(row) },
                                { key: 'dates', label: 'Visit dates', value: rangeText(row.first_visit_date, row.last_visit_date) },
                                { key: 'by', label: 'Uploaded by', value: row.uploaded_by?.name || '—' },
                            ]}
                        />
                    )}
                />
            </SectionCard>

            <ImportDrawer
                open={importOpen}
                onClose={() => setImportOpen(false)}
                showrooms={showrooms}
                contract={options?.contract}
                storage={options?.storage}
                maxFileBytes={options?.limits?.max_file_bytes}
                onStaged={onStaged}
            />
            <BatchDrawer batchId={batchId} onClose={() => setBatchId(null)} fields={fields} />
        </PageContainer>
    );
}
