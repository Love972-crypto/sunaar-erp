import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Link, useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';

import { IconPlus, IconUpload, IconDownload, IconEdit, IconTrash, IconRefresh } from '../../components/ui/Icons.jsx';
import { Drawer, PageHeader, Surface, Tools, Section } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { MultiSelect, SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount } from './orgReportModel.js';
import { USER_STATUS_OPTIONS, isEmployeeRole, allowsMultiBranch, userRole, userStatus, userKey, userRoleOptions, userBranchIds, userAssignments, userForm, userDraftForm, userDraftContext, userRecordFingerprint, userPayload, validateUserForm, userFilters, userFilterParams, emptyUserDirectoryDraft, sanitizeUserDirectoryDraft, safeAccountFailure, safeUserUploadResult, greeterShowroomOpen, branchIdsForRole, nextGreeterBranchIds, NO_LOGIN_ROLE, takesOtherStaffToggle } from './userModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';
import { canEditAccount, isShowroomAccountRole } from '../../utils/permissions.js';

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
  /* Owner decision, sixteenth batch (22-Sep-2026) and its follow-on the same
     day: branch_manager, manager and floor_manager may CREATE an account
     downwards inside their own showrooms, SEE the accounts of those
     showrooms, and CHANGE one they could have created — "dekh bhi paye,
     edit bhi kr paye, bs delete na kr paye".
       OPENLY CHANGED: for an hour this screen was create-only and never even
     requested GET /org/users. That is why the owner's manager saw no staff
     at all. The directory is now requested for these rungs and the server
     scopes it to their own showrooms; the export, the bulk importer, the
     user template, the change-history panel and DELETE all stay
     admin-only on the server (`allow`, requireExport('org') and
     allowUserAccountMutation on DELETE are untouched), so none of them is
     offered here. The screen is a convenience: org.controller re-checks the
     ladder, the showroom scope and the target account on every request. */

  const scoped = isShowroomAccountRole(actor);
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
  /* A showroom rung with no showroom of its own is told so, and the list is
     not requested at all: the server answers that case 403 rather than an
     empty page, because an empty table would read as "no staff exist". */
  const noShowrooms = scoped && Boolean(rosterQ.data) && branches.length === 0;
  const listQ = useApiQuery(['org', 'users', actorKey, { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
  async () => ({ ...(await orgApi.usersList({ ...filters, page, perPage: PAGINATION_PAGE_SIZE })), applied: filters }), { placeholderData: (previous) => previous, refetchOnMount: 'always', enabled: !noShowrooms });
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
  /* A credential is not an account detail. Setting a password on an EXISTING
     account hands over that person's identity and ends every session they
     hold, so it stays with an administrator — org.controller's edit guard
     refuses it for these rungs whatever this screen shows. Creating is
     different: a new account must be given its first password by whoever
     creates it. */
  const credentialsEditable = !(scoped && drawer.editing);
  const passwordPrompt = passwordReentry && credentialsEditable;
  const validationContext = { actor, current: drawer.editing, branches, rosterReady, passwordReentry: passwordPrompt };
  const errors = validateUserForm(form, validationContext);
  const branchOptions = branches.map((branch) => ({ value: String(branch.id), label: [branch.code, branch.name || branch.city].filter(Boolean).join(' · ') }));
  const historicalAssignments = userAssignments(drawer.editing).filter((assigned) => !branches.some((branch) => String(branch.id) === assigned.id));
  const assignmentOptions = [...historicalAssignments.map((assigned) => ({ value: assigned.id, label: `${assigned.label} · current assignment`, disabled: true })), ...branchOptions];
  const statusOptions = form.is_active === '' ? [{ value: '', label: 'Not recorded · unchanged', disabled: true }, ...USER_STATUS_OPTIONS] : USER_STATUS_OPTIONS;
  const setPage = useCallback((next) => {if (!directory.read().operation) setParams(userFilterParams(params, filters, positivePage(next)), { replace: true });}, [params, filters, setParams, directory.read]);
  useEffect(() => {setFilterDraft(clearDraftRef.current || filters);clearDraftRef.current = null;}, [filters]);
  useEffect(() => {if (formFailure && !busy) failureRef.current?.focus();}, [formFailure, busy]);
  useEffect(() => {if (listFailure && !busy) exportFailureRef.current?.focus();}, [listFailure, busy]);
  useEffect(() => {if (data && !listQ.isFetching && !showingPrevious && page > positivePage(pagination?.pages)) setPage(positivePage(pagination?.pages));}, [data, listQ.isFetching, showingPrevious, page, pagination?.pages, setPage]);
  const invalidate = () => {for (const key of ['users', 'admins', 'dashboard']) queryClient.invalidateQueries({ queryKey: ['org', key] });};
  const applyFilters = (next) => {if (!directory.read().operation) setParams(userFilterParams(params, next), { replace: true });};
  const apply = () => {if (directory.read().operation) return false;applyFilters(filterDraft);return true;};
  const discard = () => {if (directory.reset()) setCredentials({ password: '', password2: '' });};
  /* The close path (Cancel, Escape, scrim, close button) is FormDrawer's own isDirty guard.
     Only "Load latest" keeps a page-level prompt: it discards and then reopens the form on
     the latest record, a follow-up action FormDrawer's guard cannot express. */
  const requestLoadLatest = (row) => {if (directory.read().operation) return;if (dirty) setLoadLatestConfirm({ action: () => openForm(row) });else openForm(row);};
  const openForm = (row = null) => {
    if (directory.read().operation) return;
    const value = userDraftForm(userForm(row));
    directory.update({ drawer: { open: true, editing: userDraftContext(row) }, form: value, baseline: value, passwordReentry: false, attempted: false, formFailure: '' });
    setCredentials({ password: '', password2: '' });
  };
  const updateField = (key, value) => {
    if (directory.read().operation) return;
    if (key === 'password' || key === 'password2') {
      setCredentials((current) => ({ ...current, [key]: value }));
      directory.update({ passwordReentry: true });
    } else directory.update((current) => ({ form: { ...current.form, [key]: key === 'emp_code' ? String(value || '').toUpperCase() : value } }));
  };
  const changeRole = (role) => directory.update((current) => ({ form: { ...current.form, role, branch_ids: branchIdsForRole(role, current.form.branch_ids, branches) } }));
  useEffect(() => {
    const next = nextGreeterBranchIds(directory.read().form?.role, directory.read().form?.branch_ids, branches);
    if (next == null) return;
    directory.update((current) => {
      const cleaned = nextGreeterBranchIds(current.form.role, current.form.branch_ids, branches);
      if (cleaned == null) return {};
      return { form: { ...current.form, branch_ids: cleaned } };
    });
  }, [branches, directory]);
  const fieldError = (key) => attempted ? errors[key] : undefined;
  const onSubmit = async (event) => {
    event?.preventDefault();
    if (directory.read().operation || serverChanged || serverUnavailable || drawer.editing && (listQ.isFetching || listQ.refreshError)) return;
    setAttempted(true);
    const invalid = Object.keys(validateUserForm(form, validationContext));
    if (invalid.length) {requestAnimationFrame(() => document.getElementById(`org-users-${invalid[0]}`)?.focus());return;}
    directory.update({ formFailure: '' });
    const ticket = directory.begin('save', { kind: drawer.editing ? 'update' : 'create', target: drawer.editing });
    if (!ticket) return;
    try {
      if (drawer.editing) await orgApi.userUpdate(drawer.editing.account_type, drawer.editing.id, userPayload(form, drawer.editing));else
      await orgApi.userCreate(userPayload(form));
      if (!directory.current(ticket)) return;
      invalidate();
      if (directory.visible()) {toast.success(drawer.editing ? 'User updated.' : 'Account added.');setCredentials({ password: '', password2: '' });}
      directory.reset(ticket);
      if (!drawer.editing && !isEmployeeRole(form.role)) directory.update({ adminCreated: true });
    } catch (error) {directory.update({ formFailure: safeAccountFailure(error, 'Save failed. Your changes are retained.') }, ticket);} finally
    {directory.finish(ticket);}
  };
  const openAction = (type, row) => directory.update({ rowAction: { type, row }, actionFailure: '' });
  const onRowAction = async () => {
    if (!rowAction || directory.read().operation) return;
    if (actionUnavailable) {setRowAction(null);return;}
    if (actionChanged) {setRowAction(null);openForm(actionObserved);return;}
    if (listQ.refreshError) {await listQ.refetch();return;}
    if (listQ.isFetching || showingPrevious) return;
    directory.update({ actionFailure: '' });
    const ticket = directory.begin(rowAction.type, { kind: 'update', target: rowAction.row });
    if (!ticket) return;
    try {
      if (rowAction.type === 'delete') await orgApi.userDelete(rowAction.row.account_type, rowAction.row.id);else
      await orgApi.userUpdate(rowAction.row.account_type, rowAction.row.id, { ...userPayload(userForm(rowAction.row), rowAction.row), is_active: !rowAction.row.is_active });
      if (!directory.current(ticket)) return;
      if (directory.visible()) toast.success(rowAction.type === 'delete' ? 'User deleted.' : rowAction.row.is_active ? 'User marked inactive.' : 'User marked active.');
      directory.update({ rowAction: null }, ticket);invalidate();
    } catch (error) {directory.update({ actionFailure: safeAccountFailure(error, 'The change could not be saved. Try again.') }, ticket);} finally
    {directory.finish(ticket);}
  };
  const onBulkUpload = async (file) => {
    directory.update({ uploadResult: null, uploadFailure: '' });
    const ticket = directory.begin('upload');
    if (!ticket) throw new Error('Another action is still running. Try again when it finishes.');
    try {
      const result = safeUserUploadResult(await orgApi.usersBulk(file));
      if (!directory.current(ticket)) throw new Error('This session ended. Sign in again to review the directory.');
      directory.update({ uploadResult: result }, ticket);invalidate();return result;
    } catch (error) {
      directory.update({ uploadFailure: 'Upload failed.' }, ticket);
      throw new Error('Upload failed. Your selected file can be retried; after navigation, choose the file again.');
    } finally {directory.finish(ticket);}
  };
  const onExport = async () => {
    directory.update({ listFailure: '' });
    const ticket = directory.begin('export');
    if (!ticket) return;
    try {
      const result = await fetchAllPages(async (args) => {const response = await orgApi.usersList(args);return { rows: response.data, pagination: response.pagination };}, filters, { perPage: PAGINATION_PAGE_SIZE });
      if (!directory.current(ticket)) return;
      /* SEC-19: the file states what it is and which filters made it;
         employee and showroom codes stay text (leading zeros kept). */
      const meta = {
        report: 'User accounts',
        scope: 'All user accounts',
        filters: [
        ['Search', filters.q?.trim() || 'None'],
        ['Status', filters.is_active.length ? filters.is_active.map((value) => userStatus(value === 'true')).join(', ') : 'All statuses'],
        ['Showroom', filters.branch_id.length ?
        filters.branch_id.map((value) => branchOptions.find((option) => option.value === value)?.label || `Showroom ${value} · outside current roster`).join(', ') :
        'All showrooms']],

        dateBasis: 'Not date-filtered; sign-in and created times as recorded',
        coverage: 'Every record matching the filters, all pages, when the file was made'
      };
      downloadCsv(`users-${businessToday()}.csv`, toReportCsv(meta, result.rows, [
      { key: 'emp_code', label: 'Employee Code', text: true }, { key: 'full_name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'role', label: 'Role' },
      { key: 'branch_code', label: 'Branch', text: true }, { key: 'branch_ids', label: 'Branch Access', format: (_value, row) => assignmentText(row) },
      { key: 'is_active', label: 'Active', format: (value) => value === true ? true : value === false ? false : '' }, { key: 'last_login_at', label: 'Last Login', format: (value) => value || '' }, { key: 'created_at', label: 'Created', format: (value) => value || '' }]
      ));
      if (directory.visible()) toast.success(`Exported ${orgFullCount(result.total)} user records.`);
    } catch (error) {directory.update({ listFailure: 'Export failed. No partial file was downloaded.' }, ticket);} finally
    {directory.finish(ticket);}
  };
  const activeFilters = [
  ...(filters.q ? [{ key: 'q', label: 'User search applied', onRemove: () => applyFilters({ ...filters, q: '' }) }] : []),
  ...filters.is_active.map((value) => ({ key: `status:${value}`, label: userStatus(value === 'true'), onRemove: () => applyFilters({ ...filters, is_active: filters.is_active.filter((item) => item !== value) }) })),
  ...filters.branch_id.map((value) => ({ key: `branch:${value}`, label: branchOptions.find((option) => option.value === value)?.label || `Showroom ${value} · outside current roster`, onRemove: () => applyFilters({ ...filters, branch_id: filters.branch_id.filter((item) => item !== value) }) }))];

  const actions = (row) => {
    const statusKnown = row.is_active === true || row.is_active === false;
    const isSelf = userKey(actor) === userKey(row);
    const hasRequiredContext = !Object.keys(validateUserForm(userForm(row), { actor, current: row, branches, rosterReady })).length;
    /* A showroom rung may change only an account it could have created,
       and never its own. Every other row it can see stays readable and
       says so, rather than showing controls the server would refuse. */
    if (scoped && (isSelf || !canEditAccount(actor, row))) {
      return <span className="org-report-note">{isSelf ? 'Your own account · an administrator changes it' : 'View only'}</span>;
    }
    return <><Button label="Edit" variant="secondary" size="sm" onClick={() => openForm(row)} disabled={busy || showingPrevious} />
            <Button label={row.is_active ? 'Deactivate' : 'Activate'} variant="secondary" size="sm" onClick={() => openAction('status', row)} disabled={busy || showingPrevious || isSelf || !statusKnown || !hasRequiredContext} />
            {/* Removal stays with an administrator (owner, 22-Sep-2026): the
        route and org.controller.deleteUser both refuse a showroom
        rung, so the control is not offered to one either. */}
            {!scoped && <Button label="Delete" variant="danger" size="sm" onClick={() => openAction('delete', row)} disabled={busy || showingPrevious || isSelf} />}</>;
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
  const deactivateInstead = rowAction?.type === 'delete' && rowAction.row.is_active === true &&
  !actionUnavailable && !actionChanged && !listQ.refreshError && !showingPrevious &&
  userKey(actor) !== userKey(rowAction.row) &&
  !Object.keys(validateUserForm(userForm(rowAction.row), { actor, current: rowAction.row, branches, rosterReady })).length ?
  { label: 'Deactivate instead', onClick: () => {directory.update({ actionFailure: '' });setRowAction({ ...rowAction, type: 'status' });} } :
  null;
  const creatableRoleNames = userRoleOptions(actor).map((option) => option.label).join(', ');
  return <Surface className="org-report-page org-users-page">
        <PageHeader
          title="Users"
          subtitle={scoped ?
            'Login accounts in your own showrooms. You can add and change them; removing one stays with an administrator.' :
            'Employee login accounts and showroom access. Admin accounts appear in Admins.'}
        />

        {scoped && <Section id="org-users-create" title="Add a user" sub="New login accounts for the showrooms you are assigned to">
            <p className="org-report-note">You can add {creatableRoleNames ? `these roles: ${creatableRoleNames}.` : 'accounts below your own role.'} Each new account is given only the showrooms you are assigned to, and the server checks both before it is created.</p>
            {/* OPENLY REWORDED (owner, 22-Sep-2026): this used to say the whole
        directory and every change stayed with an administrator. That is
        no longer true — these rungs now see their own showrooms'
        accounts and may change the ones they could have created — so it
        says exactly what is theirs and what is not. */}
            <p className="org-report-note">The list below is not the full user directory: it holds only the showroom staff of your own showrooms, and never a head-office account. Removing an account, and setting the password of an existing one, stay with an administrator.</p>
            {/* Never blank and never a zero: the roster is either listed, stated as
        empty, or reported as not loaded — with a way to retry. */}
            {rosterReady && branches.length > 0 && <p className="org-report-note">Your showrooms: {branchOptions.map((option) => option.label).join(', ')}.</p>}
            {rosterReady && branches.length === 0 && <p className="org-report-notice" role="status">No showroom is assigned to your account, so no account can be added, and none can be listed. Ask an administrator to assign your showrooms.</p>}
            {!rosterReady && <div className="org-report-notice" role="status">{rosterQ.loading ? 'Loading your showroom list.' : 'Your showroom list could not be loaded, so no account can be added yet.'}<Button label="Refresh showrooms" variant="secondary" onClick={rosterQ.refetch} disabled={busy || rosterQ.isFetching} /></div>}
            <div className="org-users-form-actions">
                <span ref={addRef}><Button label="Add user" variant="primary" onClick={() => openForm()} disabled={busy || !rosterReady || !branches.length} /></span>
            </div>
        </Section>}
        {!noShowrooms && <>
        <Tools
        search={filterDraft.q}
        onSearch={(q) => {
          if (directory.read().operation) return;
          setFilterDraft((current) => ({ ...current, q }));
          if (!q && (filters.q || page !== 1)) {
            clearDraftRef.current = { ...filterDraft, q: '' };
            applyFilters({ ...filters, q: '' });
          }
        }}
        searchLabel="Search users"
        searchPlaceholder="Name, email or employee code"
        filters={[
        {
          type: 'multi',
          key: 'status',
          label: 'Status filter',
          values: filterDraft.is_active,
          options: USER_STATUS_OPTIONS,
          placeholder: 'All statuses',
          onChange: (is_active) => setFilterDraft((current) => ({ ...current, is_active }))
        },
        {
          type: 'multi',
          key: 'showroom',
          label: 'Showroom filter',
          values: filterDraft.branch_id,
          options: [
          ...filterDraft.branch_id.
          filter((id) => !branchOptions.some((option) => option.value === id)).
          map((id) => ({ value: id, label: `Showroom ${id} · outside current roster`, disabled: true })),
          ...branchOptions],

          placeholder: 'All showrooms',
          onChange: (branch_id) => setFilterDraft((current) => ({ ...current, branch_id }))
        }]
        }
        actions={(
          <>
            <Button label="Apply user filters" variant="secondary" onClick={apply} disabled={busy} />
            <Button label="Reset filters" variant="ghost" onClick={() => applyFilters(EMPTY_FILTERS)} disabled={busy} />
            <Button label="Refresh" variant="secondary" disabled={busy} onClick={() => {listQ.refetch();rosterQ.refetch();}} />
            {!scoped ? <Button label="Bulk upload" variant="secondary" disabled={busy} onClick={() => setBulkOpen(true)} /> : null}
            {!scoped ? <Button label="Export filtered" variant="secondary" disabled={busy} onClick={onExport} /> : null}
            {!scoped ? <span ref={addRef}><Button label="Add user" disabled={busy} onClick={() => openForm()} /></span> : null}
          </>
        )}
        />
      
        {signature(filterDraft) !== signature(filters) && <p className="org-report-note" role="status">Filters changed. Apply user filters to update the list.</p>}
        {showingPrevious && <p className="org-report-notice" role="status">Loading the requested filters. Previously loaded users remain visible.</p>}
        {listQ.backgroundError && <p className="org-report-notice" role="status">Refresh failed. Previously loaded users remain visible; use Refresh to retry.</p>}
        {rosterQ.refreshError && <div className="org-report-notice" role="status">Showroom roster could not be refreshed. Existing assignments remain visible.<Button label="Refresh showrooms" variant="secondary" onClick={rosterQ.refetch} disabled={busy || rosterQ.isFetching} /></div>}
        {listFailure && <p className="org-report-error" ref={exportFailureRef} tabIndex={-1} role="alert">{listFailure}</p>}
        {adminCreated && actor?.role === 'super_admin' && <p className="org-report-notice" role="status">Admin account added. It appears in the separate <Link className="org-report-link" to="/org/admins">Admins directory</Link>.</p>}
        <div id="org-users-list">
            <h2 className="ax-section-title">{scoped ? 'Accounts in your showrooms' : 'Users'}</h2>
            <p className="ax-muted">{data ? `${orgCount(pagination?.total)} matching ${scoped ? 'accounts in your own showrooms' : 'employee login accounts'}` : 'Employee login account directory'}</p>
            {listQ.loading && !listQ.error && !data ? <SkeletonRows count={4} /> : null}
            {listQ.error && !data ? <Banner tone="danger" title="Could not load users" body={String(listQ.error)} action={<Button label="Try again" variant="ghost" onClick={listQ.refetch} />} /> : null}
            {data ?
        <>
                    <RecordList
            items={rows.map((row) => {
              const statusKnown = row.is_active === true || row.is_active === false;
              const isSelf = userKey(actor) === userKey(row);
              const hasRequiredContext = !Object.keys(validateUserForm(userForm(row), { actor, current: row, branches, rosterReady })).length;
              const disabled = busy || showingPrevious;
              let rowActions;
              if (scoped && (isSelf || !canEditAccount(actor, row))) {
                rowActions = <span className="ax-muted">{isSelf ? 'Your own account · an administrator changes it' : 'View only'}</span>;
              } else {
                rowActions =
                <>
                                        <Button label="Edit" variant="ghost" size="sm" disabled={disabled} onClick={() => openForm(row)} />
                                        <Button label={row.is_active ? 'Deactivate' : 'Activate'} variant="ghost" size="sm" disabled={disabled || isSelf || !statusKnown || !hasRequiredContext} onClick={() => openAction('status', row)} />
                                        {!scoped ? <Button label="Delete" variant="danger" size="sm" disabled={disabled || isSelf} onClick={() => openAction('delete', row)} /> : null}
                                    </>;

              }
              return {
                id: userKey(row),
                title: row.full_name || 'Not recorded',
                meta: row.emp_code || 'Code not recorded',
                figure: userStatus(row.is_active),
                facts: [
                { k: 'Email', v: row.email || 'Not recorded' },
                { k: 'Role', v: userRole(row.role) },
                { k: 'Showroom access', v: assignmentText(row) },
                { k: 'Status', v: userStatus(row.is_active) },
                { k: 'Showroom assignments, in recorded order', v: userAssignments(row).length ? userAssignments(row).map((branch) => branch.label).join(' · ') : 'Not assigned' },
                { k: 'Recorded primary showroom', v: row.branch_id ? userAssignments(row).find((branch) => branch.id === String(row.branch_id))?.label || `Showroom ${row.branch_id} · details unavailable` : 'Not assigned' }],

                actions: rowActions
              };
            })}
            /* One empty state: it used to be passed as a string here AND
               rendered again below, so an empty directory showed its title twice. */
            empty={<EmptyState
              title={activeFilters.length ? 'No users match these filters' : scoped ? 'No accounts in your showrooms yet' : 'No users yet'}
              body={scoped ? 'Change the filters, or add a login account for one of your own showrooms. Accounts in other showrooms, and head-office accounts, are never listed here.' : 'Change the filters or add an employee login account. Admin accounts appear in Admins.'} />} />
                    <Pager page={pagination?.page || page} pages={pagination?.pages ?? 0} records={pagination?.total ?? 0} recordLabel="Records" onGo={setPage} />
                </> :
        null}
            {scoped && <p className="ax-muted" id="org-users-scope">
                {rosterReady && branches.length > 0 ?
          `Accounts in your showrooms: ${branchOptions.map((option) => option.label).join(', ')}.` :
          rosterQ.loading ?
          'These are the accounts in your own showrooms. Loading your showroom list to name them.' :
          'These are the accounts in your own showrooms. Your showroom list could not be loaded, so they cannot be named here.'}
                {' '}Head-office accounts — administrator and stock accounts — and accounts in showrooms you are not assigned to, are never listed. You can change an account you could have created; removing one, and setting the password of an existing one, stay with an administrator.
            </p>}
        </div>
        </>}
        <Drawer open={drawer.open} title={drawer.editing ? 'Edit user' : 'Add user'} sub="Choose the account role and showroom access. Passwords are never kept in navigation drafts."
    onClose={discard} isDirty={dirty} busy={busy} initialFocusRef={nameRef} fallbackFocusRef={addRef}
    discardTitle="Discard user changes?" discardMessage="Your unsaved account changes will be discarded." discardConfirmLabel="Discard changes" discardCancelLabel="Keep editing"
    footer={({ requestClose }) => <div className="org-users-form-actions"><Button label="Cancel" variant="secondary" onClick={requestClose} disabled={busy} /><Button label={drawer.editing ? 'Save changes' : 'Add user'} onClick={onSubmit} disabled={busy || serverChanged || serverUnavailable || Boolean(drawer.editing && (listQ.isFetching || listQ.refreshError)) || operation === 'save'} /></div>}>
            <form onSubmit={onSubmit} className="org-users-form" noValidate>
                {dirty && <p className="org-report-note">Unsaved account details retained in this session. Password fields must be re-entered after navigation.</p>}
                {serverUnavailable && <p className="org-report-notice" role="status">This user is no longer in the current results. Close this form and locate the latest record before saving.</p>}
                {serverChanged && <div className="org-report-notice" role="status"><p>This user changed after editing began. Review the latest record before saving.</p><Button label="Load latest user" variant="secondary" onClick={() => requestLoadLatest(observed)} disabled={busy} /></div>}
                {drawer.editing && listQ.refreshError && <div className="org-report-notice" role="status">Refresh the directory before saving these changes.<Button label="Refresh directory" variant="secondary" onClick={listQ.refetch} disabled={busy || listQ.isFetching} /></div>}
                <TextField inputRef={nameRef} id="org-users-full_name" label="Name" required value={form.full_name} disabled={busy} onChange={(value) => updateField('full_name', value)} error={fieldError('full_name')} autoComplete="name" />
                <TextField id="org-users-email" label="Email" required={form.role !== NO_LOGIN_ROLE} type="email" value={form.email} disabled={busy} onChange={(value) => updateField('email', value)} error={fieldError('email')} help={form.role === NO_LOGIN_ROLE ? 'Optional. With an email and a password they sign in to Training and their own incentive.' : undefined} autoComplete="off" />
                <SelectField label="Role" value={form.role} disabled={busy || Boolean(drawer.editing && userKey(actor) === userKey(drawer.editing))} options={userRoleOptions(actor, drawer.editing)} onChange={changeRole} error={fieldError('role')} />
                {isEmployeeRole(form.role) && <>
                    <TextField id="org-users-emp_code" label="Employee code" required value={form.emp_code} disabled={busy} onChange={(value) => updateField('emp_code', value)} error={fieldError('emp_code')} autoComplete="off" />
                    {(!rosterReady || !branches.length) && <div className="org-report-notice" role="status">{rosterQ.loading ? 'Loading the active showroom roster.' : 'Active showroom choices are unavailable. Existing assignments can remain unchanged.'}<Button label="Refresh assignment choices" variant="secondary" onClick={rosterQ.refetch} disabled={busy || rosterQ.isFetching} /></div>}
                    {allowsMultiBranch(form.role) ?
          <MultiSelect
            label="Showroom access (multiple)"
            values={form.branch_ids}
            disabled={busy || !rosterReady}
            options={assignmentOptions}
            onChange={(value) => updateField('branch_ids', (value || []).map(String))}
            error={fieldError('branch_ids')} /> :


          <SelectField
            label="Showroom access"
            value={form.branch_ids[0] || ''}
            disabled={busy || !rosterReady}
            options={form.role === 'greeter' ? assignmentOptions.filter((option) => greeterShowroomOpen(branches.find((item) => String(item.id) === String(option.value)))) : assignmentOptions}
            onChange={(value) => updateField('branch_ids', value ? [String(value)] : [])}
            error={fieldError('branch_ids')} />

          }
                    {/* Owner 1-Oct-2026: an inventory or branch-manager login can also
            be paid as Other Staff, for ONE of its own showrooms. */}
                    {takesOtherStaffToggle(form.role) &&
          <SelectField
            label="Count in Other Staff incentive"
            value={form.other_staff_branch_id || ''}
            disabled={busy}
            options={[{ value: '', label: 'No' }, ...form.branch_ids.map((id) => ({ value: String(id), label: `Yes · ${assignmentOptions.find((option) => option.value === String(id))?.label || `Showroom ${id}`}` }))]}
            onChange={(value) => updateField('other_staff_branch_id', value ? String(value) : '')}
            error={fieldError('other_staff_branch_id')} />
          }
                    {!allowsMultiBranch(form.role) && form.branch_ids.length > 1 && <p className="org-report-note">This account has {form.branch_ids.length} recorded assignments. They remain unchanged unless you choose a different showroom or role.</p>}
                    {historicalAssignments.filter((assigned) => form.branch_ids.includes(assigned.id)).map((assigned) => <div className="org-users-historical" key={assigned.id}><p className="org-report-note">{assigned.label} · {rosterReady ? 'outside active roster, retained.' : 'current assignment; roster status unavailable.'}</p><Button label="Remove assignment" variant="secondary" onClick={() => updateField('branch_ids', form.branch_ids.filter((id) => id !== assigned.id))} disabled={busy} /></div>)}
                    {removedAssignments.length > 0 && <p className="org-report-notice" role="status">Saving will remove these recorded assignments: {removedAssignments.map((id) => userAssignments(drawer.editing).find((branch) => branch.id === id)?.label || id).join(', ')}.</p>}
                </>}
                {!isEmployeeRole(form.role) && <p className="org-report-note">Admin accounts have no showroom assignment or employee code and appear in the Admins directory.</p>}
                {passwordPrompt && <div className="org-report-notice" role="status">Password fields were not restored. Re-enter them before saving.{drawer.editing && <Button label="Skip password change" variant="secondary" onClick={() => {if (directory.update({ passwordReentry: false })) setCredentials({ password: '', password2: '' });}} disabled={busy} />}</div>}
                {/* Withheld, not merely disabled: the server refuses a password
          from these rungs on an existing account. Named, so nobody
          hunts for a field that is not there. */}
                {!credentialsEditable && <p className="org-report-note">Setting this account&rsquo;s password stays with an administrator, so those fields are not shown here. Every other detail below is yours to change.</p>}
                {credentialsEditable && <TextField id="org-users-password" label={drawer.editing ? 'New password (optional)' : form.role === NO_LOGIN_ROLE ? 'Password (only with an email)' : 'Password'} required={!drawer.editing && (form.role !== NO_LOGIN_ROLE || Boolean(form.email.trim())) || passwordPrompt} type="password" value={form.password} disabled={busy} onChange={(value) => updateField('password', value)} error={fieldError('password')} help="At least 8 characters with uppercase, lowercase and a number." autoComplete="new-password" />}
                {credentialsEditable && <TextField id="org-users-password2" label="Confirm password" required={!drawer.editing && (form.role !== NO_LOGIN_ROLE || Boolean(form.email.trim())) || Boolean(form.password) || passwordPrompt} type="password" value={form.password2} disabled={busy} onChange={(value) => updateField('password2', value)} error={fieldError('password2')} autoComplete="new-password" />}
                {drawer.editing && <SelectField label="Status" value={form.is_active} disabled={busy || userKey(actor) === userKey(drawer.editing)} options={statusOptions} placeholder="Not recorded · unchanged" onChange={(value) => updateField('is_active', value)} />}
                {drawer.editing && <p className="org-report-note">Inactive accounts cannot sign in. Unrecorded status stays unchanged unless you select a status.</p>}
                {formFailure && <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p>}
            </form>
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
        changed this record and when, from audit.entity_change_events. The panel
        repeats this screen's admin scope itself, so it can only ever narrow it.
        Since the sixteenth batch (22-Sep-2026) this route also admits the three
        showroom rungs, and its follow-on gave them records to edit, so the panel
        is withheld from them EXPLICITLY rather than as a side effect:
        GET /org/history is still admin-only (`allow`, unchanged). */}
            {!scoped && drawer.editing && <EntityHistoryPanel entityType={drawer.editing.account_type === 'admin' ? 'admin' : 'employee'} entityId={drawer.editing.id} recordLabel="this account" />}
        </Drawer>
        {/* The row dialogs belong to anyone who has a table. A showroom rung can
      only ever open the status one, because Delete is not offered to it and
      the server refuses a delete from it regardless (the DELETE route keeps
      allowUserAccountMutation, and org.controller.deleteUser refuses again). */}
        <ConfirmDialog open={Boolean(loadLatestConfirm)} title="Discard user changes?" message="Your unsaved account changes will be discarded." confirmLabel="Discard changes" cancelLabel="Keep editing"
    onCancel={() => setLoadLatestConfirm(null)} onConfirm={() => {const action = loadLatestConfirm?.action;setLoadLatestConfirm(null);action?.();}} />
        <ConfirmDialog open={Boolean(rowAction)} busy={busy || Boolean(rowAction && listQ.isFetching)} tone={!actionChanged && !actionUnavailable && (rowAction?.type === 'delete' || rowAction?.row.is_active) ? 'danger' : 'primary'}
    title={rowAction?.type === 'delete' ? 'Delete user?' : rowAction?.row.is_active ? 'Deactivate user?' : 'Activate user?'}
    confirmLabel={actionUnavailable ? 'Return to list' : actionChanged ? 'Review latest' : listQ.refreshError ? 'Refresh directory' : rowAction?.type === 'delete' ? 'Delete' : rowAction?.row.is_active ? 'Deactivate' : 'Activate'} fallbackFocusRef={addRef}
    message={<>{rowAction && `“${rowAction.row.full_name}” (${rowAction.row.emp_code || rowAction.row.email}) ${rowAction.type === 'delete' ? 'will be permanently deleted. An account with sign-in or business history cannot be deleted; deactivate it instead to keep that history.' : rowAction.row.is_active ? 'will become inactive and can no longer sign in.' : 'will become active and can sign in with its assigned role and showroom access.'}`}
                {actionUnavailable && <span className="org-users-action-error" role="status">This user is no longer in the current results. Locate its latest record before continuing.</span>}
                {actionChanged && <span className="org-users-action-error" role="status">This record changed. Review the latest row before continuing.</span>}
                {listQ.refreshError && <span className="org-users-action-error" role="status">The directory refresh failed. Refresh it before confirming this change.</span>}
                {actionFailure && <span className="org-users-action-error" role="alert">{actionFailure}</span>}</>}
    onCancel={() => setRowAction(null)} onConfirm={onRowAction} secondaryAction={deactivateInstead} />
        {/* The bulk importer is the whole directory in one file: admin-only
      (`allow` on POST /org/users/bulk, unchanged). */}
        {!scoped && <BulkUploadDialog open={bulkOpen} title="Bulk Upload - Users" templateNote="Branch Code must match the active showroom roster. Imports create active User-role accounts. Passwords in this importer require at least 8 characters. Staff-owned employee codes and existing email addresses are skipped; review all reported row errors."
    acceptedColumns={['Employee Code', 'Branch Code', 'Name', 'Email', 'Password']} maxFileBytes={8 * 1024 * 1024}
    uploadState={{ pending: operation === 'upload', result: directory.state.uploadResult, failure: directory.state.uploadFailure }}
    onUploadReset={() => directory.update({ uploadResult: null, uploadFailure: '' })}
    onClose={() => directory.update({ bulkOpen: false, uploadResult: null, uploadFailure: '' })} onDownloadTemplate={orgApi.usersTemplate} onUpload={onBulkUpload} />}
    </Surface>;
}
export default UsersList;