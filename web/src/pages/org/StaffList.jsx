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
import { AppButton, AppDropdown, AppInput, AppSearchBar, AppFilterBar, AppDataTable, MobileDataCard, PageContainer, SectionCard } from '../../components/shared/index.js';
import { IconPlus, IconUpload, IconDownload, IconCheck, IconEdit, IconTrash, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount } from './orgReportModel.js';
import { STAFF_ROLE_OPTIONS, STAFF_STATUS_OPTIONS, staffRole, staffStatus, staffBranch, staffForm, staffFingerprint, staffRecordFingerprint, staffPayload, validateStaffForm, staffFilters, staffFilterParams, emptyStaffDraft, sanitizeStaffDraft } from './staffModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';
import '../../styles/org-pages.css';


const positivePage = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
const signature = (value) => JSON.stringify(value);
export const StaffList = () => {
    const { user } = useAuth();
    const actorKey = `${user?.account_type}:${user?.id}:${user?.role}`;
    return <StaffDirectory key={actorKey} actorKey={actorKey} />;
};
function StaffDirectory({ actorKey }) {
    usePageHeaderSet({ label: 'Organisation', title: 'Staff', tag: 'Non-login staff roster. Login accounts and Floor Managers are managed under Users.' });
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => staffFilters(params), [params]);
    const [filterDraft, setFilterDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const page = positivePage(params.get('page'));
    const pending = useRef(false);
    const [operation, setOperation] = useState('');
    const busy = Boolean(operation);
    const draft = useOrgDirectoryDraft(actorKey, 'staff', emptyStaffDraft, sanitizeStaffDraft);
    const { drawer, form, baseline } = draft.state;
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const [touched, setTouched] = useState({});
    const [attempted, setAttempted] = useState(false);
    const [formFailure, setFormFailure] = useState('');
    const [listFailure, setListFailure] = useState('');
    const [loadLatestConfirm, setLoadLatestConfirm] = useState(null);
    const [rowAction, setRowAction] = useState(null);
    const [actionFailure, setActionFailure] = useState('');
    const [bulkOpen, setBulkOpen] = useState(false);
    const nameRef = useRef(null);
    const addRef = useRef(null);
    const failureRef = useRef(null);
    const exportFailureRef = useRef(null);
    const rosterFailureRef = useRef(null);
    const rosterQ = useApiQuery(['org', 'branches', 'staff-lookup', actorKey], orgApi.branchesLookup, { refetchOnMount: 'always' });
    const branches = rosterQ.data || [];
    const rosterReady = Boolean(rosterQ.data) && !rosterQ.refreshError;
    const listQ = useApiQuery(['org', 'staff', { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
        async () => ({ ...(await orgApi.staffList({ ...filters, page, perPage: PAGINATION_PAGE_SIZE })), applied: filters }), { placeholderData: (previous) => previous });
    const data = listQ.data;
    const rows = data?.data || [];
    const pagination = data?.pagination;
    const showingPrevious = data?.applied && signature(data.applied) !== signature(filters);
    const dirty = drawer.open && staffFingerprint(form) !== staffFingerprint(baseline);
    const observed = drawer.editing && rows.find((row) => row.id === drawer.editing.id);
    const serverUnavailable = Boolean(drawer.editing && data && !listQ.isFetching && !showingPrevious && !observed);
    const serverChanged = Boolean(observed && staffRecordFingerprint(observed) !== staffRecordFingerprint(drawer.editing));
    const actionObserved = rowAction && rows.find((row) => row.id === rowAction.row.id);
    const actionUnavailable = Boolean(rowAction && data && !listQ.isFetching && !showingPrevious && !actionObserved);
    const actionChanged = Boolean(actionObserved && staffRecordFingerprint(actionObserved) !== staffRecordFingerprint(rowAction.row));
    const validationContext = { branches, rosterReady, currentBranchId: drawer.editing?.branch_id };
    const errors = validateStaffForm(form, validationContext);
    const branchOptions = branches.map((branch) => ({ value: String(branch.id), label: [branch.code, branch.name || branch.city].filter(Boolean).join(' · ') }));
    const currentOutsideRoster = drawer.editing?.branch_id && !branches.some((branch) => String(branch.id) === String(drawer.editing.branch_id));
    const assignmentOptions = currentOutsideRoster ? [{ value: String(drawer.editing.branch_id), label: `${staffBranch(drawer.editing)} · current assignment`, disabled: true }, ...branchOptions] : branchOptions;
    const branchLabel = (id) => branchOptions.find((branch) => branch.value === id)?.label || `Showroom ${id} · outside current roster`;
    const statusOptions = form.is_active === '' ? [{ value: '', label: 'Not recorded · unchanged', disabled: true }, ...STAFF_STATUS_OPTIONS] : STAFF_STATUS_OPTIONS;
    const setPage = useCallback((next) => { if (!pending.current) setParams(staffFilterParams(params, filters, positivePage(next)), { replace: true }); }, [params, filters, setParams]);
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
    const applyFilters = (next) => { if (!pending.current) setParams(staffFilterParams(params, next), { replace: true }); };
    const apply = () => { if (pending.current) return false; applyFilters(filterDraft); return true; };
    const discard = () => { draft.reset(); setTouched({}); setAttempted(false); setFormFailure(''); };
    /* The close path (Cancel, Escape, scrim, close button) is FormDrawer's own isDirty guard.
       Only "Load latest" keeps a page-level prompt: it discards and then reopens the form on
       the latest record, a follow-up action FormDrawer's guard cannot express. */
    const requestLoadLatest = (row) => { if (pending.current) return; if (dirty) setLoadLatestConfirm({ action: () => openForm(row) }); else openForm(row); };
    const openForm = (row = null) => { if (pending.current) return; const value = staffForm(row); draft.update({ drawer: { open: true, editing: row }, form: value, baseline: value }); setTouched({}); setAttempted(false); setFormFailure(''); };
    const updateField = (key, value) => { draft.update((current) => ({ form: { ...current.form, [key]: key === 'emp_code' ? String(value || '').toUpperCase() : value } })); };
    const fieldError = (key) => attempted || touched[key] ? errors[key] : undefined;
    const touch = (key) => setTouched((current) => ({ ...current, [key]: true }));
    const onSubmit = async (event) => {
        event?.preventDefault();
        if (pending.current || serverChanged || serverUnavailable || (drawer.editing && listQ.loading)) return;
        setAttempted(true);
        const invalid = Object.keys(validateStaffForm(form, validationContext));
        if (invalid.length) { requestAnimationFrame(() => { if (invalid[0] === 'branch_id' && !rosterReady) rosterFailureRef.current?.focus(); else document.getElementById(`org-staff-${invalid[0]}`)?.focus(); }); return; }
        if (!begin('save')) return;
        setFormFailure('');
        try {
            if (drawer.editing) await orgApi.staffUpdate(drawer.editing.id, staffPayload(form));
            else await orgApi.staffCreate(staffPayload(form));
            toast.success(drawer.editing ? 'Staff updated.' : 'Staff added.'); discard();
            queryClient.invalidateQueries({ queryKey: ['org', 'staff'] });
        } catch (error) { setFormFailure(getApiErrorMessage(error, 'Save failed. Your changes are retained.')); }
        finally { finish(); }
    };
    const openAction = (type, row) => { if (!pending.current) { setRowAction({ type, row }); setActionFailure(''); } };
    const onRowAction = async () => {
        if (!rowAction || pending.current) return;
        if (actionUnavailable) { setRowAction(null); return; }
        if (actionChanged) { setRowAction(null); openForm(actionObserved); return; }
        if (!begin(rowAction.type)) return;
        setActionFailure('');
        try {
            if (rowAction.type === 'delete') await orgApi.staffDelete(rowAction.row.id);
            else await orgApi.staffUpdate(rowAction.row.id, { ...staffPayload(staffForm(rowAction.row)), is_active: !rowAction.row.is_active });
            toast.success(rowAction.type === 'delete' ? 'Staff deleted.' : rowAction.row.is_active ? 'Staff marked inactive.' : 'Staff marked active.');
            setRowAction(null); queryClient.invalidateQueries({ queryKey: ['org', 'staff'] });
        } catch (error) { setActionFailure(getApiErrorMessage(error, 'The change could not be saved. Try again.')); }
        finally { finish(); }
    };
    const onBulkUpload = async (file) => { const result = await orgApi.staffBulk(file); queryClient.invalidateQueries({ queryKey: ['org', 'staff'] }); return result; };
    const onExport = async () => {
        if (!begin('export')) return;
        setListFailure('');
        try {
            const result = await fetchAllPages(async (args) => { const response = await orgApi.staffList(args); return { rows: response.data, pagination: response.pagination }; }, filters, { perPage: PAGINATION_PAGE_SIZE });
            /* SEC-19: the file states what it is and which filters made it;
               employee and showroom codes stay text (leading zeros kept). */
            const meta = {
                report: 'Staff',
                scope: 'All staff records',
                filters: [
                    ['Search', filters.q?.trim() || 'None'],
                    ['Role', filters.role.length ? filters.role.map(staffRole).join(', ') : 'All roles'],
                    ['Status', filters.is_active.length ? filters.is_active.map((value) => staffStatus(value === 'true')).join(', ') : 'All statuses'],
                    ['Showroom', filters.branch_id.length ? filters.branch_id.map(branchLabel).join(', ') : 'All showrooms'],
                ],
                dateBasis: 'Not date-filtered; created time as recorded',
                coverage: 'Every record matching the filters, all pages, when the file was made',
            };
            downloadCsv(`staff-${businessToday()}.csv`, toReportCsv(meta, result.rows, [
                { key: 'emp_code', label: 'Employee Code', text: true }, { key: 'full_name', label: 'Name' }, { key: 'role_display', label: 'Role', format: (value, row) => value || row.staff_role || '' },
                { key: 'branch_code', label: 'Branch', text: true }, { key: 'is_active', label: 'Active', format: (value) => value === true ? true : value === false ? false : '' }, { key: 'created_at', label: 'Created', format: (value) => value || '' },
            ]));
            toast.success(`Exported ${orgFullCount(result.total)} staff records.`);
        } catch (error) { setListFailure(getApiErrorMessage(error, 'Export failed. No partial file was downloaded.')); }
        finally { finish(); }
    };
    const activeFilters = [
        ...(filters.q ? [{ key: 'q', label: 'Staff search applied', onRemove: () => applyFilters({ ...filters, q: '' }) }] : []),
        ...['role', 'is_active', 'branch_id'].flatMap((key) => filters[key].map((value) => ({ key: `${key}:${value}`, label: key === 'role' ? staffRole(value) : key === 'is_active' ? staffStatus(value === 'true') : branchLabel(value), onRemove: () => applyFilters({ ...filters, [key]: filters[key].filter((item) => item !== value) }) }))),
    ];
    const actions = (row) => {
        const statusKnown = row.is_active === true || row.is_active === false;
        const hasRequiredContext = !Object.keys(validateStaffForm(staffForm(row), { branches, rosterReady, currentBranchId: row.branch_id })).length;
        return <><AppButton variant="secondary" size="sm" icon={<IconEdit size={13} />} disabled={busy || showingPrevious} onClick={() => openForm(row)} aria-label={`Edit ${row.full_name || 'staff'}`}>Edit</AppButton>
            <AppButton variant="secondary" size="sm" disabled={busy || showingPrevious || !statusKnown || !hasRequiredContext} onClick={() => openAction('status', row)} aria-label={`${row.is_active ? 'Deactivate' : 'Activate'} ${row.full_name || 'staff'}`} title={!statusKnown || !hasRequiredContext ? 'Edit this record to review its missing status or required fields first.' : undefined}>{row.is_active ? 'Deactivate' : 'Activate'}</AppButton>
            <AppButton variant="danger" size="sm" icon={<IconTrash size={13} />} disabled={busy || showingPrevious} onClick={() => openAction('delete', row)} aria-label={`Delete ${row.full_name || 'staff'}`}>Delete</AppButton></>;
    };
    const rosterNotice = <div className="org-report-notice" role="status" ref={rosterFailureRef} tabIndex={-1}>
        {rosterQ.loading ? 'Loading the active showroom roster.' : rosterQ.refreshError ? 'Showroom roster could not be refreshed. Existing assignments remain visible; refresh before choosing another showroom.' : 'No active showrooms are available. Existing assignments remain visible.'}
        {!rosterQ.loading && <AppButton variant="secondary" loading={rosterQ.isFetching} disabled={busy} onClick={rosterQ.refetch}>Refresh showrooms</AppButton>}
    </div>;
    return <PageContainer className="org-report-page org-staff-page">
        <AppFilterBar className="org-staff-filters" onApply={apply} onReset={() => applyFilters({ q: '', role: [], is_active: [], branch_id: [] })} applyLabel="Apply staff filters" activeFilters={activeFilters}
            actions={<><AppButton className="org-staff-apply" variant="secondary" onClick={apply} disabled={busy}>Apply staff filters</AppButton>
                <AppButton variant="secondary" icon={<IconRefresh size={13} />} loading={listQ.isFetching} disabled={busy} onClick={listQ.refetch}>Refresh</AppButton>
                <AppButton variant="secondary" icon={<IconUpload size={13} />} disabled={busy} onClick={() => setBulkOpen(true)}>Bulk upload</AppButton>
                <AppButton variant="secondary" icon={<IconDownload size={13} />} loading={operation === 'export'} disabled={busy} onClick={onExport}>Export filtered</AppButton>
                <AppButton ref={addRef} variant="primary" icon={<IconPlus size={13} />} disabled={busy} onClick={() => openForm()}>Add staff</AppButton></>}>
            <AppSearchBar label="Search staff" value={filterDraft.q} disabled={busy} onChange={(q) => { if (pending.current) return; setFilterDraft((current) => ({ ...current, q })); if (!q && (filters.q || page !== 1)) { clearDraftRef.current = { ...filterDraft, q: '' }; applyFilters({ ...filters, q: '' }); } }} placeholder="Name or employee code" onSubmit={apply} />
            <AppDropdown label="Role filter" multiple value={filterDraft.role} options={STAFF_ROLE_OPTIONS} disabled={busy} onChange={(role) => setFilterDraft((current) => ({ ...current, role }))} placeholder="All staff roles" />
            <AppDropdown label="Status filter" multiple value={filterDraft.is_active} options={STAFF_STATUS_OPTIONS} disabled={busy} onChange={(is_active) => setFilterDraft((current) => ({ ...current, is_active }))} placeholder="All statuses" />
            <AppDropdown label="Showroom filter" multiple value={filterDraft.branch_id} options={branchOptions} disabled={busy || !rosterReady} onChange={(branch_id) => setFilterDraft((current) => ({ ...current, branch_id }))} placeholder="All showrooms" />
        </AppFilterBar>
        {signature(filterDraft) !== signature(filters) && <p className="org-report-note" role="status">Filters changed. Apply staff filters to update the list.</p>}
        {showingPrevious && <p className="org-report-notice" role="status">Loading the requested filters. Previously loaded staff remain visible.</p>}
        {listQ.backgroundError && <p className="org-report-notice" role="status">Refresh failed. Previously loaded staff remain visible; use Refresh to retry.</p>}
        {!rosterQ.loading && (!rosterReady || !branches.length) && !drawer.open && rosterNotice}
        {listFailure && <p className="org-report-error" ref={exportFailureRef} tabIndex={-1} role="alert">{listFailure}</p>}
        <SectionCard id="org-staff-list" title="Staff" sub={data ? `${orgCount(pagination?.total)} matching staff records` : 'Non-login staff register'}>
            <AppDataTable caption="Staff directory" rows={rows} loading={listQ.loading && !listQ.error} refreshing={listQ.isFetching && Boolean(data)} error={listQ.error} onRetry={listQ.refetch}
                columns={[{ key: 'full_name', label: 'Staff', render: (row) => <span className="org-staff-identity"><strong title={row.full_name}>{row.full_name || 'Not recorded'}</strong><span>{row.emp_code || 'Code not recorded'}</span></span> },
                    { key: 'staff_role', label: 'Role', render: (row) => staffRole(row.staff_role) }, { key: 'branch_code', label: 'Showroom', render: (row) => staffBranch(row) },
                    { key: 'is_active', label: 'Status', render: (row) => staffStatus(row.is_active) }]}
                actions={actions} getRowId={(row) => row.id} mobileCard={(row) => <MobileDataCard title={row.full_name || 'Not recorded'} meta={row.emp_code || 'Code not recorded'} fields={[
                    { label: 'Role', value: staffRole(row.staff_role) }, { label: 'Showroom', value: staffBranch(row) }, { label: 'Status', value: staffStatus(row.is_active) },
                ]} />}
                emptyTitle={activeFilters.length ? 'No staff match these filters' : 'No staff yet'} emptyMessage="Change the filters or add non-login staff. Login accounts are managed under Users."
                pagination={{ page: pagination?.page || page, pageCount: pagination?.pages ?? 0, totalRecords: pagination?.total ?? 0, onChange: setPage, loading: listQ.isFetching || busy }} />
        </SectionCard>
        <FormDrawer open={drawer.open} title={drawer.editing ? 'Edit staff' : 'Add staff'} sub="Legacy roles remain available for existing records. Status controls staff roster inclusion."
            onClose={discard} isDirty={dirty} busy={busy} initialFocusRef={nameRef} fallbackFocusRef={addRef}
            discardTitle="Discard staff changes?" discardMessage="Your unsaved staff changes will be discarded." discardConfirmLabel="Discard changes" discardCancelLabel="Keep editing"
            footer={({ requestClose }) => <div className="org-staff-form-actions"><AppButton variant="secondary" disabled={busy} onClick={requestClose}>Cancel</AppButton>
                <AppButton variant="primary" onClick={onSubmit} loading={operation === 'save'} disabled={busy || serverChanged || serverUnavailable || (drawer.editing && listQ.loading)} icon={<IconCheck size={13} />}>{drawer.editing ? 'Save changes' : 'Add staff'}</AppButton></div>}>
            <form onSubmit={onSubmit} className="org-staff-form" noValidate>
                {dirty && <p className="org-report-note">Unsaved draft retained while you navigate in this session.</p>}
                {serverUnavailable && <p className="org-report-notice" role="status">This staff record is no longer in the current results. Close this form and locate its latest record before saving.</p>}
                {serverChanged && <div className="org-report-notice" role="status"><p>This staff record changed after editing began. Review the latest record before saving.</p><AppButton variant="secondary" disabled={busy} onClick={() => requestLoadLatest(observed)}>Load latest staff record</AppButton></div>}
                <AppInput ref={nameRef} id="org-staff-full_name" label="Name" required value={form.full_name} disabled={busy} onChange={(value) => updateField('full_name', value)} onBlur={() => touch('full_name')} error={fieldError('full_name')} autoComplete="name" />
                <AppInput id="org-staff-emp_code" label="Employee code" required value={form.emp_code} disabled={busy} onChange={(value) => updateField('emp_code', value)} onBlur={() => touch('emp_code')} error={fieldError('emp_code')} autoComplete="off" />
                <AppDropdown id="org-staff-staff_role" label="Role" required value={form.staff_role} disabled={busy} options={STAFF_ROLE_OPTIONS} allowClear={false} onChange={(value) => { updateField('staff_role', value); touch('staff_role'); }} error={fieldError('staff_role')} />
                {(!rosterReady || !branches.length) && rosterNotice}
                {currentOutsideRoster && rosterReady && <p className="org-report-note">The current showroom is outside the active roster. You can keep it unchanged or choose an active showroom.</p>}
                <AppDropdown id="org-staff-branch_id" label="Showroom" required value={form.branch_id} disabled={busy || !rosterReady} options={assignmentOptions} onChange={(value) => { updateField('branch_id', value); touch('branch_id'); }} error={fieldError('branch_id')} />
                <AppDropdown id="org-staff-is_active" label="Status" value={form.is_active} disabled={busy} options={statusOptions} allowClear={false} placeholder={form.is_active === '' ? 'Not recorded · unchanged' : 'Choose status'} onChange={(value) => updateField('is_active', value)} />
                <p className="org-report-note">Inactive staff are excluded from the staff incentive roster. Existing Floor Manager role values are retained.</p>
                {formFailure && <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p>}
            </form>
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
                changed this record and when, from audit.entity_change_events. The panel
                repeats this screen's admin scope itself, so it can only ever narrow it. */}
            {drawer.editing && <EntityHistoryPanel entityType="staff" entityId={drawer.editing.id} recordLabel="this staff record" />}
        </FormDrawer>
        <ConfirmDialog open={Boolean(loadLatestConfirm)} title="Discard staff changes?" message="Your unsaved staff changes will be discarded." confirmLabel="Discard changes" cancelLabel="Keep editing"
            onCancel={() => setLoadLatestConfirm(null)} onConfirm={() => { const action = loadLatestConfirm?.action; setLoadLatestConfirm(null); action?.(); }} />
        <ConfirmDialog open={Boolean(rowAction)} busy={busy} tone={!actionChanged && !actionUnavailable && (rowAction?.type === 'delete' || rowAction?.row.is_active) ? 'danger' : 'primary'}
            title={rowAction?.type === 'delete' ? 'Delete staff?' : rowAction?.row.is_active ? 'Deactivate staff?' : 'Activate staff?'}
            confirmLabel={actionUnavailable ? 'Return to list' : actionChanged ? 'Review latest' : rowAction?.type === 'delete' ? 'Delete' : rowAction?.row.is_active ? 'Deactivate' : 'Activate'} fallbackFocusRef={addRef}
            message={<>{rowAction && `“${rowAction.row.full_name}” (${rowAction.row.emp_code}) ${rowAction.type === 'delete' ? 'will be permanently deleted.' : rowAction.row.is_active ? 'will become inactive and be excluded from the staff incentive roster.' : 'will become active in the staff roster.'}`}
                {actionUnavailable && <span className="org-staff-action-error" role="status">This staff record is no longer in the current results. Return to the list and locate its latest record before continuing.</span>}
                {actionChanged && <span className="org-staff-action-error" role="status">This record changed. Review the latest row before continuing.</span>}
                {actionFailure && <span className="org-staff-action-error" role="alert">{actionFailure}</span>}</>}
            onCancel={() => { if (!pending.current) setRowAction(null); }} onConfirm={onRowAction} />
        <BulkUploadDialog open={bulkOpen} title="Bulk Upload - Staff" templateNote="Branch Code must match the active showroom roster. Role accepts Other Staff or legacy Floor Manager; blank uses Other Staff. Imported staff are Active. Login account employee codes cannot be added here."
            acceptedColumns={['Employee Code', 'Branch Code', 'Name', 'Role']} maxFileBytes={8 * 1024 * 1024} onClose={() => setBulkOpen(false)} onDownloadTemplate={orgApi.staffTemplate} onUpload={onBulkUpload} />
    </PageContainer>;
}
export default StaffList;
