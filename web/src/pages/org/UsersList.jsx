import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Link, useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import { AppButton, AppDropdown, AppInput, AppSearchBar, AppFilterBar, AppDataTable, MobileDataCard, PageContainer, SectionCard } from '../../components/shared/index.js';
import { IconPlus, IconUpload, IconDownload, IconEdit, IconTrash, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount } from './orgReportModel.js';
import { USER_STATUS_OPTIONS, isEmployeeRole, allowsMultiBranch, userRole, userStatus, userKey, userRoleOptions, userBranchIds, userAssignments, userForm, userDraftForm, userDraftContext, userRecordFingerprint, userPayload, validateUserForm, userFilters, userFilterParams, emptyUserDirectoryDraft, sanitizeUserDirectoryDraft, safeAccountFailure, safeUserUploadResult } from './userModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';
import { isAccountCreateOnlyRole } from '../../utils/permissions.js';
import '../../styles/org-pages.css';

const positivePage = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
const signature = (value) => JSON.stringify(value);
const EMPTY_FILTERS = { q: '', is_active: [], branch_id: [] };
const assignmentText = (row) => userAssignments(row).map((branch) => branch.code || `Showroom ${branch.id} · details unavailable`).join(', ') || 'Not assigned';
export const UsersList = () => {
    const { user } = useAuth();
    const actorKey = `${userKey(user)}:${user?.role}:${userBranchIds(user).sort().join(',')}`;
    return <UserDirectory key={actorKey} actor={user} actorKey={actorKey} />;
};
function UserDirectory({ actor, actorKey }) {
    /* Owner decision, sixteenth batch (22-Sep-2026): branch_manager, manager
       and floor_manager may CREATE an account downwards, inside their own
       showrooms — and nothing else. The directory listing, its export, the
       bulk importer and every row action stay admin-only on the server
       (`allow` / allowUserAccountMutation in backend/src/routes/org.routes.js
       are untouched), so this screen offers those roles the Add form alone
       rather than a table that the server would refuse. The screen is a
       convenience: org.controller re-checks the same ladder and the showroom
       subset on every create. */
    const createOnly = isAccountCreateOnlyRole(actor);
    usePageHeaderSet({ label: 'Organisation', title: 'Users', tag: createOnly
        ? 'Add login accounts for your own showrooms. Existing accounts are managed by an administrator.'
        : 'Employee login accounts and showroom access. Admin accounts appear in Admins.' });
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => userFilters(params), [params]);
    const [filterDraft, setFilterDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const page = positivePage(params.get('page'));
    const directory = useOrgDirectoryDraft(actorKey, 'users', emptyUserDirectoryDraft, sanitizeUserDirectoryDraft);
    const { drawer, attempted, formFailure, listFailure, adminCreated, rowAction, actionFailure, bulkOpen, operation, dirty } = directory.state;
    const [credentials, setCredentials] = useState({ password: '', password2: '' });
    const form = { ...directory.state.form, ...credentials };
    const passwordReentry = directory.state.passwordReentry && !credentials.password && !credentials.password2;
    const busy = Boolean(operation);
    const setAttempted = directory.setter('attempted');
    const setRowAction = directory.setter('rowAction');
    const setBulkOpen = directory.setter('bulkOpen');
    const [loadLatestConfirm, setLoadLatestConfirm] = useState(null);
    const [expanded, setExpanded] = useState(new Set());
    const nameRef = useRef(null);
    const addRef = useRef(null);
    const failureRef = useRef(null);
    const exportFailureRef = useRef(null);
    const rosterQ = useApiQuery(['org', 'branches', 'user-lookup', actorKey], orgApi.branchesLookup, { refetchOnMount: 'always' });
    const branches = rosterQ.data || [];
    const rosterReady = Boolean(rosterQ.data) && !rosterQ.refreshError;
    // Never requested for a create-only role: GET /org/users is admin-only and would refuse.
    const listQ = useApiQuery(['org', 'users', actorKey, { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
        async () => ({ ...(await orgApi.usersList({ ...filters, page, perPage: PAGINATION_PAGE_SIZE })), applied: filters }), { placeholderData: (previous) => previous, refetchOnMount: 'always', enabled: !createOnly });
    const data = listQ.data;
    const rows = data?.data || [];
    const pagination = data?.pagination;
    const showingPrevious = data?.applied && signature(data.applied) !== signature(filters);
    const observed = drawer.editing && rows.find((row) => userKey(row) === userKey(drawer.editing));
    const serverUnavailable = Boolean(drawer.editing && data && !listQ.isFetching && !showingPrevious && !observed);
    const serverChanged = Boolean(observed && userRecordFingerprint(observed) !== userRecordFingerprint(drawer.editing));
    const actionObserved = rowAction && rows.find((row) => userKey(row) === userKey(rowAction.row));
    const actionUnavailable = Boolean(rowAction && data && !listQ.isFetching && !showingPrevious && !actionObserved);
    const actionChanged = Boolean(actionObserved && userRecordFingerprint(actionObserved) !== userRecordFingerprint(rowAction.row));
    const validationContext = { actor, current: drawer.editing, branches, rosterReady, passwordReentry };
    const errors = validateUserForm(form, validationContext);
    const branchOptions = branches.map((branch) => ({ value: String(branch.id), label: [branch.code, branch.name || branch.city].filter(Boolean).join(' · ') }));
    const historicalAssignments = userAssignments(drawer.editing).filter((assigned) => !branches.some((branch) => String(branch.id) === assigned.id));
    const assignmentOptions = [...historicalAssignments.map((assigned) => ({ value: assigned.id, label: `${assigned.label} · current assignment`, disabled: true })), ...branchOptions];
    const statusOptions = form.is_active === '' ? [{ value: '', label: 'Not recorded · unchanged', disabled: true }, ...USER_STATUS_OPTIONS] : USER_STATUS_OPTIONS;
    const setPage = useCallback((next) => { if (!directory.read().operation) setParams(userFilterParams(params, filters, positivePage(next)), { replace: true }); }, [params, filters, setParams, directory.read]);
    useEffect(() => { setFilterDraft(clearDraftRef.current || filters); clearDraftRef.current = null; }, [filters]);
    useEffect(() => { if (formFailure && !busy) failureRef.current?.focus(); }, [formFailure, busy]);
    useEffect(() => { if (listFailure && !busy) exportFailureRef.current?.focus(); }, [listFailure, busy]);
    useEffect(() => { if (data && !listQ.isFetching && !showingPrevious && page > positivePage(pagination?.pages)) setPage(positivePage(pagination?.pages)); }, [data, listQ.isFetching, showingPrevious, page, pagination?.pages, setPage]);
    const invalidate = () => { for (const key of ['users', 'admins', 'dashboard']) queryClient.invalidateQueries({ queryKey: ['org', key] }); };
    const applyFilters = (next) => { if (!directory.read().operation) setParams(userFilterParams(params, next), { replace: true }); };
    const apply = () => { if (directory.read().operation) return false; applyFilters(filterDraft); return true; };
    const discard = () => { if (directory.reset()) setCredentials({ password: '', password2: '' }); };
    /* The close path (Cancel, Escape, scrim, close button) is FormDrawer's own isDirty guard.
       Only "Load latest" keeps a page-level prompt: it discards and then reopens the form on
       the latest record, a follow-up action FormDrawer's guard cannot express. */
    const requestLoadLatest = (row) => { if (directory.read().operation) return; if (dirty) setLoadLatestConfirm({ action: () => openForm(row) }); else openForm(row); };
    const openForm = (row = null) => {
        if (directory.read().operation) return;
        const value = userDraftForm(userForm(row));
        directory.update({ drawer: { open: true, editing: userDraftContext(row) }, form: value, baseline: value, passwordReentry: false, attempted: false, formFailure: '' });
        setCredentials({ password: '', password2: '' });
    };
    const updateField = (key, value) => {
        if (directory.read().operation) return;
        if (key === 'password' || key === 'password2') {
            setCredentials(current => ({ ...current, [key]: value }));
            directory.update({ passwordReentry: true });
        } else directory.update(current => ({ form: { ...current.form, [key]: key === 'emp_code' ? String(value || '').toUpperCase() : value } }));
    };
    const changeRole = role => directory.update(current => ({ form: { ...current.form, role, branch_ids: allowsMultiBranch(role) ? current.form.branch_ids : current.form.branch_ids.slice(0, 1) } }));
    const fieldError = (key) => attempted ? errors[key] : undefined;
    const onSubmit = async (event) => {
        event?.preventDefault();
        if (directory.read().operation || serverChanged || serverUnavailable || (drawer.editing && (listQ.isFetching || listQ.refreshError))) return;
        setAttempted(true);
        const invalid = Object.keys(validateUserForm(form, validationContext));
        if (invalid.length) { requestAnimationFrame(() => document.getElementById(`org-users-${invalid[0]}`)?.focus()); return; }
        directory.update({ formFailure: '' });
        const ticket = directory.begin('save', { kind: drawer.editing ? 'update' : 'create', target: drawer.editing });
        if (!ticket) return;
        try {
            if (drawer.editing) await orgApi.userUpdate(drawer.editing.account_type, drawer.editing.id, userPayload(form, drawer.editing));
            else await orgApi.userCreate(userPayload(form));
            if (!directory.current(ticket)) return;
            invalidate();
            if (directory.visible()) { toast.success(drawer.editing ? 'User updated.' : 'Account added.'); setCredentials({ password: '', password2: '' }); }
            directory.reset(ticket);
            if (!drawer.editing && !isEmployeeRole(form.role)) directory.update({ adminCreated: true });
        } catch (error) { directory.update({ formFailure: safeAccountFailure(error, 'Save failed. Your changes are retained.') }, ticket); }
        finally { directory.finish(ticket); }
    };
    const openAction = (type, row) => directory.update({ rowAction: { type, row }, actionFailure: '' });
    const onRowAction = async () => {
        if (!rowAction || directory.read().operation) return;
        if (actionUnavailable) { setRowAction(null); return; }
        if (actionChanged) { setRowAction(null); openForm(actionObserved); return; }
        if (listQ.refreshError) { await listQ.refetch(); return; }
        if (listQ.isFetching || showingPrevious) return;
        directory.update({ actionFailure: '' });
        const ticket = directory.begin(rowAction.type, { kind: 'update', target: rowAction.row });
        if (!ticket) return;
        try {
            if (rowAction.type === 'delete') await orgApi.userDelete(rowAction.row.account_type, rowAction.row.id);
            else await orgApi.userUpdate(rowAction.row.account_type, rowAction.row.id, { ...userPayload(userForm(rowAction.row), rowAction.row), is_active: !rowAction.row.is_active });
            if (!directory.current(ticket)) return;
            if (directory.visible()) toast.success(rowAction.type === 'delete' ? 'User deleted.' : rowAction.row.is_active ? 'User marked inactive.' : 'User marked active.');
            directory.update({ rowAction: null }, ticket); invalidate();
        } catch (error) { directory.update({ actionFailure: safeAccountFailure(error, 'The change could not be saved. Try again.') }, ticket); }
        finally { directory.finish(ticket); }
    };
    const onBulkUpload = async (file) => {
        directory.update({ uploadResult: null, uploadFailure: '' });
        const ticket = directory.begin('upload');
        if (!ticket) throw new Error('Another action is still running. Try again when it finishes.');
        try {
            const result = safeUserUploadResult(await orgApi.usersBulk(file));
            if (!directory.current(ticket)) throw new Error('This session ended. Sign in again to review the directory.');
            directory.update({ uploadResult: result }, ticket); invalidate(); return result;
        } catch (error) {
            directory.update({ uploadFailure: 'Upload failed.' }, ticket);
            throw new Error('Upload failed. Your selected file can be retried; after navigation, choose the file again.');
        } finally { directory.finish(ticket); }
    };
    const onExport = async () => {
        directory.update({ listFailure: '' });
        const ticket = directory.begin('export');
        if (!ticket) return;
        try {
            const result = await fetchAllPages(async (args) => { const response = await orgApi.usersList(args); return { rows: response.data, pagination: response.pagination }; }, filters, { perPage: PAGINATION_PAGE_SIZE });
            if (!directory.current(ticket)) return;
            /* SEC-19: the file states what it is and which filters made it;
               employee and showroom codes stay text (leading zeros kept). */
            const meta = {
                report: 'User accounts',
                scope: 'All user accounts',
                filters: [
                    ['Search', filters.q?.trim() || 'None'],
                    ['Status', filters.is_active.length ? filters.is_active.map((value) => userStatus(value === 'true')).join(', ') : 'All statuses'],
                    ['Showroom', filters.branch_id.length
                        ? filters.branch_id.map((value) => branchOptions.find((option) => option.value === value)?.label || `Showroom ${value} · outside current roster`).join(', ')
                        : 'All showrooms'],
                ],
                dateBasis: 'Not date-filtered; sign-in and created times as recorded',
                coverage: 'Every record matching the filters, all pages, when the file was made',
            };
            downloadCsv(`users-${businessToday()}.csv`, toReportCsv(meta, result.rows, [
                { key: 'emp_code', label: 'Employee Code', text: true }, { key: 'full_name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'role', label: 'Role' },
                { key: 'branch_code', label: 'Branch', text: true }, { key: 'branch_ids', label: 'Branch Access', format: (_value, row) => assignmentText(row) },
                { key: 'is_active', label: 'Active', format: (value) => value === true ? true : value === false ? false : '' }, { key: 'last_login_at', label: 'Last Login', format: (value) => value || '' }, { key: 'created_at', label: 'Created', format: (value) => value || '' },
            ]));
            if (directory.visible()) toast.success(`Exported ${orgFullCount(result.total)} user records.`);
        } catch (error) { directory.update({ listFailure: 'Export failed. No partial file was downloaded.' }, ticket); }
        finally { directory.finish(ticket); }
    };
    const activeFilters = [
        ...(filters.q ? [{ key: 'q', label: 'User search applied', onRemove: () => applyFilters({ ...filters, q: '' }) }] : []),
        ...filters.is_active.map((value) => ({ key: `status:${value}`, label: userStatus(value === 'true'), onRemove: () => applyFilters({ ...filters, is_active: filters.is_active.filter((item) => item !== value) }) })),
        ...filters.branch_id.map((value) => ({ key: `branch:${value}`, label: branchOptions.find((option) => option.value === value)?.label || `Showroom ${value} · outside current roster`, onRemove: () => applyFilters({ ...filters, branch_id: filters.branch_id.filter((item) => item !== value) }) })),
    ];
    const actions = (row) => {
        const statusKnown = row.is_active === true || row.is_active === false;
        const isSelf = userKey(actor) === userKey(row);
        const hasRequiredContext = !Object.keys(validateUserForm(userForm(row), { actor, current: row, branches, rosterReady })).length;
        return <><AppButton variant="secondary" size="sm" icon={<IconEdit size={13} />} disabled={busy || showingPrevious} onClick={() => openForm(row)} aria-label={`Edit ${row.full_name || 'user'}`}>Edit</AppButton>
            <AppButton variant="secondary" size="sm" disabled={busy || showingPrevious || isSelf || !statusKnown || !hasRequiredContext} onClick={() => openAction('status', row)} aria-label={`${row.is_active ? 'Deactivate' : 'Activate'} ${row.full_name || 'user'}`} title={isSelf ? 'You cannot deactivate your own account.' : !statusKnown || !hasRequiredContext ? 'Edit this record to review missing status or required fields first.' : undefined}>{row.is_active ? 'Deactivate' : 'Activate'}</AppButton>
            <AppButton variant="danger" size="sm" icon={<IconTrash size={13} />} disabled={busy || showingPrevious || isSelf} onClick={() => openAction('delete', row)} aria-label={`Delete ${row.full_name || 'user'}`} title={isSelf ? 'You cannot delete your own account.' : undefined}>Delete</AppButton></>;
    };
    const removedAssignments = drawer.editing ? userBranchIds(drawer.editing).filter((id) => !form.branch_ids.includes(id)) : [];
    /* U151 (CLEANUP-R1-G8-FU2): the delete message already recommends
       deactivating an account that carries history, so the dialog offers that
       as a third control. It retargets this same dialog at the status action
       the row's own Deactivate button runs — it does not write anything by
       itself, so the change is still confirmed explicitly. Offered only when
       that status action is actually available for this row: the account is
       active, it is not the signed-in user, its record is current and it has
       the fields the status update needs (the same guard as actions()). */
    const deactivateInstead = rowAction?.type === 'delete' && rowAction.row.is_active === true
        && !actionUnavailable && !actionChanged && !listQ.refreshError && !showingPrevious
        && userKey(actor) !== userKey(rowAction.row)
        && !Object.keys(validateUserForm(userForm(rowAction.row), { actor, current: rowAction.row, branches, rosterReady })).length
        ? { label: 'Deactivate instead', onClick: () => { directory.update({ actionFailure: '' }); setRowAction({ ...rowAction, type: 'status' }); } }
        : null;
    const creatableRoleNames = userRoleOptions(actor).map((option) => option.label).join(', ');
    return <PageContainer className="org-report-page org-users-page">
        {createOnly && <SectionCard id="org-users-create" title="Add a user" sub="New login accounts for the showrooms you are assigned to">
            <p className="org-report-note">You can add {creatableRoleNames ? `these roles: ${creatableRoleNames}.` : 'accounts below your own role.'} Each new account is given only the showrooms you are assigned to, and the server checks both before it is created.</p>
            <p className="org-report-note">The full user directory, and any change or removal of an existing account, stay with an administrator.</p>
            {/* Never blank and never a zero: the roster is either listed, stated as
                empty, or reported as not loaded — with a way to retry. */}
            {rosterReady && branches.length > 0 && <p className="org-report-note">Your showrooms: {branchOptions.map((option) => option.label).join(', ')}.</p>}
            {rosterReady && branches.length === 0 && <p className="org-report-notice" role="status">No showroom is assigned to your account, so no account can be created. Ask an administrator to assign your showrooms.</p>}
            {!rosterReady && <div className="org-report-notice" role="status">{rosterQ.loading ? 'Loading your showroom list.' : 'Your showroom list could not be loaded, so no account can be added yet.'}<AppButton variant="secondary" loading={rosterQ.isFetching} disabled={busy} onClick={rosterQ.refetch}>Refresh showrooms</AppButton></div>}
            <div className="org-users-form-actions">
                <AppButton ref={addRef} variant="primary" icon={<IconPlus size={13} />} disabled={busy || !rosterReady || !branches.length} onClick={() => openForm()}>Add user</AppButton>
            </div>
        </SectionCard>}
        {!createOnly && <>
        <AppFilterBar className="org-users-filters" onApply={apply} onReset={() => applyFilters(EMPTY_FILTERS)} applyLabel="Apply user filters" activeFilters={activeFilters}
            actions={<><AppButton className="org-users-apply" variant="secondary" onClick={apply} disabled={busy}>Apply user filters</AppButton>
                <AppButton variant="secondary" icon={<IconRefresh size={13} />} loading={listQ.isFetching || rosterQ.isFetching} disabled={busy} onClick={() => { listQ.refetch(); rosterQ.refetch(); }}>Refresh</AppButton>
                <AppButton variant="secondary" icon={<IconUpload size={13} />} disabled={busy} onClick={() => setBulkOpen(true)}>Bulk upload</AppButton>
                <AppButton variant="secondary" icon={<IconDownload size={13} />} loading={operation === 'export'} disabled={busy} onClick={onExport}>Export filtered</AppButton>
                <AppButton ref={addRef} variant="primary" icon={<IconPlus size={13} />} disabled={busy} onClick={() => openForm()}>Add user</AppButton></>}>
            <AppSearchBar label="Search users" value={filterDraft.q} disabled={busy} onChange={(q) => { if (directory.read().operation) return; setFilterDraft((current) => ({ ...current, q })); if (!q && (filters.q || page !== 1)) { clearDraftRef.current = { ...filterDraft, q: '' }; applyFilters({ ...filters, q: '' }); } }} placeholder="Name, email or employee code" onSubmit={apply} />
            <AppDropdown label="Status filter" multiple value={filterDraft.is_active} options={USER_STATUS_OPTIONS} disabled={busy} onChange={(is_active) => setFilterDraft((current) => ({ ...current, is_active }))} placeholder="All statuses" />
            <AppDropdown label="Showroom filter" multiple value={filterDraft.branch_id} options={[...filterDraft.branch_id.filter((id) => !branchOptions.some((option) => option.value === id)).map((id) => ({ value: id, label: `Showroom ${id} · outside current roster`, disabled: true })), ...branchOptions]} disabled={busy || !rosterReady} onChange={(branch_id) => setFilterDraft((current) => ({ ...current, branch_id }))} placeholder="All showrooms" />
        </AppFilterBar>
        {signature(filterDraft) !== signature(filters) && <p className="org-report-note" role="status">Filters changed. Apply user filters to update the list.</p>}
        {showingPrevious && <p className="org-report-notice" role="status">Loading the requested filters. Previously loaded users remain visible.</p>}
        {listQ.backgroundError && <p className="org-report-notice" role="status">Refresh failed. Previously loaded users remain visible; use Refresh to retry.</p>}
        {rosterQ.refreshError && <div className="org-report-notice" role="status">Showroom roster could not be refreshed. Existing assignments remain visible.<AppButton variant="secondary" loading={rosterQ.isFetching} disabled={busy} onClick={rosterQ.refetch}>Refresh showrooms</AppButton></div>}
        {listFailure && <p className="org-report-error" ref={exportFailureRef} tabIndex={-1} role="alert">{listFailure}</p>}
        {adminCreated && actor?.role === 'super_admin' && <p className="org-report-notice" role="status">Admin account added. It appears in the separate <Link className="org-report-link" to="/org/admins">Admins directory</Link>.</p>}
        <SectionCard id="org-users-list" title="Users" sub={data ? `${orgCount(pagination?.total)} matching employee login accounts` : 'Employee login account directory'}>
            <AppDataTable caption="User directory" rows={rows} loading={listQ.loading && !listQ.error} refreshing={listQ.isFetching && Boolean(data)} error={listQ.error} onRetry={listQ.refetch}
                columns={[{ key: 'full_name', label: 'User', render: (row) => <span className="org-users-identity"><strong title={row.full_name}>{row.full_name || 'Not recorded'}</strong><span>{row.emp_code || 'Code not recorded'}</span></span> },
                    { key: 'email', label: 'Email', render: (row) => row.email || 'Not recorded' }, { key: 'role', label: 'Role', render: (row) => userRole(row.role) },
                    { key: 'branch_ids', label: 'Showroom access', render: (row) => <span title={userAssignments(row).map((branch) => branch.label).join(', ')}>{assignmentText(row)}</span> }, { key: 'is_active', label: 'Status', render: (row) => userStatus(row.is_active) }]}
                actions={actions} getRowId={userKey} mobileCard={(row) => <MobileDataCard title={row.full_name || 'Not recorded'} meta={row.emp_code || 'Code not recorded'} fields={[
                    { label: 'Email', value: row.email || 'Not recorded' }, { label: 'Role', value: userRole(row.role) }, { label: 'Showrooms', value: assignmentText(row) }, { label: 'Status', value: userStatus(row.is_active) },
                ]} />}
                expanded={expanded} onExpandedChange={setExpanded} expandLabel={(row) => `${row.full_name || 'user'} access`} renderExpandedRow={(row) => <dl className="org-users-details"><div><dt>Showroom assignments, in recorded order</dt><dd>{userAssignments(row).length ? userAssignments(row).map((branch) => <p key={branch.id}>{branch.label}</p>) : 'Not assigned'}</dd></div><div><dt>Recorded primary showroom</dt><dd>{row.branch_id ? userAssignments(row).find((branch) => branch.id === String(row.branch_id))?.label || `Showroom ${row.branch_id} · details unavailable` : 'Not assigned'}</dd></div></dl>}
                emptyTitle={activeFilters.length ? 'No users match these filters' : 'No users yet'} emptyMessage="Change the filters or add an employee login account. Admin accounts appear in Admins."
                pagination={{ page: pagination?.page || page, pageCount: pagination?.pages ?? 0, totalRecords: pagination?.total ?? 0, onChange: setPage, loading: listQ.isFetching || busy }} />
        </SectionCard>
        </>}
        <FormDrawer open={drawer.open} title={drawer.editing ? 'Edit user' : 'Add user'} sub="Choose the account role and showroom access. Passwords are never kept in navigation drafts."
            onClose={discard} isDirty={dirty} busy={busy} initialFocusRef={nameRef} fallbackFocusRef={addRef}
            discardTitle="Discard user changes?" discardMessage="Your unsaved account changes will be discarded." discardConfirmLabel="Discard changes" discardCancelLabel="Keep editing"
            footer={({ requestClose }) => <div className="org-users-form-actions"><AppButton variant="secondary" disabled={busy} onClick={requestClose}>Cancel</AppButton><AppButton loading={operation === 'save'} disabled={busy || serverChanged || serverUnavailable || Boolean(drawer.editing && (listQ.isFetching || listQ.refreshError))} onClick={onSubmit}>{drawer.editing ? 'Save changes' : 'Add user'}</AppButton></div>}>
            <form onSubmit={onSubmit} className="org-users-form" noValidate>
                {dirty && <p className="org-report-note">Unsaved account details retained in this session. Password fields must be re-entered after navigation.</p>}
                {serverUnavailable && <p className="org-report-notice" role="status">This user is no longer in the current results. Close this form and locate the latest record before saving.</p>}
                {serverChanged && <div className="org-report-notice" role="status"><p>This user changed after editing began. Review the latest record before saving.</p><AppButton variant="secondary" disabled={busy} onClick={() => requestLoadLatest(observed)}>Load latest user</AppButton></div>}
                {drawer.editing && listQ.refreshError && <div className="org-report-notice" role="status">Refresh the directory before saving these changes.<AppButton variant="secondary" disabled={busy} loading={listQ.isFetching} onClick={listQ.refetch}>Refresh directory</AppButton></div>}
                <AppInput ref={nameRef} id="org-users-full_name" label="Name" required value={form.full_name} disabled={busy} onChange={(value) => updateField('full_name', value)} error={fieldError('full_name')} autoComplete="name" />
                <AppInput id="org-users-email" label="Email" required type="email" value={form.email} disabled={busy} onChange={(value) => updateField('email', value)} error={fieldError('email')} autoComplete="off" />
                <AppDropdown id="org-users-role" label="Role" required value={form.role} disabled={busy || Boolean(drawer.editing && userKey(actor) === userKey(drawer.editing))} options={userRoleOptions(actor, drawer.editing)} allowClear={false} onChange={changeRole} error={fieldError('role')} />
                {isEmployeeRole(form.role) && <>
                    <AppInput id="org-users-emp_code" label="Employee code" required value={form.emp_code} disabled={busy} onChange={(value) => updateField('emp_code', value)} error={fieldError('emp_code')} autoComplete="off" />
                    {(!rosterReady || !branches.length) && <div className="org-report-notice" role="status">{rosterQ.loading ? 'Loading the active showroom roster.' : 'Active showroom choices are unavailable. Existing assignments can remain unchanged.'}<AppButton variant="secondary" disabled={busy} loading={rosterQ.isFetching} onClick={rosterQ.refetch}>Refresh assignment choices</AppButton></div>}
                    <AppDropdown id="org-users-branch_ids" label={allowsMultiBranch(form.role) ? 'Showroom access (multiple)' : 'Showroom access'} required multiple={allowsMultiBranch(form.role)} value={allowsMultiBranch(form.role) ? form.branch_ids : form.branch_ids[0] || ''} disabled={busy || !rosterReady} options={assignmentOptions} onChange={(value) => updateField('branch_ids', allowsMultiBranch(form.role) ? value.map(String) : value ? [String(value)] : [])} error={fieldError('branch_ids')} />
                    {!allowsMultiBranch(form.role) && form.branch_ids.length > 1 && <p className="org-report-note">This account has {form.branch_ids.length} recorded assignments. They remain unchanged unless you choose a different showroom or role.</p>}
                    {historicalAssignments.filter((assigned) => form.branch_ids.includes(assigned.id)).map((assigned) => <div className="org-users-historical" key={assigned.id}><p className="org-report-note">{assigned.label} · {rosterReady ? 'outside active roster, retained.' : 'current assignment; roster status unavailable.'}</p><AppButton variant="secondary" disabled={busy} onClick={() => updateField('branch_ids', form.branch_ids.filter((id) => id !== assigned.id))} aria-label={`Remove existing assignment ${assigned.id}`}>Remove assignment</AppButton></div>)}
                    {removedAssignments.length > 0 && <p className="org-report-notice" role="status">Saving will remove these recorded assignments: {removedAssignments.map((id) => userAssignments(drawer.editing).find((branch) => branch.id === id)?.label || id).join(', ')}.</p>}
                </>}
                {!isEmployeeRole(form.role) && <p className="org-report-note">Admin accounts have no showroom assignment or employee code and appear in the Admins directory.</p>}
                {passwordReentry && <div className="org-report-notice" role="status">Password fields were not restored. Re-enter them before saving.{drawer.editing && <AppButton variant="secondary" disabled={busy} onClick={() => { if (directory.update({ passwordReentry: false })) setCredentials({ password: '', password2: '' }); }}>Skip password change</AppButton>}</div>}
                <AppInput id="org-users-password" label={drawer.editing ? 'New password (optional)' : 'Password'} required={!drawer.editing || passwordReentry} type="password" value={form.password} disabled={busy} onChange={(value) => updateField('password', value)} error={fieldError('password')} hint="At least 8 characters with uppercase, lowercase and a number." autoComplete="new-password" />
                <AppInput id="org-users-password2" label="Confirm password" required={!drawer.editing || Boolean(form.password) || passwordReentry} type="password" value={form.password2} disabled={busy} onChange={(value) => updateField('password2', value)} error={fieldError('password2')} autoComplete="new-password" />
                {drawer.editing && <AppDropdown id="org-users-is_active" label="Status" value={form.is_active} disabled={busy || userKey(actor) === userKey(drawer.editing)} options={statusOptions} allowClear={false} placeholder="Not recorded · unchanged" onChange={(value) => updateField('is_active', value)} />}
                {drawer.editing && <p className="org-report-note">Inactive accounts cannot sign in. Unrecorded status stays unchanged unless you select a status.</p>}
                {formFailure && <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p>}
            </form>
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
                changed this record and when, from audit.entity_change_events. The panel
                repeats this screen's admin scope itself, so it can only ever narrow it.
                Since the sixteenth batch (22-Sep-2026) this route also admits the three
                showroom rungs, so the panel is withheld from them EXPLICITLY, not merely
                because they have no record to edit: GET /org/history is admin-only. */}
            {!createOnly && drawer.editing && <EntityHistoryPanel entityType={drawer.editing.account_type === 'admin' ? 'admin' : 'employee'} entityId={drawer.editing.id} recordLabel="this account" />}
        </FormDrawer>
        {/* Row actions and the bulk importer belong to the directory half: a
            create-only role never reaches a row, and the server refuses both
            regardless (allowUserAccountMutation and `allow` are unchanged). */}
        {!createOnly && <>
        <ConfirmDialog open={Boolean(loadLatestConfirm)} title="Discard user changes?" message="Your unsaved account changes will be discarded." confirmLabel="Discard changes" cancelLabel="Keep editing"
            onCancel={() => setLoadLatestConfirm(null)} onConfirm={() => { const action = loadLatestConfirm?.action; setLoadLatestConfirm(null); action?.(); }} />
        <ConfirmDialog open={Boolean(rowAction)} busy={busy || Boolean(rowAction && listQ.isFetching)} tone={!actionChanged && !actionUnavailable && (rowAction?.type === 'delete' || rowAction?.row.is_active) ? 'danger' : 'primary'}
            title={rowAction?.type === 'delete' ? 'Delete user?' : rowAction?.row.is_active ? 'Deactivate user?' : 'Activate user?'}
            confirmLabel={actionUnavailable ? 'Return to list' : actionChanged ? 'Review latest' : listQ.refreshError ? 'Refresh directory' : rowAction?.type === 'delete' ? 'Delete' : rowAction?.row.is_active ? 'Deactivate' : 'Activate'} fallbackFocusRef={addRef}
            message={<>{rowAction && `“${rowAction.row.full_name}” (${rowAction.row.emp_code || rowAction.row.email}) ${rowAction.type === 'delete' ? 'will be permanently deleted. An account with sign-in or business history cannot be deleted; deactivate it instead to keep that history.' : rowAction.row.is_active ? 'will become inactive and can no longer sign in.' : 'will become active and can sign in with its assigned role and showroom access.'}`}
                {actionUnavailable && <span className="org-users-action-error" role="status">This user is no longer in the current results. Locate its latest record before continuing.</span>}
                {actionChanged && <span className="org-users-action-error" role="status">This record changed. Review the latest row before continuing.</span>}
                {listQ.refreshError && <span className="org-users-action-error" role="status">The directory refresh failed. Refresh it before confirming this change.</span>}
                {actionFailure && <span className="org-users-action-error" role="alert">{actionFailure}</span>}</>}
            onCancel={() => setRowAction(null)} onConfirm={onRowAction} secondaryAction={deactivateInstead} />
        <BulkUploadDialog open={bulkOpen} title="Bulk Upload - Users" templateNote="Branch Code must match the active showroom roster. Imports create active User-role accounts. Passwords in this importer require at least 8 characters. Staff-owned employee codes and existing email addresses are skipped; review all reported row errors."
            acceptedColumns={['Employee Code', 'Branch Code', 'Name', 'Email', 'Password']} maxFileBytes={8 * 1024 * 1024}
            uploadState={{ pending: operation === 'upload', result: directory.state.uploadResult, failure: directory.state.uploadFailure }}
            onUploadReset={() => directory.update({ uploadResult: null, uploadFailure: '' })}
            onClose={() => directory.update({ bulkOpen: false, uploadResult: null, uploadFailure: '' })} onDownloadTemplate={orgApi.usersTemplate} onUpload={onBulkUpload} />
        </>}
    </PageContainer>;
}
export default UsersList;
