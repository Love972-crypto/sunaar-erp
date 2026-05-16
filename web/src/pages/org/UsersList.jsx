import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { orgApi } from '../../api/org.js';
import { DataTable }        from '../../components/ui/DataTable.jsx';
import { FormDrawer }       from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog }    from '../../components/ui/ConfirmDialog.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import { PasswordInput }    from '../../components/ui/PasswordInput.jsx';
import {
    IconPlus, IconUpload, IconDownload, IconCheck, IconX,
    IconEdit, IconTrash,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const PER_PAGE = 20;

const ROLE_OPTIONS = [
    { value: 'super_admin',    label: 'Super Admin'    },
    { value: 'admin',          label: 'Admin'          },
    { value: 'branch_manager', label: 'Branch Manager' },
    { value: 'manager',        label: 'Manager'        },
    { value: 'user',           label: 'User'           },
];

const STATUS_OPTIONS = [
    { value: 'true',  label: 'Active'   },
    { value: 'false', label: 'Inactive' },
];

const isEmployeeRole = (r) => ['branch_manager', 'manager', 'user'].includes(r);
const allowsMultiBranch = (r) => r === 'branch_manager';

const EMPTY = {
    emp_code: '', full_name: '', email: '',
    password: '', password2: '',
    role: 'user',
    branch_ids: [],
};

const validate = (u, { isEdit = false } = {}) => {
    const e = {};
    if (!u.full_name?.trim()) e.full_name = 'Name is required.';
    if (!u.email?.trim())     e.email     = 'Email is required.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(u.email)) e.email = 'Enter a valid email.';
    if (!u.role)              e.role      = 'Role is required.';

    if (!isEdit || u.password) {
        if (!u.password)                    e.password = 'Password is required.';
        else if (u.password.length < 8)     e.password = 'Min 8 characters.';
        else if (!/[A-Z]/.test(u.password)) e.password = 'Need an uppercase letter.';
        else if (!/[a-z]/.test(u.password)) e.password = 'Need a lowercase letter.';
        else if (!/[0-9]/.test(u.password)) e.password = 'Need a number.';
        if (u.password !== u.password2)     e.password2 = 'Passwords do not match.';
    }

    if (isEmployeeRole(u.role)) {
        if (!u.emp_code?.trim())     e.emp_code   = 'Employee Code is required.';
        if (!u.branch_ids?.length)   e.branch_ids = 'At least one branch is required.';
    }
    return e;
};

export const UsersList = () => {
    const { user: me } = useAuth();
    const canCreateSuperAdmin = me?.role === 'super_admin';

    // Role options visible in the form: hide Super Admin for non-super-admins.
    const formRoleOptions = canCreateSuperAdmin
        ? ROLE_OPTIONS
        : ROLE_OPTIONS.filter((r) => r.value !== 'super_admin');

    const [data, setData]         = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]         = useState(false);
    const [q, setQ]                 = useState('');
    const [statusFilter, setStatusF] = useState([]);       // multi (Active/Inactive)
    const [branchFilter, setBrF]     = useState([]);       // multi
    const [page, setPage]            = useState(1);
    const [perPage, setPerPage]      = useState(PER_PAGE);
    const [branches, setBranches] = useState([]);
    const [drawer, setDrawer]     = useState({ open: false, editing: null });
    const [form, setForm]         = useState(EMPTY);
    const [errors, setErrors]     = useState({});
    const [saving, setSaving]     = useState(false);
    const [confirm, setConfirm]   = useState({ open: false, row: null });
    const [delBusy, setDelBusy]   = useState(false);
    const [bulkOpen, setBulkOpen] = useState(false);

    useEffect(() => { orgApi.branchesLookup().then(setBranches).catch(() => {}); }, []);

    const load = async () => {
        setBusy(true);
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
            toast.error(getApiErrorMessage(err, 'Could not load users.'));
        } finally { setBusy(false); }
    };

    useEffect(() => { load(); /* eslint-disable-line */ },
        [q, statusFilter, branchFilter, page, perPage]);

    const branchOptions = useMemo(
        () => branches.map((b) => ({
            value: b.id,
            label: `${b.code} - ${b.name || b.city || ''}`.trim(),
            hint:  b.city || undefined,
        })),
        [branches],
    );

    const openAdd  = () => { setDrawer({ open: true, editing: null }); setForm(EMPTY); setErrors({}); };
    const openEdit = (row) => {
        setDrawer({ open: true, editing: row });
        const branchIds = Array.isArray(row.branches) && row.branches.length
            ? row.branches.map((b) => b.id)
            : (row.branch_id ? [row.branch_id] : []);
        setForm({
            ...EMPTY,
            emp_code:   row.emp_code  || '',
            full_name:  row.full_name || '',
            email:      row.email     || '',
            role:       row.role,
            branch_ids: branchIds,
        });
        setErrors({});
    };
    const close = () => { if (!saving) setDrawer({ open: false, editing: null }); };

    const onText = (k) => (e) => {
        const v = e.target.value;
        setForm((f) => ({ ...f, [k]: v }));
        if (errors[k]) setErrors((er) => ({ ...er, [k]: undefined }));
    };
    const onPick = (k) => (v) => {
        setForm((f) => ({ ...f, [k]: v }));
        if (errors[k]) setErrors((er) => ({ ...er, [k]: undefined }));
    };

    const handleRoleChange = (v) => {
        setForm((f) => ({
            ...f,
            role: v,
            // Collapse to one branch when role changes from multi-branch role
            branch_ids: allowsMultiBranch(v) ? f.branch_ids : f.branch_ids.slice(0, 1),
        }));
        if (errors.role) setErrors((er) => ({ ...er, role: undefined, branch_ids: undefined }));
    };

    const onSubmit = async (e) => {
        e.preventDefault();
        const errs = validate(form, { isEdit: !!drawer.editing });
        setErrors(errs);
        if (Object.keys(errs).length) return;
        setSaving(true);
        try {
            const body = {
                full_name:  form.full_name,
                email:      form.email,
                role:       form.role,
                emp_code:   isEmployeeRole(form.role) ? form.emp_code : null,
                branch_ids: isEmployeeRole(form.role) ? form.branch_ids.map(Number) : [],
                is_active:  true,
            };
            if (form.password) body.password = form.password;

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
        } finally { setSaving(false); }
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
        } finally { setDelBusy(false); }
    };

    const onBulkUpload = async (file) => {
        try {
            const result = await orgApi.usersBulk(file);
            toast.success(`Inserted ${result.inserted}${result.errors?.length ? ', Errors ' + result.errors.length : ''}`);
            if (result.errors?.length) console.warn('Bulk errors:', result.errors);
            setBulkOpen(false);
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Upload failed.'));
        }
    };

    const ROLE_CLS = {
        super_admin: 'pill-deep', admin: 'pill-mid',
        branch_manager: 'pill-soft', manager: 'pill-soft', user: 'pill-light',
    };

    const renderBranches = (r) => {
        if (Array.isArray(r.branches) && r.branches.length) {
            if (r.branches.length === 1) return `${r.branches[0].code} - ${r.branches[0].name || ''}`;
            const first = r.branches.slice(0, 2).map((b) => b.code).join(', ');
            return `${first}${r.branches.length > 2 ? ` +${r.branches.length - 2}` : ''}`;
        }
        return r.branch_code ? `${r.branch_code} - ${r.branch_name || ''}` : '-';
    };

    const columns = [
        { key: 'emp_code',  header: 'Emp Code', render: (r) => r.emp_code || '-', width: 110 },
        { key: 'full_name', header: 'Name' },
        { key: 'email',     header: 'Email' },
        { key: 'role',      header: 'Role',
          render: (r) => <span className={`pill ${ROLE_CLS[r.role] || 'pill-light'}`}>{r.role_display}</span> },
        { key: 'branch',    header: 'Branch(es)', render: renderBranches },
        { key: 'is_active', header: 'Status',
          render: (r) => <span className={`pill ${r.is_active ? 'pill-success' : 'pill-muted'}`}>
                            {r.is_active ? 'Active' : 'Inactive'}
                         </span> },
    ];

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label">Organisation</div>
                <h1 className="name">Users</h1>
                <p className="tag">Admins, managers and staff with full role-based access management.</p>
            </section>

            <DataTable
                columns={columns}
                rows={data.data}
                total={data.pagination.total}
                page={data.pagination.page}
                pages={data.pagination.pages}
                perPage={data.pagination.perPage}
                onPage={setPage}
                onPerPage={(v) => { setPage(1); setPerPage(v); }}
                searchValue={q}
                onSearch={(v) => { setPage(1); setQ(v); }}
                loading={busy}
                actions={(row) => (
                    <>
                        <button className="dt-row-btn" onClick={() => openEdit(row)}>
                            <IconEdit size={12}/> Edit
                        </button>
                        <button className="dt-row-btn danger" onClick={() => setConfirm({ open: true, row })}>
                            <IconTrash size={12}/> Delete
                        </button>
                    </>
                )}
                rightSlot={
                    <div className="dt-toolbar">
                        <div style={{ minWidth: 170 }}>
                            <SearchableSelect
                                multi
                                value={statusFilter}
                                onChange={(v) => { setPage(1); setStatusF(v); }}
                                options={STATUS_OPTIONS}
                                placeholder="All statuses"
                            />
                        </div>
                        <div style={{ minWidth: 220 }}>
                            <SearchableSelect
                                multi
                                value={branchFilter}
                                onChange={(v) => { setPage(1); setBrF(v); }}
                                options={branchOptions}
                                placeholder="All branches"
                            />
                        </div>
                        <button className="btn btn-ghost" onClick={() => setBulkOpen(true)}
                                style={{ padding: '10px 14px', fontSize: 11 }}>
                            <IconUpload size={13}/> Bulk
                        </button>
                        <button className="btn btn-ghost"
                                onClick={() => orgApi.usersExport()
                                    .catch((err) => toast.error(getApiErrorMessage(err, 'Export failed.')))}
                                style={{ padding: '10px 14px', fontSize: 11 }}>
                            <IconDownload size={13}/> Export
                        </button>
                        <button className="btn btn-primary" onClick={openAdd}
                                style={{ padding: '10px 16px', fontSize: 11 }}>
                            <IconPlus size={13}/> Add User
                        </button>
                    </div>
                }
            />

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit User' : 'Add User'}
                sub={drawer.editing ? `Editing ${drawer.editing.email}` : 'All fields are required.'}
                onClose={close}
                width={500}
                footer={
                    <>
                        <button className="btn btn-ghost" onClick={close} disabled={saving}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconX size={13}/> Cancel
                        </button>
                        <button className="btn btn-primary" onClick={onSubmit} disabled={saving}
                                style={{ padding: '11px 22px', fontSize: 12 }}>
                            <IconCheck size={13}/> {saving ? 'Saving...' : 'Save'}
                        </button>
                    </>
                }
            >
                <form onSubmit={onSubmit} className="drawer-form">
                    {/* d-field is now <div> wherever a SearchableSelect lives - using
                        <label> caused the browser to re-dispatch panel clicks to the
                        trigger button, closing the panel. */}
                    <div className="d-field">
                        <span>Role</span>
                        <SearchableSelect
                            value={form.role}
                            onChange={handleRoleChange}
                            options={formRoleOptions}
                            error={errors.role}
                            allowClear={false}
                        />
                    </div>

                    {isEmployeeRole(form.role) && (
                        <>
                            <label className="d-field">
                                <span>Employee Code</span>
                                <input type="text" value={form.emp_code} onChange={onText('emp_code')}
                                       placeholder="e.g. EMP004" style={{ textTransform: 'uppercase' }} />
                                {errors.emp_code && <em>{errors.emp_code}</em>}
                            </label>
                            <div className="d-field">
                                <span>
                                    {allowsMultiBranch(form.role)
                                        ? 'Branch Access (multi-select)'
                                        : 'Branch Access'}
                                </span>
                                <SearchableSelect
                                    multi={allowsMultiBranch(form.role)}
                                    value={allowsMultiBranch(form.role) ? form.branch_ids : (form.branch_ids[0] || '')}
                                    onChange={(v) => {
                                        const next = allowsMultiBranch(form.role)
                                            ? v
                                            : (v ? [v] : []);
                                        setForm((f) => ({ ...f, branch_ids: next }));
                                        if (errors.branch_ids) setErrors((er) => ({ ...er, branch_ids: undefined }));
                                    }}
                                    options={branchOptions}
                                    placeholder={allowsMultiBranch(form.role) ? 'Select one or more branches...' : 'Select branch...'}
                                    error={errors.branch_ids}
                                />
                            </div>
                        </>
                    )}

                    <label className="d-field">
                        <span>Name</span>
                        <input type="text" value={form.full_name} onChange={onText('full_name')}
                               placeholder="Full name" />
                        {errors.full_name && <em>{errors.full_name}</em>}
                    </label>

                    <label className="d-field">
                        <span>Email ID</span>
                        <input type="email" value={form.email} onChange={onText('email')}
                               placeholder="user@sunaar.com" autoComplete="off" />
                        {errors.email && <em>{errors.email}</em>}
                    </label>

                    <label className="d-field">
                        <span>{drawer.editing ? 'New Password (optional)' : 'Password'}</span>
                        <PasswordInput
                            value={form.password}
                            onChange={onText('password')}
                            placeholder="At least 8 characters"
                            autoComplete="new-password"
                        />
                        {errors.password && <em>{errors.password}</em>}
                    </label>
                    <label className="d-field">
                        <span>Confirm Password</span>
                        <PasswordInput
                            value={form.password2}
                            onChange={onText('password2')}
                            placeholder="Re-enter password"
                            autoComplete="new-password"
                        />
                        {errors.password2 && <em>{errors.password2}</em>}
                    </label>
                </form>
            </FormDrawer>

            <BulkUploadDialog
                open={bulkOpen}
                title="Bulk Upload - Users"
                templateNote="Only 4 columns are required. Imported users are created as inactive. Edit each user to set role, branch and activation status."
                acceptedColumns={['Employee Code', 'Name', 'Email', 'Password']}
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
