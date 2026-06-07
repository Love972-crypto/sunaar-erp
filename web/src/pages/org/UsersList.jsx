import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { orgApi } from '../../api/org.js';
import { FormDrawer }       from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog }    from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import {
    AppButton,
    AppDropdown,
    AppInput,
    AppPagination,
    EntityActiveFilters,
    EntityCard,
    EntityEmptyState,
    EntityFilterPopover,
    EntitySkeletonList,
    EntityToolbar,
} from '../../components/shared/index.js';
import {
    IconPlus, IconUpload, IconDownload, IconCheck, IconX,
    IconEdit, IconTrash, IconSearch, IconRefresh,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const PER_PAGE = 20;

const ROLE_OPTIONS = [
    { value: 'super_admin',    label: 'Super Admin'    },
    { value: 'admin',          label: 'Admin'          },
    { value: 'inventory',      label: 'Inventory'      },
    { value: 'branch_manager', label: 'Branch Manager' },
    { value: 'manager',        label: 'Manager'        },
    { value: 'user',           label: 'User'           },
];

const STATUS_OPTIONS = [
    { value: 'true',  label: 'Active'   },
    { value: 'false', label: 'Inactive' },
];

const ROLE_SHORT = {
    super_admin: 'Super',
    admin: 'Admin',
    branch_manager: 'BM',
    manager: 'Mgr',
    inventory: 'Inv',
    user: 'User',
};

const ROLE_CLS = {
    super_admin: 'pill-deep',
    admin: 'pill-mid',
    branch_manager: 'pill-soft',
    manager: 'pill-soft',
    inventory: 'pill-soft',
    user: 'pill-light',
};

const isEmployeeRole = (role) => ['branch_manager', 'manager', 'inventory', 'user'].includes(role);
const allowsMultiBranch = (role) => ['branch_manager', 'inventory'].includes(role);

const EMPTY = {
    emp_code: '',
    full_name: '',
    email: '',
    password: '',
    password2: '',
    role: 'user',
    branch_ids: [],
};

const validate = (user, { isEdit = false } = {}) => {
    const errors = {};
    if (!user.full_name?.trim()) errors.full_name = 'Name is required.';
    if (!user.email?.trim()) errors.email = 'Email is required.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)) errors.email = 'Enter a valid email.';
    if (!user.role) errors.role = 'Role is required.';

    if (!isEdit || user.password) {
        if (!user.password) errors.password = 'Password is required.';
        else if (user.password.length < 8) errors.password = 'Min 8 characters.';
        else if (!/[A-Z]/.test(user.password)) errors.password = 'Need an uppercase letter.';
        else if (!/[a-z]/.test(user.password)) errors.password = 'Need a lowercase letter.';
        else if (!/[0-9]/.test(user.password)) errors.password = 'Need a number.';
        if (user.password !== user.password2) errors.password2 = 'Passwords do not match.';
    }

    if (isEmployeeRole(user.role)) {
        if (!user.emp_code?.trim()) errors.emp_code = 'Employee code is required.';
        if (!user.branch_ids?.length) errors.branch_ids = 'At least one branch is required.';
    }
    return errors;
};

const roleLabel = (value) => ROLE_OPTIONS.find((role) => role.value === value)?.label || value || '-';
const statusLabel = (value) => value === true || value === 'true' ? 'Active' : 'Inactive';

const renderBranches = (row) => {
    if (Array.isArray(row.branches) && row.branches.length) {
        if (row.branches.length === 1) return `${row.branches[0].code} - ${row.branches[0].name || ''}`.trim();
        const first = row.branches.slice(0, 2).map((branch) => branch.code).join(', ');
        return `${first}${row.branches.length > 2 ? ` +${row.branches.length - 2}` : ''}`;
    }
    return row.branch_code ? `${row.branch_code} - ${row.branch_name || ''}`.trim() : '-';
};

const branchFullList = (row) => {
    if (Array.isArray(row.branches) && row.branches.length) {
        return row.branches.map((branch) => `${branch.code} - ${branch.name || branch.city || ''}`.trim()).join(', ');
    }
    return row.branch_code ? `${row.branch_code} - ${row.branch_name || ''}`.trim() : '-';
};

export const UsersList = () => {
    const { user: me } = useAuth();
    const canCreateSuperAdmin = me?.role === 'super_admin';

    usePageHeaderSet({
        label: 'Organisation',
        title: 'Users',
        tag: 'Manage staff access, roles and branch assignments.',
    });

    const formRoleOptions = canCreateSuperAdmin
        ? ROLE_OPTIONS
        : ROLE_OPTIONS.filter((role) => role.value !== 'super_admin');

    const [data, setData]         = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]         = useState(false);
    const [loadError, setLoadError] = useState('');
    const [q, setQ]               = useState('');
    const [statusFilter, setStatusF] = useState([]);
    const [branchFilter, setBrF]   = useState([]);
    const [page, setPage]         = useState(1);
    const [perPage, setPerPage]   = useState(PER_PAGE);
    const [branches, setBranches] = useState([]);
    const [drawer, setDrawer]     = useState({ open: false, editing: null });
    const [form, setForm]         = useState(EMPTY);
    const [touched, setTouched]   = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving]     = useState(false);
    const [confirm, setConfirm]   = useState({ open: false, row: null });
    const [delBusy, setDelBusy]   = useState(false);
    const [bulkOpen, setBulkOpen] = useState(false);
    const [openIds, setOpenIds]   = useState(() => new Set());

    const errors = useMemo(() => validate(form, { isEdit: !!drawer.editing }), [form, drawer.editing]);
    const showErr = (key) => (touched[key] || submitAttempted) ? errors[key] : undefined;
    const isValid = Object.keys(errors).length === 0;

    useEffect(() => {
        orgApi.branchesLookup().then(setBranches).catch(() => {});
    }, []);

    useEffect(() => {
        if (!drawer.open) {
            setTouched({});
            setSubmitAttempted(false);
        }
    }, [drawer.open]);

    const branchOptions = useMemo(
        () => branches.map((branch) => ({
            value: branch.id,
            label: `${branch.code} - ${branch.name || branch.city || ''}`.trim(),
            hint: branch.city || undefined,
        })),
        [branches],
    );

    const branchLabel = (value) => {
        const stringValue = String(value);
        return branchOptions.find((branch) => String(branch.value) === stringValue)?.label || value;
    };

    const load = async () => {
        setBusy(true);
        setLoadError('');
        try {
            const res = await orgApi.usersList({
                q,
                is_active: statusFilter,
                branch_id: branchFilter,
                page,
                perPage,
            });
            setData(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load users.');
            setLoadError(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => { load(); /* eslint-disable-line */ },
        [q, statusFilter, branchFilter, page, perPage]);

    const setStatusFilter = (next) => {
        setPage(1);
        setStatusF(next);
    };

    const setBranchFilter = (next) => {
        setPage(1);
        setBrF(next);
    };

    const toggleOpen = (id) => setOpenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });

    const updateField = (key) => (value) => {
        const nextValue = key === 'emp_code' ? String(value || '').toUpperCase() : value;
        setForm((current) => ({ ...current, [key]: nextValue }));
    };

    const touchField = (key) => () => setTouched((current) => (
        current[key] ? current : { ...current, [key]: true }
    ));

    const openAdd = () => {
        setDrawer({ open: true, editing: null });
        setForm(EMPTY);
        setTouched({});
        setSubmitAttempted(false);
    };

    const openEdit = (row) => {
        const branchIds = Array.isArray(row.branches) && row.branches.length
            ? row.branches.map((branch) => branch.id)
            : (row.branch_id ? [row.branch_id] : []);
        setDrawer({ open: true, editing: row });
        setForm({
            ...EMPTY,
            emp_code: row.emp_code || '',
            full_name: row.full_name || '',
            email: row.email || '',
            role: row.role,
            branch_ids: branchIds,
        });
        setTouched({});
        setSubmitAttempted(false);
    };

    const close = () => {
        if (!saving) setDrawer({ open: false, editing: null });
    };

    const handleRoleChange = (value) => {
        setForm((current) => ({
            ...current,
            role: value,
            branch_ids: allowsMultiBranch(value) ? current.branch_ids : current.branch_ids.slice(0, 1),
        }));
        setTouched((current) => ({ ...current, role: true, branch_ids: true }));
    };

    const handleBranchChange = (value) => {
        const next = allowsMultiBranch(form.role)
            ? value
            : (value ? [value] : []);
        setForm((current) => ({ ...current, branch_ids: next }));
        setTouched((current) => ({ ...current, branch_ids: true }));
    };

    const onSubmit = async (event) => {
        event?.preventDefault?.();
        setSubmitAttempted(true);
        const errs = validate(form, { isEdit: !!drawer.editing });
        if (Object.keys(errs).length) return;

        const body = {
            full_name: form.full_name.trim(),
            email: form.email.trim(),
            role: form.role,
            emp_code: isEmployeeRole(form.role) ? form.emp_code.trim() : null,
            branch_ids: isEmployeeRole(form.role) ? form.branch_ids.map(Number) : [],
            is_active: true,
        };
        if (form.password) body.password = form.password;

        setSaving(true);
        try {
            if (drawer.editing) {
                await orgApi.userUpdate(drawer.editing.account_type, drawer.editing.id, body);
                toast.success('User updated.');
            } else {
                await orgApi.userCreate(body);
                toast.success('User added.');
            }
            setDrawer({ open: false, editing: null });
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally {
            setSaving(false);
        }
    };

    const onDelete = async () => {
        if (!confirm.row) return;
        setDelBusy(true);
        try {
            await orgApi.userDelete(confirm.row.account_type, confirm.row.id);
            toast.success('User deleted.');
            setConfirm({ open: false, row: null });
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Delete failed.'));
        } finally {
            setDelBusy(false);
        }
    };

    const onBulkUpload = async (file) => {
        try {
            const result = await orgApi.usersBulk(file);
            const errs = result.errors || [];
            if (result.inserted > 0) toast.success(`Inserted ${result.inserted} user(s).`);
            if (errs.length) {
                console.warn('Bulk errors:', errs);
                const preview = errs.slice(0, 5).map((e) => `Row ${e.row}: ${e.message}`).join('\n');
                toast.error(
                    <span style={{ whiteSpace: 'pre-line' }}>
                        {`${errs.length} row(s) not added:\n${preview}${errs.length > 5 ? '\n…' : ''}`}
                    </span>,
                    { duration: 10000 },
                );
            }
            if (result.inserted > 0) setBulkOpen(false);
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Upload failed.'));
        }
    };

    const rows = data.data || [];
    const hasQuery = !!q.trim();
    const hasFilters = statusFilter.length > 0 || branchFilter.length > 0;
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;

    const filterGroups = [
        {
            key: 'status',
            label: 'Status',
            shortLabel: 'Status',
            options: STATUS_OPTIONS,
            selected: statusFilter,
            onChange: setStatusFilter,
            formatValue: statusLabel,
        },
        {
            key: 'branch',
            label: 'Branch',
            shortLabel: 'Branch',
            options: branchOptions,
            selected: branchFilter,
            onChange: setBranchFilter,
            formatValue: branchLabel,
        },
    ];

    return (
        <div className="page">
            <EntityToolbar
                search={(
                    <AppInput
                        placeholder="Search name, email or employee code..."
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        prefix={<IconSearch size={14} />}
                    />
                )}
                actions={(
                    <>
                        <EntityFilterPopover
                            title="Filter users"
                            triggerLabel="Filters"
                            sections={filterGroups}
                        />
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconUpload size={13} />}
                            onClick={() => setBulkOpen(true)}
                        >
                            Bulk
                        </AppButton>
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconDownload size={13} />}
                            onClick={() => orgApi.usersExport()
                                .catch((err) => toast.error(getApiErrorMessage(err, 'Export failed.')))}
                        >
                            Export
                        </AppButton>
                        <AppButton
                            variant="primary"
                            size="sm"
                            icon={<IconPlus size={13} />}
                            onClick={openAdd}
                        >
                            Add User
                        </AppButton>
                    </>
                )}
            />

            <EntityActiveFilters groups={filterGroups} />

            <div className="entity-list-wrap">
                {showSkeleton && <EntitySkeletonList count={6} />}
                {showError && (
                    <EntityEmptyState
                        title="Could not load users"
                        hint={loadError}
                        action={(
                            <AppButton
                                variant="secondary"
                                size="sm"
                                icon={<IconRefresh size={13} />}
                                onClick={load}
                            >
                                Retry
                            </AppButton>
                        )}
                    />
                )}
                {showEmpty && (
                    <EntityEmptyState
                        title={hasQuery || hasFilters ? 'No users match your filters' : 'No users added yet'}
                        hint={hasQuery || hasFilters
                            ? 'Try a shorter search term or clear one of the filters above.'
                            : 'Add the first staff account, then assign role and branch access.'}
                        action={!hasQuery && !hasFilters ? (
                            <AppButton
                                variant="primary"
                                size="sm"
                                icon={<IconPlus size={13} />}
                                onClick={openAdd}
                            >
                                Add User
                            </AppButton>
                        ) : null}
                    />
                )}
                {rows.length > 0 && (
                    <div
                        className={`entity-list${busy ? ' is-busy' : ''}`}
                        role="list"
                        aria-busy={busy || undefined}
                    >
                        {rows.map((row) => (
                            <EntityCard
                                key={`${row.account_type}-${row.id}`}
                                id={`${row.account_type}-${row.id}`}
                                isOpen={openIds.has(`${row.account_type}-${row.id}`)}
                                onToggle={() => toggleOpen(`${row.account_type}-${row.id}`)}
                                eyebrow={row.emp_code || ROLE_SHORT[row.role] || 'User'}
                                title={row.full_name}
                                subtitle={row.email}
                                tone={row.role}
                                status={(
                                    <span className={`pill ${row.is_active ? 'pill-success' : 'pill-muted'}`}>
                                        {row.is_active ? 'Active' : 'Inactive'}
                                    </span>
                                )}
                                details={[
                                    {
                                        label: 'Role',
                                        value: <span className={`pill ${ROLE_CLS[row.role] || 'pill-light'}`}>{row.role_display || roleLabel(row.role)}</span>,
                                    },
                                    {
                                        label: 'Branch access',
                                        value: branchFullList(row),
                                    },
                                    {
                                        label: 'Employee code',
                                        value: row.emp_code || '-',
                                    },
                                    {
                                        label: 'Status',
                                        value: <span className={`pill ${row.is_active ? 'pill-success' : 'pill-muted'}`}>{row.is_active ? 'Active' : 'Inactive'}</span>,
                                    },
                                ]}
                                actions={(
                                    <>
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            icon={<IconEdit size={13} />}
                                            onClick={() => openEdit(row)}
                                        >
                                            Edit
                                        </AppButton>
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            icon={<IconTrash size={13} />}
                                            onClick={() => setConfirm({ open: true, row })}
                                            className="is-danger-subtle"
                                        >
                                            Delete
                                        </AppButton>
                                    </>
                                )}
                            />
                        ))}
                    </div>
                )}
                {rows.length > 0 && data.pagination.total > 0 && (
                    <AppPagination
                        currentPage={data.pagination.page}
                        totalPages={data.pagination.pages}
                        totalItems={data.pagination.total}
                        pageSize={data.pagination.perPage}
                        onPageChange={setPage}
                        onPageSizeChange={(value) => { setPage(1); setPerPage(value); }}
                    />
                )}
            </div>

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit user' : 'Add user'}
                sub={drawer.editing ? `Editing ${drawer.editing.email}` : 'Create a staff account and assign access.'}
                onClose={close}
                width={500}
                footer={(
                    <div className="entity-form-foot">
                        {submitAttempted && !isValid && (
                            <span className="entity-form-foot__hint" role="status">
                                Fix the highlighted fields to save.
                            </span>
                        )}
                        <div className="entity-form-foot__actions">
                            <AppButton
                                variant="ghost"
                                size="md"
                                onClick={close}
                                disabled={saving}
                                icon={<IconX size={13} />}
                            >
                                Cancel
                            </AppButton>
                            <AppButton
                                variant="primary"
                                size="md"
                                onClick={onSubmit}
                                loading={saving}
                                icon={<IconCheck size={13} />}
                                type="submit"
                            >
                                {saving ? 'Saving...' : drawer.editing ? 'Save changes' : 'Add user'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                <form onSubmit={onSubmit} className="drawer-form" noValidate>
                    <AppDropdown
                        label="Role"
                        required
                        value={form.role}
                        onChange={handleRoleChange}
                        options={formRoleOptions}
                        allowClear={false}
                        error={showErr('role')}
                    />

                    {isEmployeeRole(form.role) && (
                        <>
                            <AppInput
                                label="Employee code"
                                required
                                value={form.emp_code}
                                onChange={updateField('emp_code')}
                                onBlur={touchField('emp_code')}
                                error={showErr('emp_code')}
                                placeholder="e.g. EMP004"
                                autoComplete="off"
                            />
                            <AppDropdown
                                label={allowsMultiBranch(form.role) ? 'Branch access (multi-select)' : 'Branch access'}
                                required
                                multiple={allowsMultiBranch(form.role)}
                                value={allowsMultiBranch(form.role) ? form.branch_ids : (form.branch_ids[0] || '')}
                                onChange={handleBranchChange}
                                options={branchOptions}
                                placeholder={allowsMultiBranch(form.role) ? 'Select one or more branches...' : 'Select branch...'}
                                error={showErr('branch_ids')}
                            />
                        </>
                    )}

                    <AppInput
                        label="Name"
                        required
                        value={form.full_name}
                        onChange={updateField('full_name')}
                        onBlur={touchField('full_name')}
                        error={showErr('full_name')}
                        placeholder="Full name"
                        autoComplete="name"
                    />

                    <AppInput
                        label="Email ID"
                        required
                        type="email"
                        value={form.email}
                        onChange={updateField('email')}
                        onBlur={touchField('email')}
                        error={showErr('email')}
                        placeholder="user@sunaar.com"
                        autoComplete="off"
                    />

                    <AppInput
                        label={drawer.editing ? 'New password (optional)' : 'Password'}
                        required={!drawer.editing}
                        type="password"
                        value={form.password}
                        onChange={updateField('password')}
                        onBlur={touchField('password')}
                        error={showErr('password')}
                        hint={!showErr('password') ? 'At least 8 characters with uppercase, lowercase and a number.' : undefined}
                        placeholder="At least 8 characters"
                        autoComplete="new-password"
                    />

                    <AppInput
                        label="Confirm password"
                        required={!drawer.editing || !!form.password}
                        type="password"
                        value={form.password2}
                        onChange={updateField('password2')}
                        onBlur={touchField('password2')}
                        error={showErr('password2')}
                        placeholder="Re-enter password"
                        autoComplete="new-password"
                    />
                </form>
            </FormDrawer>

            <BulkUploadDialog
                open={bulkOpen}
                title="Bulk Upload - Users"
                templateNote="5 columns. Branch Code must match an existing showroom (e.g. CHK, MMK). Imported users are created as role 'user', Active, in that branch."
                acceptedColumns={['Employee Code', 'Branch Code', 'Name', 'Email', 'Password']}
                onClose={() => setBulkOpen(false)}
                onDownloadTemplate={() => orgApi.usersTemplate()}
                onUpload={onBulkUpload}
            />

            <ConfirmDialog
                open={confirm.open}
                busy={delBusy}
                title="Delete user?"
                message={confirm.row ? `"${confirm.row.full_name} <${confirm.row.email}>" will be permanently deleted.` : ''}
                confirmLabel="Delete"
                onCancel={() => !delBusy && setConfirm({ open: false, row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

export default UsersList;
