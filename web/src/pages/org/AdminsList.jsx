import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { orgApi } from '../../api/org.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { AppButton, AppDropdown, AppInput, AppSearchBar, AppFilterBar, AppDataTable, MobileDataCard, PageContainer, SectionCard } from '../../components/shared/index.js';
import { IconPlus, IconDownload, IconEdit, IconTrash, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount } from './orgReportModel.js';
import { ADMIN_ROLE_OPTIONS, USER_STATUS_OPTIONS, userRole, userStatus, userKey, userBranchIds, userDraftForm, userDraftContext, userRecordFingerprint, sanitizeUserDirectoryDraft, safeAccountFailure } from './userModel.js';
import { adminForm, emptyAdminDirectoryDraft, validateAdminForm, adminPayload, adminDate, adminFilters, adminFilterParams } from './adminModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';
import '../../styles/org-pages.css';

const positivePage = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
const signature = value => JSON.stringify(value);
const EMPTY_FILTERS = { q: '', role: [], is_active: [] };
export const AdminsList = () => {
    const { user } = useAuth();
    const actorKey = `${userKey(user)}:${user?.role}:${userBranchIds(user).sort().join(',')}`;
    return <AdminDirectory key={actorKey} actor={user} actorKey={actorKey} />;
};
function AdminDirectory({ actor, actorKey }) {
    usePageHeaderSet({ label: 'Organisation', title: 'Admins', tag: 'Admin and Super Admin accounts. Showroom employee accounts appear in Users.' });
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => adminFilters(params), [params]);
    const [filterDraft, setFilterDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const page = positivePage(params.get('page'));
    const directory = useOrgDirectoryDraft(actorKey, 'admins', emptyAdminDirectoryDraft, sanitizeUserDirectoryDraft);
    const { drawer, attempted, formFailure, listFailure, rowAction, actionFailure, operation, dirty } = directory.state;
    const [credentials, setCredentials] = useState({ password: '', password2: '' });
    const form = { ...directory.state.form, ...credentials };
    const passwordReentry = directory.state.passwordReentry && !credentials.password && !credentials.password2;
    const busy = Boolean(operation);
    const [loadLatestConfirm, setLoadLatestConfirm] = useState(null);
    const [expanded, setExpanded] = useState(new Set());
    const nameRef = useRef(null); const addRef = useRef(null); const failureRef = useRef(null); const exportFailureRef = useRef(null);
    const listQ = useApiQuery(['org', 'admins', actorKey, { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
        async () => ({ ...(await orgApi.adminsList({ ...filters, page, perPage: PAGINATION_PAGE_SIZE })), applied: filters }),
        { placeholderData: previous => previous, refetchOnMount: 'always' });
    const data = listQ.data; const rows = data?.data || []; const pagination = data?.pagination;
    const showingPrevious = data?.applied && signature(data.applied) !== signature(filters);
    const observed = drawer.editing && rows.find(row => userKey(row) === userKey(drawer.editing));
    const unavailable = Boolean(drawer.editing && data && !listQ.isFetching && !showingPrevious && !observed);
    const changed = Boolean(observed && userRecordFingerprint(observed) !== userRecordFingerprint(drawer.editing));
    const actionObserved = rowAction && rows.find(row => userKey(row) === userKey(rowAction.row));
    const actionUnavailable = Boolean(rowAction && data && !listQ.isFetching && !showingPrevious && !actionObserved);
    const actionChanged = Boolean(actionObserved && userRecordFingerprint(actionObserved) !== userRecordFingerprint(rowAction.row));
    const isSelf = row => userKey(actor) === userKey(row);
    const validationContext = { actor, current: drawer.editing, passwordReentry };
    const errors = validateAdminForm(form, validationContext);
    const setPage = useCallback(next => { if (!directory.read().operation) setParams(adminFilterParams(params, filters, positivePage(next)), { replace: true }); }, [params, filters, setParams, directory.read]);
    useEffect(() => { setFilterDraft(clearDraftRef.current || filters); clearDraftRef.current = null; }, [filters]);
    useEffect(() => { if (formFailure && !busy) failureRef.current?.focus(); }, [formFailure, busy]);
    useEffect(() => { if (listFailure && !busy) exportFailureRef.current?.focus(); }, [listFailure, busy]);
    useEffect(() => { if (data && !listQ.isFetching && !showingPrevious && page > positivePage(pagination?.pages)) setPage(positivePage(pagination?.pages)); }, [data, listQ.isFetching, showingPrevious, page, pagination?.pages, setPage]);
    const invalidate = () => { for (const key of ['admins', 'users', 'dashboard']) queryClient.invalidateQueries({ queryKey: ['org', key] }); };
    const applyFilters = next => { if (!directory.read().operation) setParams(adminFilterParams(params, next), { replace: true }); };
    const apply = () => { if (directory.read().operation) return false; applyFilters(filterDraft); return true; };
    const discard = () => { if (directory.reset()) setCredentials({ password: '', password2: '' }); };
    /* The close path (Cancel, Escape, scrim, close button) is FormDrawer's own isDirty guard.
       Only "Load latest" keeps a page-level prompt: it discards and then reopens the form on
       the latest record, a follow-up action FormDrawer's guard cannot express. */
    const requestLoadLatest = row => { if (directory.read().operation) return; if (dirty) setLoadLatestConfirm({ action: () => openForm(row) }); else openForm(row); };
    const openForm = (row = null) => {
        if (directory.read().operation) return;
        const value = userDraftForm(adminForm(row));
        directory.update({ drawer: { open: true, editing: userDraftContext(row) }, form: value, baseline: value, passwordReentry: false, attempted: false, formFailure: '' });
        setCredentials({ password: '', password2: '' });
    };
    const updateField = (key, value) => {
        if (directory.read().operation) return;
        if (key === 'password' || key === 'password2') {
            setCredentials(current => ({ ...current, [key]: value })); directory.update({ passwordReentry: true });
        } else directory.update(current => ({ form: { ...current.form, [key]: value } }));
    };
    const onSubmit = async event => {
        event?.preventDefault();
        if (directory.read().operation || changed || unavailable || (drawer.editing && (listQ.isFetching || listQ.refreshError))) return;
        directory.update({ attempted: true });
        const invalid = Object.keys(validateAdminForm(form, validationContext));
        if (invalid.length) { requestAnimationFrame(() => document.getElementById(`org-admins-${invalid[0]}`)?.focus()); return; }
        directory.update({ formFailure: '' });
        const ticket = directory.begin('save', { kind: drawer.editing ? 'update' : 'create', target: drawer.editing });
        if (!ticket) return;
        try {
            if (drawer.editing) await orgApi.adminUpdate(drawer.editing.id, adminPayload(form, drawer.editing));
            else await orgApi.adminCreate(adminPayload(form));
            if (!directory.current(ticket)) return;
            invalidate();
            if (directory.visible()) { toast.success(drawer.editing ? 'Admin updated.' : 'Admin added.'); setCredentials({ password: '', password2: '' }); }
            directory.reset(ticket);
        } catch (error) { directory.update({ formFailure: safeAccountFailure(error, 'Save failed. Your changes are retained.') }, ticket); }
        finally { directory.finish(ticket); }
    };
    const openAction = (type, row) => directory.update({ rowAction: { type, row }, actionFailure: '' });
    const onRowAction = async () => {
        if (!rowAction || directory.read().operation || isSelf(rowAction.row)) return;
        if (actionUnavailable) { directory.update({ rowAction: null }); return; }
        if (actionChanged) { directory.update({ rowAction: null }); openForm(actionObserved); return; }
        if (listQ.refreshError) { await listQ.refetch(); return; }
        if (listQ.isFetching || showingPrevious) return;
        directory.update({ actionFailure: '' });
        const ticket = directory.begin(rowAction.type, { kind: 'update', target: rowAction.row });
        if (!ticket) return;
        try {
            if (rowAction.type === 'delete') await orgApi.adminDelete(rowAction.row.id);
            else await orgApi.adminUpdate(rowAction.row.id, { ...adminPayload(adminForm(rowAction.row), rowAction.row), is_active: !rowAction.row.is_active });
            if (!directory.current(ticket)) return;
            if (directory.visible()) toast.success(rowAction.type === 'delete' ? 'Admin deleted.' : rowAction.row.is_active ? 'Admin marked inactive.' : 'Admin marked active.');
            directory.update({ rowAction: null }, ticket); invalidate();
        } catch (error) { directory.update({ actionFailure: safeAccountFailure(error, 'The change could not be saved. Try again.') }, ticket); }
        finally { directory.finish(ticket); }
    };
    const onExport = async () => {
        directory.update({ listFailure: '' }); const ticket = directory.begin('export'); if (!ticket) return;
        try {
            const result = await fetchAllPages(async args => { const response = await orgApi.adminsList(args); return { rows: response.data, pagination: response.pagination }; }, filters, { perPage: PAGINATION_PAGE_SIZE });
            if (!directory.current(ticket)) return;
            /* SEC-19: the file states what it is and which filters made it. */
            const meta = {
                report: 'Admin accounts',
                scope: 'All admin accounts',
                filters: [
                    ['Search', filters.q?.trim() || 'None'],
                    ['Role', filters.role.length ? filters.role.map(userRole).join(', ') : 'All roles'],
                    ['Status', filters.is_active.length ? filters.is_active.map((value) => userStatus(value === 'true')).join(', ') : 'All statuses'],
                ],
                dateBasis: 'Not date-filtered; sign-in and created times as recorded',
                coverage: 'Every record matching the filters, all pages, when the file was made',
            };
            downloadCsv(`admins-${businessToday()}.csv`, toReportCsv(meta, result.rows, [
                { key: 'full_name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'role', label: 'Role' },
                { key: 'is_active', label: 'Active', format: value => value === true ? true : value === false ? false : '' },
                { key: 'last_login_at', label: 'Last Sign-in', format: value => value || '' }, { key: 'created_at', label: 'Created', format: value => value || '' },
            ]));
            if (directory.visible()) toast.success(`Exported ${orgFullCount(result.total)} admin records.`);
        } catch (error) { directory.update({ listFailure: 'Export failed. No partial file was downloaded.' }, ticket); }
        finally { directory.finish(ticket); }
    };
    const activeFilters = [
        ...(filters.q ? [{ key: 'q', label: 'Admin search applied', onRemove: () => applyFilters({ ...filters, q: '' }) }] : []),
        ...filters.role.map(value => ({ key: `role:${value}`, label: userRole(value), onRemove: () => applyFilters({ ...filters, role: filters.role.filter(item => item !== value) }) })),
        ...filters.is_active.map(value => ({ key: `status:${value}`, label: userStatus(value === 'true'), onRemove: () => applyFilters({ ...filters, is_active: filters.is_active.filter(item => item !== value) }) })),
    ];
    /* U151 (CLEANUP-R1-G8-FU2): the same "Deactivate instead" control the
       Users directory offers. It only retargets this dialog at the status
       action, so the deactivation is still confirmed; it is offered only when
       that action is available for this admin (active, not the signed-in
       account, current record, required fields present — the actions() guard). */
    const deactivateInstead = rowAction?.type === 'delete' && rowAction.row.is_active === true
        && !actionUnavailable && !actionChanged && !listQ.refreshError && !showingPrevious
        && !isSelf(rowAction.row)
        && !Object.keys(validateAdminForm(adminForm(rowAction.row), { actor, current: rowAction.row })).length
        ? { label: 'Deactivate instead', onClick: () => directory.update({ rowAction: { ...rowAction, type: 'status' }, actionFailure: '' }) }
        : null;
    const actions = row => {
        const known = typeof row.is_active === 'boolean';
        const valid = !Object.keys(validateAdminForm(adminForm(row), { actor, current: row })).length;
        return <><AppButton variant="secondary" size="sm" icon={<IconEdit size={13} />} disabled={busy || showingPrevious} onClick={() => openForm(row)} aria-label={`Edit ${row.full_name || 'admin'}`}>Edit</AppButton>
            <AppButton variant="secondary" size="sm" disabled={busy || showingPrevious || isSelf(row) || !known || !valid} onClick={() => openAction('status', row)} aria-label={`${row.is_active ? 'Deactivate' : 'Activate'} ${row.full_name || 'admin'}`} title={isSelf(row) ? 'You cannot deactivate your own account.' : !known || !valid ? 'Edit this record to review missing status or required fields first.' : undefined}>{row.is_active ? 'Deactivate' : 'Activate'}</AppButton>
            <AppButton variant="danger" size="sm" icon={<IconTrash size={13} />} disabled={busy || showingPrevious || isSelf(row)} onClick={() => openAction('delete', row)} aria-label={`Delete ${row.full_name || 'admin'}`} title={isSelf(row) ? 'You cannot delete your own account.' : undefined}>Delete</AppButton></>;
    };
    return <PageContainer className="org-report-page org-admins-page">
        <AppFilterBar className="org-admins-filters" onApply={apply} onReset={() => applyFilters(EMPTY_FILTERS)} applyLabel="Apply admin filters" activeFilters={activeFilters}
            actions={<><AppButton className="org-admins-apply" variant="secondary" disabled={busy} onClick={apply}>Apply admin filters</AppButton>
                <AppButton variant="secondary" icon={<IconRefresh size={13} />} loading={listQ.isFetching} disabled={busy} onClick={listQ.refetch}>Refresh</AppButton>
                <AppButton variant="secondary" icon={<IconDownload size={13} />} loading={operation === 'export'} disabled={busy} onClick={onExport}>Export filtered</AppButton>
                <AppButton ref={addRef} icon={<IconPlus size={13} />} disabled={busy} onClick={() => openForm()}>Add admin</AppButton></>}>
            <AppSearchBar label="Search admins" value={filterDraft.q} disabled={busy} onSubmit={apply} placeholder="Name or email" onChange={q => { if (directory.read().operation) return; setFilterDraft(current => ({ ...current, q })); if (!q && (filters.q || page !== 1)) { clearDraftRef.current = { ...filterDraft, q: '' }; applyFilters({ ...filters, q: '' }); } }} />
            <AppDropdown label="Role filter" multiple value={filterDraft.role} options={ADMIN_ROLE_OPTIONS} disabled={busy} onChange={role => setFilterDraft(current => ({ ...current, role }))} placeholder="All admin roles" />
            <AppDropdown label="Status filter" multiple value={filterDraft.is_active} options={USER_STATUS_OPTIONS} disabled={busy} onChange={is_active => setFilterDraft(current => ({ ...current, is_active }))} placeholder="All statuses" />
        </AppFilterBar>
        {signature(filterDraft) !== signature(filters) && <p className="org-report-note" role="status">Filters changed. Apply admin filters to update the list.</p>}
        {showingPrevious && <p className="org-report-notice" role="status">Loading the requested filters. Previously loaded admins remain visible.</p>}
        {listQ.backgroundError && <p className="org-report-notice" role="status">Refresh failed. Previously loaded admins remain visible; use Refresh to retry.</p>}
        {listFailure && <p ref={exportFailureRef} tabIndex={-1} role="alert" className="org-report-error">{listFailure}</p>}
        <SectionCard id="org-admins-list" title="Admins" sub={data ? `${orgCount(pagination?.total)} matching Admin and Super Admin accounts` : 'Administrative account directory'}>
            <AppDataTable caption="Admin directory" rows={rows} loading={listQ.loading && !listQ.error} refreshing={listQ.isFetching && Boolean(data)} error={listQ.error} onRetry={listQ.refetch}
                columns={[{ key: 'full_name', label: 'Admin', render: row => <span className="org-admins-identity"><strong title={row.full_name}>{row.full_name || 'Not recorded'}</strong>{isSelf(row) && <span>Your account</span>}</span> },
                    { key: 'email', label: 'Email', render: row => row.email || 'Not recorded' }, { key: 'role', label: 'Role', render: row => userRole(row.role) },
                    { key: 'last_login_at', label: 'Last sign-in', render: row => adminDate(row.last_login_at) }, { key: 'is_active', label: 'Status', render: row => userStatus(row.is_active) }]}
                getRowId={userKey} actions={actions} mobileCard={row => <MobileDataCard title={row.full_name || 'Not recorded'} meta={isSelf(row) ? 'Your account' : userRole(row.role)} fields={[
                    { label: 'Email', value: row.email || 'Not recorded' }, { label: 'Role', value: userRole(row.role) }, { label: 'Last sign-in', value: adminDate(row.last_login_at) }, { label: 'Status', value: userStatus(row.is_active) },
                ]} />}
                expanded={expanded} onExpandedChange={setExpanded} expandLabel={row => `${row.full_name || 'admin'} details`} renderExpandedRow={row => <dl className="org-admins-details"><div><dt>Created</dt><dd>{adminDate(row.created_at)}</dd></div><div><dt>Last sign-in</dt><dd>{adminDate(row.last_login_at)}</dd></div><div><dt>Account access</dt><dd>{userRole(row.role)} · No showroom assignment</dd></div></dl>}
                emptyTitle={activeFilters.length ? 'No admins match these filters' : 'No admins yet'} emptyMessage="Change the filters or add an Admin account. Employee accounts appear in Users."
                pagination={{ page: pagination?.page || page, pageCount: pagination?.pages ?? 0, totalRecords: pagination?.total ?? 0, onChange: setPage, loading: listQ.isFetching || busy }} />
        </SectionCard>
        <FormDrawer open={drawer.open} title={drawer.editing ? 'Edit admin' : 'Add admin'} sub="Admin accounts have no showroom assignment. Passwords are never kept in navigation drafts."
            busy={busy} isDirty={dirty} initialFocusRef={nameRef} fallbackFocusRef={addRef} onClose={discard}
            discardTitle="Discard admin changes?" discardMessage="Your unsaved account changes will be discarded." discardConfirmLabel="Discard changes" discardCancelLabel="Keep editing"
            footer={({ requestClose }) => <div className="org-admins-form-actions"><AppButton variant="secondary" disabled={busy} onClick={requestClose}>Cancel</AppButton><AppButton loading={operation === 'save'} disabled={busy || changed || unavailable || Boolean(drawer.editing && (listQ.isFetching || listQ.refreshError))} onClick={onSubmit}>{drawer.editing ? 'Save changes' : 'Add admin'}</AppButton></div>}>
            <form className="org-admins-form" onSubmit={onSubmit} noValidate>
                {dirty && <p className="org-report-note">Unsaved account details retained in this session. Password fields must be re-entered after navigation.</p>}
                {unavailable && <p className="org-report-notice" role="status">This admin is no longer in the current results. Close this form and locate the latest record before saving.</p>}
                {changed && <div className="org-report-notice" role="status"><p>This admin changed after editing began. Review the latest record before saving.</p><AppButton variant="secondary" disabled={busy} onClick={() => requestLoadLatest(observed)}>Load latest admin</AppButton></div>}
                {drawer.editing && listQ.refreshError && <div className="org-report-notice" role="status">Refresh the directory before saving these changes.<AppButton variant="secondary" disabled={busy} loading={listQ.isFetching} onClick={listQ.refetch}>Refresh directory</AppButton></div>}
                <AppInput ref={nameRef} id="org-admins-full_name" label="Name" required value={form.full_name} disabled={busy} onChange={value => updateField('full_name', value)} error={attempted ? errors.full_name : undefined} autoComplete="name" />
                <AppInput id="org-admins-email" label="Email" required type="email" value={form.email} disabled={busy} onChange={value => updateField('email', value)} error={attempted ? errors.email : undefined} autoComplete="off" />
                <AppDropdown id="org-admins-role" label="Role" required value={form.role} disabled={busy || Boolean(drawer.editing && isSelf(drawer.editing))} options={ADMIN_ROLE_OPTIONS} allowClear={false} onChange={value => updateField('role', value)} error={attempted ? errors.role : undefined} />
                {drawer.editing && isSelf(drawer.editing) && <p className="org-report-note">You can update your own details and password. Your role and active status cannot be changed here.</p>}
                {passwordReentry && <div className="org-report-notice" role="status">Password fields were not restored. Re-enter them before saving.{drawer.editing && <AppButton variant="secondary" disabled={busy} onClick={() => { if (directory.update({ passwordReentry: false })) setCredentials({ password: '', password2: '' }); }}>Skip password change</AppButton>}</div>}
                <AppInput id="org-admins-password" label={drawer.editing ? 'New password (optional)' : 'Password'} required={!drawer.editing || passwordReentry} type="password" value={form.password} disabled={busy} onChange={value => updateField('password', value)} error={attempted ? errors.password : undefined} hint="At least 8 characters with uppercase, lowercase and a number." autoComplete="new-password" />
                <AppInput id="org-admins-password2" label="Confirm password" required={!drawer.editing || Boolean(form.password) || passwordReentry} type="password" value={form.password2} disabled={busy} onChange={value => updateField('password2', value)} error={attempted ? errors.password2 : undefined} autoComplete="new-password" />
                {/* Owner decision (seventh batch): a password change ends every session on every device. */}
                {drawer.editing && form.password && <p className="org-report-note org-admins-password-note" role="status">{isSelf(drawer.editing)
                    ? 'Saving a new password signs you out on every device, including this one. Sign in again with the new password.'
                    : 'Saving a new password signs this admin out on every device.'}</p>}
                {drawer.editing && <AppDropdown id="org-admins-is_active" label="Status" value={form.is_active} disabled={busy || isSelf(drawer.editing)} options={form.is_active === '' ? [{ value: '', label: 'Not recorded · unchanged', disabled: true }, ...USER_STATUS_OPTIONS] : USER_STATUS_OPTIONS} allowClear={false} placeholder="Not recorded · unchanged" onChange={value => updateField('is_active', value)} />}
                {drawer.editing && <p className="org-report-note">Inactive accounts cannot sign in. Unrecorded status stays unchanged unless you select a status. At least one active Super Admin must remain.</p>}
                {formFailure && <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p>}
            </form>
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
                changed this record and when, from audit.entity_change_events. The panel
                repeats this screen's admin scope itself, so it can only ever narrow it. */}
            {drawer.editing && <EntityHistoryPanel entityType="admin" entityId={drawer.editing.id} recordLabel="this admin account" />}
        </FormDrawer>
        <ConfirmDialog open={Boolean(loadLatestConfirm)} title="Discard admin changes?" message="Your unsaved account changes will be discarded." confirmLabel="Discard changes" cancelLabel="Keep editing"
            onCancel={() => setLoadLatestConfirm(null)} onConfirm={() => { const action = loadLatestConfirm?.action; setLoadLatestConfirm(null); action?.(); }} />
        <ConfirmDialog open={Boolean(rowAction)} busy={busy || Boolean(rowAction && listQ.isFetching)} tone={!actionChanged && !actionUnavailable && (rowAction?.type === 'delete' || rowAction?.row.is_active) ? 'danger' : 'primary'} fallbackFocusRef={addRef}
            title={rowAction?.type === 'delete' ? 'Delete admin?' : rowAction?.row.is_active ? 'Deactivate admin?' : 'Activate admin?'}
            confirmLabel={actionUnavailable ? 'Return to list' : actionChanged ? 'Review latest' : listQ.refreshError ? 'Refresh directory' : rowAction?.type === 'delete' ? 'Delete' : rowAction?.row.is_active ? 'Deactivate' : 'Activate'}
            message={<>{rowAction && `“${rowAction.row.full_name}” (${rowAction.row.email}) ${rowAction.type === 'delete' ? 'will be permanently deleted. An admin with linked records cannot be deleted; deactivate it instead to keep that history.' : rowAction.row.is_active ? 'will become inactive and can no longer sign in.' : 'will become active and can sign in with its assigned admin role.'}`}
                {actionUnavailable && <span className="org-admins-action-error" role="status">This admin is no longer in the current results. Locate its latest record before continuing.</span>}
                {actionChanged && <span className="org-admins-action-error" role="status">This record changed. Review the latest row before continuing.</span>}
                {listQ.refreshError && <span className="org-admins-action-error" role="status">The directory refresh failed. Refresh it before confirming this change.</span>}
                {actionFailure && <span className="org-admins-action-error" role="alert">{actionFailure}</span>}</>}
            onCancel={() => directory.update({ rowAction: null })} onConfirm={onRowAction} secondaryAction={deactivateInstead} />
    </PageContainer>;
}
export default AdminsList;