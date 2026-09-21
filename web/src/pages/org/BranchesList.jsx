import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import { AppButton, AppDropdown, AppInput, AppTextarea, AppSearchBar, AppFilterBar, AppDataTable, MobileDataCard, PageContainer, SectionCard } from '../../components/shared/index.js';
import { IconPlus, IconUpload, IconDownload, IconEdit, IconTrash, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount } from './orgReportModel.js';
import { BRANCH_STATUS_OPTIONS, branchStatus, branchTitle, branchForm, branchFingerprint, branchRecordFingerprint, branchPayload, validateBranchForm, branchFilters, branchFilterParams, branchMapUrl, branchLinkingNotice, emptyBranchDraft, sanitizeBranchDraft } from './branchModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';
import '../../styles/org-pages.css';

const positivePage = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
const signature = (value) => JSON.stringify(value);
const EMPTY_FILTERS = { q: '', code: [], location: [], state: [] };
export const BranchesList = () => {
    const { user } = useAuth();
    const actorKey = `${user?.account_type}:${user?.id}:${user?.role}`;
    return <BranchDirectory key={actorKey} actorKey={actorKey} />;
};
function BranchDirectory({ actorKey }) {
    usePageHeaderSet({ label: 'Organisation', title: 'Showrooms', tag: 'Manage registered showrooms, including inactive and unrecorded statuses.' });
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => branchFilters(params), [params]);
    const [filterDraft, setFilterDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const page = positivePage(params.get('page'));
    const pending = useRef(false);
    const [operation, setOperation] = useState('');
    const busy = Boolean(operation);
    const draft = useOrgDirectoryDraft(actorKey, 'branches', emptyBranchDraft, sanitizeBranchDraft);
    const { drawer, form, baseline } = draft.state;
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const [touched, setTouched] = useState({});
    const [attempted, setAttempted] = useState(false);
    const [formFailure, setFormFailure] = useState('');
    const [listFailure, setListFailure] = useState('');
    const [linkingNotice, setLinkingNotice] = useState('');
    const [loadLatestConfirm, setLoadLatestConfirm] = useState(null);
    const [rowAction, setRowAction] = useState(null);
    const [actionFailure, setActionFailure] = useState('');
    const [bulkOpen, setBulkOpen] = useState(false);
    const [expanded, setExpanded] = useState(new Set());
    const codeRef = useRef(null);
    const addRef = useRef(null);
    const failureRef = useRef(null);
    const exportFailureRef = useRef(null);
    const facetsQ = useApiQuery(['org', 'branches', 'facets', actorKey], orgApi.branchesFacets, { refetchOnMount: 'always' });
    const listQ = useApiQuery(['org', 'branches', 'registry', actorKey, { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
        async () => ({ ...(await orgApi.branchesList({ ...filters, page, perPage: PAGINATION_PAGE_SIZE })), applied: filters }), { placeholderData: (previous) => previous, refetchOnMount: 'always' });
    const data = listQ.data;
    const rows = data?.data || [];
    const pagination = data?.pagination;
    const showingPrevious = data?.applied && signature(data.applied) !== signature(filters);
    const dirty = drawer.open && branchFingerprint(form) !== branchFingerprint(baseline);
    const observed = drawer.editing && rows.find((row) => row.id === drawer.editing.id);
    const serverUnavailable = Boolean(drawer.editing && data && !listQ.isFetching && !showingPrevious && !observed);
    const serverChanged = Boolean(observed && branchRecordFingerprint(observed) !== branchRecordFingerprint(drawer.editing));
    const actionObserved = rowAction && rows.find((row) => row.id === rowAction.row.id);
    const actionUnavailable = Boolean(rowAction && data && !listQ.isFetching && !showingPrevious && !actionObserved);
    const actionChanged = Boolean(actionObserved && branchRecordFingerprint(actionObserved) !== branchRecordFingerprint(rowAction.row));
    const errors = validateBranchForm(form);
    const statusOptions = form.is_active === '' ? [{ value: '', label: 'Not recorded · unchanged', disabled: true }, ...BRANCH_STATUS_OPTIONS] : BRANCH_STATUS_OPTIONS;
    const setPage = useCallback((next) => { if (!pending.current) setParams(branchFilterParams(params, filters, positivePage(next)), { replace: true }); }, [params, filters, setParams]);
    useEffect(() => { setFilterDraft(clearDraftRef.current || filters); clearDraftRef.current = null; }, [filters]);
    /* Only unsaved changes are retained; a form left open without edits closes when the page is left. */
    useEffect(() => () => { if (!draftRef.current.read().dirty) draftRef.current.reset(); }, []);
    useEffect(() => { if (formFailure && !busy) failureRef.current?.focus(); }, [formFailure, busy]);
    useEffect(() => { if (listFailure && !busy) exportFailureRef.current?.focus(); }, [listFailure, busy]);
    useEffect(() => { if (data && !listQ.isFetching && !showingPrevious && page > positivePage(pagination?.pages)) setPage(positivePage(pagination?.pages)); }, [data, listQ.isFetching, showingPrevious, page, pagination?.pages, setPage]);
    useEffect(() => {
        const unload = (event) => { if (dirty || pending.current) { event.preventDefault(); event.returnValue = ''; } };
        window.addEventListener('beforeunload', unload); return () => window.removeEventListener('beforeunload', unload);
    }, [dirty]);
    const begin = (name) => { if (pending.current) return false; pending.current = true; setOperation(name); return true; };
    const finish = () => { pending.current = false; setOperation(''); };
    const invalidate = () => { queryClient.invalidateQueries({ queryKey: ['org', 'branches'] }); queryClient.invalidateQueries({ queryKey: ['org', 'dashboard'] }); };
    const applyFilters = (next) => { if (!pending.current) setParams(branchFilterParams(params, next), { replace: true }); };
    const apply = () => { if (pending.current) return false; applyFilters(filterDraft); return true; };
    const discard = () => { draft.reset(); setTouched({}); setAttempted(false); setFormFailure(''); };
    /* The close path (Cancel, Escape, scrim, close button) is FormDrawer's own isDirty guard.
       Only "Load latest" keeps a page-level prompt: it discards and then reopens the form on
       the latest record, a follow-up action FormDrawer's guard cannot express. */
    const requestLoadLatest = (row) => { if (pending.current) return; if (dirty) setLoadLatestConfirm({ action: () => openForm(row) }); else openForm(row); };
    const openForm = (row = null) => { if (pending.current) return; const value = branchForm(row); draft.update({ drawer: { open: true, editing: row }, form: value, baseline: value }); setTouched({}); setAttempted(false); setFormFailure(''); };
    const updateField = (key, value) => { if (!pending.current) draft.update((current) => ({ form: { ...current.form, [key]: key === 'code' ? String(value || '').toUpperCase() : value } })); };
    const fieldError = (key) => attempted || touched[key] ? errors[key] : undefined;
    const touch = (key) => setTouched((current) => ({ ...current, [key]: true }));
    const onSubmit = async (event) => {
        event?.preventDefault();
        if (pending.current || serverChanged || serverUnavailable || (drawer.editing && (listQ.isFetching || listQ.refreshError))) return;
        setAttempted(true);
        const invalid = Object.keys(validateBranchForm(form));
        if (invalid.length) { requestAnimationFrame(() => document.getElementById(`org-branches-${invalid[0]}`)?.focus()); return; }
        if (!begin('save')) return;
        setFormFailure('');
        try {
            const result = drawer.editing ? await orgApi.branchUpdate(drawer.editing.id, branchPayload(form, drawer.editing)) : await orgApi.branchCreate(branchPayload(form));
            toast.success(drawer.editing ? 'Showroom updated.' : 'Showroom added.');
            setLinkingNotice(branchLinkingNotice(result)); discard(); invalidate();
        } catch (error) { setFormFailure(getApiErrorMessage(error, 'Save failed. Your changes are retained.')); }
        finally { finish(); }
    };
    const openAction = (type, row) => { if (!pending.current) { setRowAction({ type, row }); setActionFailure(''); } };
    const onRowAction = async () => {
        if (!rowAction || pending.current) return;
        if (actionUnavailable) { setRowAction(null); return; }
        if (actionChanged) { setRowAction(null); openForm(actionObserved); return; }
        if (listQ.refreshError) { await listQ.refetch(); return; }
        if (listQ.isFetching || showingPrevious || !begin(rowAction.type)) return;
        setActionFailure('');
        try {
            if (rowAction.type === 'delete') { await orgApi.branchDelete(rowAction.row.id); setLinkingNotice(''); }
            else {
                const result = await orgApi.branchUpdate(rowAction.row.id, { ...branchPayload(branchForm(rowAction.row), rowAction.row), is_active: !rowAction.row.is_active });
                setLinkingNotice(branchLinkingNotice(result));
            }
            toast.success(rowAction.type === 'delete' ? 'Showroom deleted.' : rowAction.row.is_active ? 'Showroom marked inactive.' : 'Showroom marked active.');
            setRowAction(null); invalidate();
        } catch (error) { setActionFailure(getApiErrorMessage(error, 'The change could not be saved. Try again.')); }
        finally { finish(); }
    };
    const onBulkUpload = async (file) => {
        if (!begin('upload')) throw new Error('Another action is still running. Try again when it finishes.');
        try { const result = await orgApi.branchesBulk(file); setLinkingNotice(branchLinkingNotice(result)); invalidate(); return result; }
        finally { finish(); }
    };
    const onExport = async () => {
        if (!begin('export')) return;
        setListFailure('');
        try {
            const result = await fetchAllPages(async (args) => { const response = await orgApi.branchesList(args); return { rows: response.data, pagination: response.pagination }; }, filters, { perPage: PAGINATION_PAGE_SIZE });
            /* SEC-19: the file states what it is and which filters made it;
               the showroom code stays text (leading zeros kept). */
            const meta = {
                report: 'Showrooms',
                scope: 'All showroom records, active and inactive',
                filters: [
                    ['Search', filters.q?.trim() || 'None'],
                    ['Showroom code', filters.code.length ? filters.code.join(', ') : 'All showrooms'],
                    ['Location', filters.location.length ? filters.location.join(', ') : 'All locations'],
                    ['State', filters.state.length ? filters.state.join(', ') : 'All states'],
                ],
                dateBasis: 'Not date-filtered; created time as recorded',
                coverage: 'Every record matching the filters, all pages, when the file was made',
            };
            downloadCsv(`branches-${businessToday()}.csv`, toReportCsv(meta, result.rows, [
                { key: 'code', label: 'Showroom Code', text: true }, { key: 'location', label: 'Location' }, { key: 'city', label: 'City' }, { key: 'address', label: 'Address' },
                { key: 'state', label: 'State' }, { key: 'gmap_link', label: 'Google Map Link' },
                { key: 'is_active', label: 'Active', format: (value) => value === true ? true : value === false ? false : '' }, { key: 'created_at', label: 'Created', format: (value) => value || '' },
            ]));
            toast.success(`Exported ${orgFullCount(result.total)} showroom records.`);
        } catch (error) { setListFailure(getApiErrorMessage(error, 'Export failed. No partial file was downloaded.')); }
        finally { finish(); }
    };
    const activeFilters = [
        ...(filters.q ? [{ key: 'q', label: 'Showroom search applied', onRemove: () => applyFilters({ ...filters, q: '' }) }] : []),
        ...['code', 'location', 'state'].flatMap((key) => filters[key].map((value) => ({ key: `${key}:${value}`, label: `${key === 'code' ? 'Code' : key === 'location' ? 'Location' : 'State'}: ${value}`, onRemove: () => applyFilters({ ...filters, [key]: filters[key].filter((item) => item !== value) }) }))),
    ];
    const actions = (row) => {
        const statusKnown = row.is_active === true || row.is_active === false;
        const hasRequiredContext = !Object.keys(validateBranchForm(branchForm(row))).length;
        return <><AppButton variant="secondary" size="sm" icon={<IconEdit size={13} />} disabled={busy || showingPrevious} onClick={() => openForm(row)} aria-label={`Edit ${row.code || 'showroom'}`}>Edit</AppButton>
            <AppButton variant="secondary" size="sm" disabled={busy || showingPrevious || !statusKnown || !hasRequiredContext} onClick={() => openAction('status', row)} aria-label={`${row.is_active ? 'Deactivate' : 'Activate'} ${row.code || 'showroom'}`} title={!statusKnown || !hasRequiredContext ? 'Edit this record to review missing status or required fields first.' : undefined}>{row.is_active ? 'Deactivate' : 'Activate'}</AppButton>
            <AppButton variant="danger" size="sm" icon={<IconTrash size={13} />} disabled={busy || showingPrevious} onClick={() => openAction('delete', row)} aria-label={`Delete ${row.code || 'showroom'}`}>Delete</AppButton></>;
    };
    const mapLink = (value) => branchMapUrl(value) ? <a className="org-report-link" href={branchMapUrl(value)} target="_blank" rel="noopener noreferrer">Open map link <span className="sr-only">(new tab)</span></a> : <span>{value ? 'Map link unavailable · invalid address' : 'Map link not recorded'}</span>;
    return <PageContainer className="org-report-page org-branches-page">
        <AppFilterBar className="org-branches-filters" onApply={apply} onReset={() => applyFilters(EMPTY_FILTERS)} applyLabel="Apply showroom filters" activeFilters={activeFilters}
            actions={<><AppButton className="org-branches-apply" variant="secondary" onClick={apply} disabled={busy}>Apply showroom filters</AppButton>
                <AppButton variant="secondary" icon={<IconRefresh size={13} />} loading={listQ.isFetching || facetsQ.isFetching} disabled={busy} onClick={() => { listQ.refetch(); facetsQ.refetch(); }}>Refresh</AppButton>
                <AppButton variant="secondary" icon={<IconUpload size={13} />} disabled={busy} onClick={() => setBulkOpen(true)}>Bulk upload</AppButton>
                <AppButton variant="secondary" icon={<IconDownload size={13} />} loading={operation === 'export'} disabled={busy} onClick={onExport}>Export filtered</AppButton>
                <AppButton ref={addRef} variant="primary" icon={<IconPlus size={13} />} disabled={busy} onClick={() => openForm()}>Add showroom</AppButton></>}>
            <AppSearchBar label="Search showrooms" value={filterDraft.q} disabled={busy} onChange={(q) => { if (pending.current) return; setFilterDraft((current) => ({ ...current, q })); if (!q && (filters.q || page !== 1)) { clearDraftRef.current = { ...filterDraft, q: '' }; applyFilters({ ...filters, q: '' }); } }} placeholder="Code, name or address" onSubmit={apply} />
            {[['code', 'Showroom code', 'codes'], ['location', 'Location filter', 'locations'], ['state', 'State filter', 'states']].map(([key, label, source]) =>
                <AppDropdown key={key} label={label} multiple value={filterDraft[key]} options={[...new Set([...(facetsQ.data?.[source] || []), ...filterDraft[key]])].map((value) => ({ value, label: value }))} disabled={busy || !facetsQ.data} onChange={(value) => setFilterDraft((current) => ({ ...current, [key]: value }))} placeholder={`All ${source}`} />)}
        </AppFilterBar>
        <p className="org-report-note">Administrative registry includes inactive and unrecorded statuses for lifecycle management. Operational showroom lists include active showrooms.</p>
        {signature(filterDraft) !== signature(filters) && <p className="org-report-note" role="status">Filters changed. Apply showroom filters to update the registry.</p>}
        {showingPrevious && <p className="org-report-notice" role="status">Loading the requested filters. Previously loaded showrooms remain visible.</p>}
        {listQ.backgroundError && <p className="org-report-notice" role="status">Refresh failed. Previously loaded showrooms remain visible; use Refresh to retry.</p>}
        {facetsQ.refreshError && <div className="org-report-notice" role="status">Showroom filter options could not be refreshed. Current selections remain visible.<AppButton variant="secondary" loading={facetsQ.isFetching} disabled={busy} onClick={facetsQ.refetch}>Refresh filter options</AppButton></div>}
        {listFailure && <p className="org-report-error" ref={exportFailureRef} tabIndex={-1} role="alert">{listFailure}</p>}
        {linkingNotice && <p className="org-report-notice" role="status">{linkingNotice}</p>}
        <SectionCard id="org-branches-list" title="Showroom registry" sub={data ? `${orgCount(pagination?.total)} matching showroom records` : 'All registered showrooms'}>
            <AppDataTable caption="Showroom registry" rows={rows} loading={listQ.loading && !listQ.error} refreshing={listQ.isFetching && Boolean(data)} error={listQ.error} onRetry={listQ.refetch}
                columns={[{ key: 'name', label: 'Showroom', render: (row) => <span className="org-branches-identity"><strong title={branchTitle(row)}>{branchTitle(row)}</strong><span>{row.code || 'Code not recorded'}</span></span> },
                    { key: 'location', label: 'Location', render: (row) => row.location || 'Not recorded' }, { key: 'city', label: 'City', render: (row) => row.city || 'Not recorded' },
                    { key: 'state', label: 'State', render: (row) => row.state || 'Not recorded' }, { key: 'is_active', label: 'Status', render: (row) => branchStatus(row.is_active) }]}
                actions={actions} getRowId={(row) => row.id} mobileCard={(row) => <MobileDataCard title={branchTitle(row)} meta={row.code || 'Code not recorded'} fields={[
                    { label: 'Location', value: row.location || 'Not recorded' }, { label: 'City', value: row.city || 'Not recorded' }, { label: 'State', value: row.state || 'Not recorded' }, { label: 'Status', value: branchStatus(row.is_active) },
                ]} />}
                expanded={expanded} onExpandedChange={setExpanded} expandLabel={(row) => `${row.code || 'showroom'} details`} renderExpandedRow={(row) => <dl className="org-branches-details"><div><dt>Address</dt><dd>{row.address || 'Not recorded'}</dd></div><div><dt>Map</dt><dd>{mapLink(row.gmap_link)}</dd></div></dl>}
                emptyTitle={activeFilters.length ? 'No showrooms match these filters' : 'No showrooms yet'} emptyMessage="Change the filters or add a showroom to the registry."
                pagination={{ page: pagination?.page || page, pageCount: pagination?.pages ?? 0, totalRecords: pagination?.total ?? 0, onChange: setPage, loading: listQ.isFetching || busy }} />
        </SectionCard>
        <FormDrawer open={drawer.open} title={drawer.editing ? 'Edit showroom' : 'Add showroom'} sub="Keep address details current. Active status controls operational roster inclusion."
            onClose={discard} isDirty={dirty} busy={busy} initialFocusRef={codeRef} fallbackFocusRef={addRef}
            discardTitle="Discard showroom changes?" discardMessage="Your unsaved showroom changes will be discarded." discardConfirmLabel="Discard changes" discardCancelLabel="Keep editing"
            footer={({ requestClose }) => <div className="org-branches-form-actions"><AppButton variant="secondary" disabled={busy} onClick={requestClose}>Cancel</AppButton><AppButton loading={operation === 'save'} disabled={busy || serverChanged || serverUnavailable || Boolean(drawer.editing && (listQ.isFetching || listQ.refreshError))} onClick={onSubmit}>{drawer.editing ? 'Save changes' : 'Add showroom'}</AppButton></div>}>
            <form onSubmit={onSubmit} className="org-branches-form" noValidate>
                {dirty && <p className="org-report-note">Unsaved draft retained while you navigate in this session.</p>}
                {serverUnavailable && <p className="org-report-notice" role="status">This showroom is no longer in the current results. Close this form and locate its latest record before saving.</p>}
                {serverChanged && <div className="org-report-notice" role="status"><p>This showroom changed after editing began. Review the latest record before saving.</p><AppButton variant="secondary" disabled={busy} onClick={() => requestLoadLatest(observed)}>Load latest showroom</AppButton></div>}
                {drawer.editing && listQ.refreshError && <div className="org-report-notice" role="status">Refresh the registry before saving these changes.<AppButton variant="secondary" disabled={busy} loading={listQ.isFetching} onClick={listQ.refetch}>Refresh registry</AppButton></div>}
                <AppInput ref={codeRef} id="org-branches-code" label="Showroom code" required maxLength={20} value={form.code} disabled={busy} onChange={(value) => updateField('code', value)} onBlur={() => touch('code')} error={fieldError('code')} autoComplete="off" />
                <AppInput id="org-branches-location" label="Location" required value={form.location} disabled={busy} onChange={(value) => updateField('location', value)} onBlur={() => touch('location')} error={fieldError('location')} />
                {drawer.editing?.name && <p className="org-report-note">Display name retained: {drawer.editing.name}</p>}
                <div className="org-branches-form-row">{[['city', 'City'], ['state', 'State']].map(([key, label]) => <AppInput key={key} id={`org-branches-${key}`} label={label} required value={form[key]} disabled={busy} onChange={(value) => updateField(key, value)} onBlur={() => touch(key)} error={fieldError(key)} />)}</div>
                <AppTextarea id="org-branches-address" label="Address" required value={form.address} disabled={busy} onChange={(value) => updateField('address', value)} onBlur={() => touch('address')} error={fieldError('address')} />
                <AppInput id="org-branches-gmap_link" label="Map link" required value={form.gmap_link} disabled={busy} onChange={(value) => updateField('gmap_link', value)} onBlur={() => touch('gmap_link')} error={fieldError('gmap_link')} hint="Use a complete http:// or https:// link." />
                {branchMapUrl(form.gmap_link) && mapLink(form.gmap_link)}
                {drawer.editing && <AppDropdown id="org-branches-is_active" label="Status" value={form.is_active} disabled={busy} options={statusOptions} allowClear={false} placeholder="Not recorded · unchanged" onChange={(value) => updateField('is_active', value)} />}
                <p className="org-report-note">{drawer.editing ? 'Inactive showrooms remain in this registry and are excluded from operational showroom lists. Unrecorded status stays unchanged unless you select a status.' : 'New showrooms join the active roster. Registration does not establish a trading date.'}</p>
                {formFailure && <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p>}
            </form>
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
                changed this record and when, from audit.entity_change_events. The panel
                repeats this screen's admin scope itself, so it can only ever narrow it. */}
            {drawer.editing && <EntityHistoryPanel entityType="branch" entityId={drawer.editing.id} recordLabel="this showroom" />}
        </FormDrawer>
        <ConfirmDialog open={Boolean(loadLatestConfirm)} title="Discard showroom changes?" message="Your unsaved showroom changes will be discarded." confirmLabel="Discard changes" cancelLabel="Keep editing"
            onCancel={() => setLoadLatestConfirm(null)} onConfirm={() => { const action = loadLatestConfirm?.action; setLoadLatestConfirm(null); action?.(); }} />
        <ConfirmDialog open={Boolean(rowAction)} busy={busy || Boolean(rowAction && listQ.isFetching)} tone={!actionChanged && !actionUnavailable && (rowAction?.type === 'delete' || rowAction?.row.is_active) ? 'danger' : 'primary'}
            title={rowAction?.type === 'delete' ? 'Delete showroom?' : rowAction?.row.is_active ? 'Deactivate showroom?' : 'Activate showroom?'}
            confirmLabel={actionUnavailable ? 'Return to list' : actionChanged ? 'Review latest' : listQ.refreshError ? 'Refresh registry' : rowAction?.type === 'delete' ? 'Delete' : rowAction?.row.is_active ? 'Deactivate' : 'Activate'} fallbackFocusRef={addRef}
            message={<>{rowAction && `“${branchTitle(rowAction.row)}” (${rowAction.row.code}) ${rowAction.type === 'delete' ? 'will be permanently deleted. Linked business records can prevent deletion.' : rowAction.row.is_active ? 'will become inactive and leave operational showroom lists. It remains in this registry.' : 'will become active in operational showroom lists. This does not establish a trading date.'}`}
                {actionUnavailable && <span className="org-branches-action-error" role="status">This showroom is no longer in the current results. Return to the registry and locate its latest record before continuing.</span>}
                {actionChanged && <span className="org-branches-action-error" role="status">This record changed. Review the latest row before continuing.</span>}
                {listQ.refreshError && <span className="org-branches-action-error" role="status">The registry refresh failed. Refresh it before confirming this change.</span>}
                {actionFailure && <span className="org-branches-action-error" role="alert">{actionFailure}</span>}</>}
            onCancel={() => { if (!pending.current) setRowAction(null); }} onConfirm={onRowAction} />
        <BulkUploadDialog open={bulkOpen} title="Bulk Upload - Showrooms" templateNote="Showroom Code and City are required by the importer. Matching codes update existing records, including the importer-derived display name. Blank address, location, state and map values retain their stored values. Review partial results before retrying."
            acceptedColumns={['Showroom Code', 'Location', 'City', 'Address', 'State', 'Google Map Link']} maxFileBytes={8 * 1024 * 1024} onClose={() => setBulkOpen(false)} onDownloadTemplate={orgApi.branchesTemplate} onUpload={onBulkUpload} />
    </PageContainer>;
}
export default BranchesList;
