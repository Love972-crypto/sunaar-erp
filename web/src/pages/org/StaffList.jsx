import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import { Drawer, PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { FieldGrid, SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount } from './orgReportModel.js';
import { STAFF_ROLE_OPTIONS, STAFF_STATUS_OPTIONS, staffRole, staffStatus, staffBranch, staffForm, staffFingerprint, staffRecordFingerprint, staffPayload, validateStaffForm, staffFilters, staffFilterParams, emptyStaffDraft, sanitizeStaffDraft } from './staffModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';


const positivePage = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
const signature = (value) => JSON.stringify(value);
export const StaffList = () => {
    const { user } = useAuth();
    const actorKey = `${user?.account_type}:${user?.id}:${user?.role}`;
    return <StaffDirectory key={actorKey} actorKey={actorKey} />;
};
function StaffDirectory({ actorKey }) {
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
    const [moveOpen, setMoveOpen] = useState(false);
    const [moveFailure, setMoveFailure] = useState('');
    const [moveResult, setMoveResult] = useState(null);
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
    /* Owner 1-Oct-2026: Other Staff live in Users now, as the role Other Staff. */
    const onMoveToUsers = async () => {
        if (!begin('move')) return;
        setMoveFailure('');
        try {
            const result = await orgApi.staffMoveToUsers();
            setMoveOpen(false); setMoveResult(result);
            toast.success(`Moved ${orgCount(result.moved)} to Users${result.linked ? ` · ${orgCount(result.linked)} existing login${result.linked === 1 ? '' : 's'} switched on` : ''}.`);
            for (const key of ['staff', 'users']) queryClient.invalidateQueries({ queryKey: ['org', key] });
        } catch (error) { setMoveFailure(getApiErrorMessage(error, 'Nothing was moved. Try again.')); }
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
    const items = rows.map((row) => {
        const statusKnown = row.is_active === true || row.is_active === false;
        const hasRequiredContext = !Object.keys(validateStaffForm(staffForm(row), { branches, rosterReady, currentBranchId: row.branch_id })).length;
        const disabled = busy || showingPrevious;
        return {
            id: String(row.id),
            title: row.full_name || 'Not recorded',
            meta: row.emp_code || 'Code not recorded',
            figure: staffStatus(row.is_active),
            facts: [
                { k: 'Role', v: staffRole(row.staff_role) },
                { k: 'Showroom', v: staffBranch(row) },
                { k: 'Status', v: staffStatus(row.is_active) },
            ],
            actions: (
                <>
                    <Button label="Edit" variant="ghost" size="sm" disabled={disabled} onClick={() => openForm(row)} />
                    <Button label={row.is_active ? 'Deactivate' : 'Activate'} variant="ghost" size="sm" disabled={disabled || !statusKnown || !hasRequiredContext} onClick={() => openAction('status', row)} />
                    <Button label="Delete" variant="danger" size="sm" disabled={disabled} onClick={() => openAction('delete', row)} />
                </>
            ),
        };
    });
    const rosterNotice = (
        <Banner
            tone="warning"
            title={rosterQ.loading ? 'Loading showrooms' : rosterQ.refreshError ? 'Showroom roster could not refresh' : 'No active showrooms'}
            body={rosterQ.loading ? 'Loading the active showroom roster.' : rosterQ.refreshError ? 'Existing assignments remain visible; refresh before choosing another showroom.' : 'Existing assignments remain visible.'}
            action={!rosterQ.loading ? <Button label="Refresh showrooms" variant="ghost" disabled={busy} onClick={rosterQ.refetch} /> : null}
        />
    );
    return (
        <Surface className="org-report-page org-staff-page">
            <PageHeader
                title="Staff"
                subtitle="Non-login staff register. Login accounts are managed under Users."
                primary={<Button label="Add staff" disabled={busy} onClick={() => openForm()} />}
                secondary={(
                    <>
                        <Button label="Refresh" variant="ghost" disabled={busy} onClick={listQ.refetch} />
                        <Button label="Bulk upload" variant="ghost" disabled={busy} onClick={() => setBulkOpen(true)} />
                        <Button label="Export filtered" variant="ghost" disabled={busy} onClick={onExport} />
                        <Button label="Move Other Staff to Users" variant="ghost" disabled={busy} onClick={() => { setMoveFailure(''); setMoveOpen(true); }} />
                    </>
                )}
            />
            <Tools
                ariaLabel="Staff filters"
                search={filterDraft.q}
                searchLabel="Search staff"
                searchPlaceholder="Name or employee code"
                onSearch={(q) => {
                    if (pending.current) return;
                    setFilterDraft((current) => ({ ...current, q }));
                    if (!q && (filters.q || page !== 1)) {
                        clearDraftRef.current = { ...filterDraft, q: '' };
                        applyFilters({ ...filters, q: '' });
                    }
                }}
                filters={[
                    {
                        type: 'multi',
                        key: 'role',
                        label: 'Role filter',
                        values: filterDraft.role,
                        options: STAFF_ROLE_OPTIONS,
                        onChange: (role) => { if (!busy) setFilterDraft((current) => ({ ...current, role })); },
                        placeholder: 'All staff roles',
                        disabled: busy,
                    },
                    {
                        type: 'multi',
                        key: 'status',
                        label: 'Status filter',
                        values: filterDraft.is_active,
                        options: STAFF_STATUS_OPTIONS,
                        onChange: (is_active) => { if (!busy) setFilterDraft((current) => ({ ...current, is_active })); },
                        placeholder: 'All statuses',
                        disabled: busy,
                    },
                    {
                        type: 'multi',
                        key: 'showroom',
                        label: 'Showroom filter',
                        values: filterDraft.branch_id,
                        options: branchOptions,
                        onChange: (branch_id) => { if (!busy && rosterReady) setFilterDraft((current) => ({ ...current, branch_id })); },
                        placeholder: 'All showrooms',
                        disabled: busy,
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply staff filters" onClick={apply} disabled={busy} />
                        <Button label="Reset" variant="ghost" disabled={busy} onClick={() => applyFilters({ q: '', role: [], is_active: [], branch_id: [] })} />
                    </>
                )}
            />
            {signature(filterDraft) !== signature(filters) ? <Banner tone="info" title="Filters changed" body="Apply staff filters to update the list." /> : null}
            {showingPrevious ? <Banner tone="info" title="Loading filters" body="Previously loaded staff remain visible." /> : null}
            {listQ.backgroundError ? <Banner tone="warning" title="Refresh failed" body="Previously loaded staff remain visible; use Refresh to retry." action={<Button label="Refresh" variant="ghost" onClick={listQ.refetch} />} /> : null}
            {!rosterQ.loading && (!rosterReady || !branches.length) && !drawer.open ? rosterNotice : null}
            {listFailure ? <p ref={exportFailureRef} tabIndex={-1} role="alert"><Banner tone="danger" title="Export failed" body={listFailure} /></p> : null}

            <div id="org-staff-list">
                <h2 className="ax-section-title">Staff</h2>
                <p className="ax-muted">{data ? `${orgCount(pagination?.total)} matching staff records` : 'Non-login staff register'}</p>
                {listQ.loading && !listQ.error && !data ? <SkeletonRows count={4} /> : null}
                {listQ.error && !data ? <Banner tone="danger" title="Could not load staff" body={String(listQ.error)} action={<Button label="Try again" variant="ghost" onClick={listQ.refetch} />} /> : null}
                {data ? (
                    <>
                        <RecordList items={items} empty={activeFilters.length ? 'No staff match these filters' : 'No staff yet'} />
                        <Pager page={pagination?.page || page} pages={pagination?.pages ?? 0} records={pagination?.total ?? 0} recordLabel="Records" onGo={setPage} />
                    </>
                ) : null}
            </div>

            <Drawer
                open={drawer.open}
                title={drawer.editing ? 'Edit staff' : 'Add staff'}
                sub="Legacy roles remain available for existing records. Status controls staff roster inclusion."
                onClose={discard}
                isDirty={dirty}
                busy={busy}
                discardTitle="Discard staff changes?"
                discardMessage="Your unsaved staff changes will be discarded."
                discardConfirmLabel="Discard changes"
                discardCancelLabel="Keep editing"
                footer={({ requestClose }) => (
                    <>
                        <Button label="Cancel" variant="ghost" disabled={busy} onClick={requestClose} />
                        <Button label={drawer.editing ? 'Save changes' : 'Add staff'} disabled={busy || serverChanged || serverUnavailable || (drawer.editing && listQ.loading)} onClick={onSubmit} />
                    </>
                )}
            >
                <form onSubmit={onSubmit} className="org-staff-form" noValidate>
                    {dirty ? <Banner tone="info" title="Unsaved draft" body="Unsaved draft retained while you navigate in this session." /> : null}
                    {serverUnavailable ? <Banner tone="warning" title="Staff unavailable" body="This staff record is no longer in the current results. Close this form and locate its latest record before saving." /> : null}
                    {serverChanged ? (
                        <Banner tone="warning" title="Staff changed" body="This staff record changed after editing began. Review the latest record before saving." action={<Button label="Load latest staff record" variant="ghost" disabled={busy} onClick={() => requestLoadLatest(observed)} />} />
                    ) : null}
                    <FieldGrid>
                        <TextField id="org-staff-full_name" label="Name" required value={form.full_name} disabled={busy} onChange={(value) => updateField('full_name', value)} onBlur={() => touch('full_name')} error={fieldError('full_name')} />
                        <TextField id="org-staff-emp_code" label="Employee code" required value={form.emp_code} disabled={busy} onChange={(value) => updateField('emp_code', value)} onBlur={() => touch('emp_code')} error={fieldError('emp_code')} />
                        <SelectField label="Role" value={form.staff_role} disabled={busy} options={STAFF_ROLE_OPTIONS} onChange={(value) => { updateField('staff_role', value); touch('staff_role'); }} error={fieldError('staff_role')} />
                        {(!rosterReady || !branches.length) ? rosterNotice : null}
                        {currentOutsideRoster && rosterReady ? <p className="ax-muted">The current showroom is outside the active roster. You can keep it unchanged or choose an active showroom.</p> : null}
                        <SelectField label="Showroom" value={form.branch_id} disabled={busy || !rosterReady} options={assignmentOptions} onChange={(value) => { updateField('branch_id', value); touch('branch_id'); }} error={fieldError('branch_id')} />
                        <SelectField label="Status" value={form.is_active} disabled={busy} options={statusOptions} placeholder={form.is_active === '' ? 'Not recorded · unchanged' : 'Choose status'} onChange={(value) => updateField('is_active', value)} />
                    </FieldGrid>
                    <p className="ax-muted">Inactive staff are excluded from the staff incentive roster. Existing Floor Manager role values are retained.</p>
                    {formFailure ? <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p> : null}
                </form>
                {drawer.editing ? <EntityHistoryPanel entityType="staff" entityId={drawer.editing.id} recordLabel="this staff record" /> : null}
            </Drawer>
            <ConfirmDialog open={Boolean(loadLatestConfirm)} title="Discard staff changes?" message="Your unsaved staff changes will be discarded." confirmLabel="Discard changes" cancelLabel="Keep editing"
                onCancel={() => setLoadLatestConfirm(null)} onConfirm={() => { const action = loadLatestConfirm?.action; setLoadLatestConfirm(null); action?.(); }} />
            <ConfirmDialog open={Boolean(rowAction)} busy={busy} tone={!actionChanged && !actionUnavailable && (rowAction?.type === 'delete' || rowAction?.row.is_active) ? 'danger' : 'primary'}
                title={rowAction?.type === 'delete' ? 'Delete staff?' : rowAction?.row.is_active ? 'Deactivate staff?' : 'Activate staff?'}
                confirmLabel={actionUnavailable ? 'Return to list' : actionChanged ? 'Review latest' : rowAction?.type === 'delete' ? 'Delete' : rowAction?.row.is_active ? 'Deactivate' : 'Activate'}
                message={<>{rowAction && `“${rowAction.row.full_name}” (${rowAction.row.emp_code}) ${rowAction.type === 'delete' ? 'will be permanently deleted.' : rowAction.row.is_active ? 'will become inactive and be excluded from the staff incentive roster.' : 'will become active in the staff roster.'}`}
                    {actionUnavailable && <span className="org-staff-action-error" role="status">This staff record is no longer in the current results. Return to the list and locate its latest record before continuing.</span>}
                    {actionChanged && <span className="org-staff-action-error" role="status">This record changed. Review the latest row before continuing.</span>}
                    {actionFailure && <span className="org-staff-action-error" role="alert">{actionFailure}</span>}</>}
                onCancel={() => { if (!pending.current) setRowAction(null); }} onConfirm={onRowAction} />
            {moveResult ? (
                <Banner
                    tone={moveResult.skipped?.length ? 'warning' : 'success'}
                    title={`Moved ${orgCount(moveResult.moved)} to Users as Other Staff${moveResult.linked ? `; ${orgCount(moveResult.linked)} existing login${moveResult.linked === 1 ? '' : 's'} now count${moveResult.linked === 1 ? 's' : ''} in Other Staff incentive` : ''}`}
                    body={moveResult.skipped?.length
                        ? `Left here (${moveResult.skipped.length}): ${moveResult.skipped.map((s) => `${s.full_name || 'Name not recorded'} (${s.emp_code}) · ${s.reason}`).join(' ')}`
                        : 'Nothing was left behind. Add an email and password on Users for anyone who should sign in.'}
                    action={<Button label="Dismiss" variant="ghost" onClick={() => setMoveResult(null)} />}
                />
            ) : null}
            <ConfirmDialog open={moveOpen} busy={operation === 'move'} tone="primary" title="Move Other Staff to Users?" confirmLabel="Move to Users"
                message={<>Every active Other Staff record becomes a Users account with the role Other Staff: same name, employee code and showroom, no email and no sign-in. Their incentive does not change. An employee code that already has a login is never duplicated: an Inventory or Branch Manager login whose showrooms include this one is switched on to count in Other Staff incentive there; any other stays here and is listed.
                    {moveFailure && <span className="org-staff-action-error" role="alert">{moveFailure}</span>}</>}
                onCancel={() => { if (!pending.current) setMoveOpen(false); }} onConfirm={onMoveToUsers} />
            <BulkUploadDialog open={bulkOpen} title="Bulk Upload - Staff" templateNote="Branch Code must match the active showroom roster. Role accepts Other Staff or legacy Floor Manager; blank uses Other Staff. Imported staff are Active. Login account employee codes cannot be added here."
                acceptedColumns={['Employee Code', 'Branch Code', 'Name', 'Role']} maxFileBytes={8 * 1024 * 1024} onClose={() => setBulkOpen(false)} onDownloadTemplate={orgApi.staffTemplate} onUpload={onBulkUpload} />
        </Surface>
    );
}
export default StaffList;
