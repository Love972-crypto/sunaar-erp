import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { FormDrawer }       from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog }    from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import {
    AppButton,
    AppDropdown,
    AppInput,
    BrandLoader,
    EntityActiveFilters,
    EntityEmptyState,
    EntityFilterPopover,
    EntityToolbar,
    AppPagination,
    SectionCard,
    AppSearchBar,
} from '../../components/shared/index.js';
import {
    IconPlus, IconUpload, IconDownload, IconCheck, IconX,
    IconEdit, IconTrash, IconSearch, IconRefresh, IconUserX,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN } from '../../utils/numberFormat.js';

import '../../styles/org-pages.css';

const ROLE_OPTIONS = [
    { value: 'super_admin',    label: 'Super Admin'    },
    { value: 'admin',          label: 'Admin'          },
    { value: 'inventory',      label: 'Inventory'      },
    { value: 'branch_manager', label: 'Branch Manager' },
    { value: 'manager',        label: 'Manager'        },
    { value: 'floor_manager',  label: 'Floor Manager'  },
    { value: 'user',           label: 'User'           },
];

const STATUS_OPTIONS = [
    { value: 'true',  label: 'Active'   },
    { value: 'false', label: 'Inactive' },
];

/* Role chip tones — soft tints, never loud (owner mandate). */
const ROLE_TONE = {
    super_admin: 'indigo',
    admin: 'indigo',
    branch_manager: 'violet',
    manager: 'violet',
    floor_manager: 'violet',
    user: 'slate',
    vendor: 'amber',
    inventory: 'teal',
};

const initialsOf = (name) => {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    const chars = parts.slice(0, 2).map((part) => part[0]).join('');
    return chars.toUpperCase() || 'U';
};

const isEmployeeRole = (role) => ['branch_manager', 'manager', 'floor_manager', 'inventory', 'user'].includes(role);
const allowsMultiBranch = (role) => ['branch_manager', 'inventory'].includes(role);

const EMPTY = {
    emp_code: '',
    full_name: '',
    email: '',
    password: '',
    password2: '',
    role: 'user',
    branch_ids: [],
    is_active: true,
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

const branchListOf = (row) => {
    if (Array.isArray(row.branches) && row.branches.length) return row.branches;
    return row.branch_code
        ? [{ id: row.branch_id ?? row.branch_code, code: row.branch_code, name: row.branch_name }]
        : [];
};

const branchFullList = (row) => {
    if (Array.isArray(row.branches) && row.branches.length) {
        return row.branches.map((branch) => `${branch.code} - ${branch.name || branch.city || ''}`.trim()).join(', ');
    }
    return row.branch_code ? `${row.branch_code} - ${row.branch_name || ''}`.trim() : '-';
};

/* Branch access cell — first two codes as soft chips, "+N" for the rest
 * (full list in the tooltip and in the expanded panel). */
const BranchChips = ({ row }) => {
    const list = branchListOf(row);
    if (!list.length) return <span className="orgx-muted">—</span>;
    return (
        <span className="orgx-codes" title={branchFullList(row)}>
            {list.slice(0, 2).map((branch) => (
                <span key={branch.id ?? branch.code} className="sov-code sov-code--soft">{branch.code}</span>
            ))}
            {list.length > 2 && <span className="sov-code sov-code--soft">+{list.length - 2}</span>}
        </span>
    );
};

/* ─── Single user row (grid table) with expandable detail ───────────── */

const UserRow = ({ row, isOpen, onToggle, onEdit, onDelete, onToggleActive, toggleBusy, isSelf, roleText }) => {
    const rowKey = `${row.account_type}-${row.id}`;
    const detailId = `user-${rowKey}-detail`;
    const tone = ROLE_TONE[row.role] || 'slate';
    return (
        <div className={`orgx-rg${isOpen ? ' is-open' : ''}`}>
            <div
                className="orgx-gr orgx-gr--row"
                role="row"
                tabIndex={0}
                aria-expanded={isOpen}
                aria-controls={detailId}
                onClick={onToggle}
                onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); }
                }}
            >
                <span role="cell" className="orgx-who">
                    <span className="orgx-ava" aria-hidden>{initialsOf(row.full_name)}</span>
                    <span className="orgx-cellmain">
                        <strong title={row.full_name}>{row.full_name || '—'}</strong>
                        {row.emp_code && <span title="Employee code">{row.emp_code}</span>}
                    </span>
                </span>
                <span role="cell" className="orgx-celltext hide-sm" title={row.email}>{row.email || '—'}</span>
                <span role="cell" className="hide-sm">
                    <span className={`orgx-chip orgx-chip--${tone}`}>{roleText}</span>
                </span>
                <span role="cell" className="hide-md">
                    <BranchChips row={row} />
                </span>
                <span role="cell">
                    <span className={`orgx-state ${row.is_active ? 'orgx-state--on' : 'orgx-state--off'}`}>
                        <span className="orgx-state__dot" aria-hidden />
                        {row.is_active ? 'Active' : 'Inactive'}
                    </span>
                </span>
                <span role="cell" className="orgx-acts" onClick={(e) => e.stopPropagation()}>
                    {!isSelf && (
                        <AppButton variant="ghost" contentLayout="grid"
                            type="button"
                            className="orgx-act"
                            disabled={toggleBusy}
                            title={row.is_active ? 'Mark inactive (blocks sign-in)' : 'Mark active'}
                            aria-label={`${row.is_active ? 'Deactivate' : 'Activate'} ${row.full_name}`}
                            onClick={() => onToggleActive(row)}
                        >
                            {row.is_active ? <IconUserX size={13} /> : <IconCheck size={13} />}
                        </AppButton>
                    )}
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="orgx-act"
                        title="Edit user"
                        aria-label={`Edit ${row.full_name}`}
                        onClick={() => onEdit(row)}
                    >
                        <IconEdit size={13} />
                    </AppButton>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="orgx-act orgx-act--danger"
                        title="Delete user"
                        aria-label={`Delete ${row.full_name}`}
                        onClick={() => onDelete(row)}
                    >
                        <IconTrash size={13} />
                    </AppButton>
                </span>
            </div>
            <AnimatePresence initial={false}>
                {isOpen && (
                    <motion.div
                        key="xp"
                        id={detailId}
                        className="orgx-xp"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
                    >
                        <div className="orgx-xp__inner">
                            <dl className="orgx-xp__grid">
                                <div>
                                    <dt>Email</dt>
                                    <dd>{row.email || '—'}</dd>
                                </div>
                                <div>
                                    <dt>Role</dt>
                                    <dd><span className={`orgx-chip orgx-chip--${tone}`}>{roleText}</span></dd>
                                </div>
                                <div>
                                    <dt>Branch access</dt>
                                    <dd>{branchFullList(row)}</dd>
                                </div>
                                <div>
                                    <dt>Employee code</dt>
                                    <dd>{row.emp_code || '—'}</dd>
                                </div>
                            </dl>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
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

    const [q, setQ]               = useState('');
    const [statusFilter, setStatusF] = useState([]);
    const [branchFilter, setBrF]   = useState([]);
    const [page, setPage]         = useState(1);
    const [drawer, setDrawer]     = useState({ open: false, editing: null });
    const [form, setForm]         = useState(EMPTY);
    /* Snapshot the form AS SEEDED when the drawer opens (setForm and
       setDrawer are batched in the same handler, so this render already
       holds the seeded values). Dirty then means the operator actually
       typed — closing a drawer they only looked at does not nag them. */
    const [formBase, setFormBase] = useState(EMPTY);
    useEffect(() => { if (drawer.open) setFormBase(form); }, [drawer.open]);
    const formDirty = JSON.stringify(form) !== JSON.stringify(formBase);
    const [touched, setTouched]   = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving]     = useState(false);
    const [confirm, setConfirm]   = useState({ open: false, row: null });
    const [delBusy, setDelBusy]   = useState(false);
    const [toggleKey, setToggleKey] = useState(null);   // row currently being (de)activated
    const [bulkOpen, setBulkOpen] = useState(false);
    const [openIds, setOpenIds]   = useState(() => new Set());
    const mutationRef = useRef(false);
    const [saveError, setSaveError] = useState('');
    const [deleteError, setDeleteError] = useState('');
    const [actionError, setActionError] = useState('');

    const errors = useMemo(() => validate(form, { isEdit: !!drawer.editing }), [form, drawer.editing]);
    const showErr = (key) => (touched[key] || submitAttempted) ? errors[key] : undefined;
    const isValid = Object.keys(errors).length === 0;

    const branchQ = useApiQuery(['org', 'branches', 'lookup'], () => orgApi.branchesLookup());
    const branches = branchQ.data || [];
    const branchError = branchQ.error || branchQ.backgroundError;
    const branchNotice = branchError ? (
        <div className="app-field__error" role="alert">
            Could not load showrooms. {branchError}{' '}
            <AppButton variant="secondary" size="sm" onClick={() => branchQ.refetch()} loading={branchQ.isFetching}>Retry showrooms</AppButton>
        </div>
    ) : null;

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

    const listQ = useApiQuery(
        ['org', 'users', {
            q,
            statusFilter,
            branchFilter,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }],
        () => orgApi.usersList({
            q,
            is_active: statusFilter,
            branch_id: branchFilter,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }),
        { placeholderData: (prev) => prev },   // keep current page visible while the next loads
    );
    const data = listQ.data ?? {
        data: [],
        pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    };
    const busy = listQ.isFetching;
    const loadError = listQ.error || '';
    const load = listQ.refetch;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

    /* Mutations and filters can shrink the last page. Reconcile only after
       the controlled request settles so placeholder data cannot move the
       page backwards while the next result is still loading. */
    useEffect(() => {
        if (!listQ.data || listQ.isFetching) return;
        const responsePage = Math.max(1, Number.parseInt(data.pagination.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(data.pagination.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) {
            setPage(validPage);
            setOpenIds(new Set());
        }
    }, [data.pagination.page, data.pagination.pages, listQ.data, listQ.isFetching, page]);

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
        if (mutationRef.current) return;
        setSaveError('');
        setDrawer({ open: true, editing: null });
        setForm(EMPTY);
        setTouched({});
        setSubmitAttempted(false);
    };

    const openEdit = (row) => {
        if (mutationRef.current) return;
        setSaveError('');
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
            is_active: row.is_active !== false,
        });
        setTouched({});
        setSubmitAttempted(false);
    };

    const close = () => {
        if (!mutationRef.current) setDrawer({ open: false, editing: null });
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
        if (mutationRef.current || !drawer.open) return;
        setSubmitAttempted(true);
        const errs = validate(form, { isEdit: !!drawer.editing });
        if (Object.keys(errs).length) return;

        const body = {
            full_name: form.full_name.trim(),
            email: form.email.trim(),
            role: form.role,
            emp_code: isEmployeeRole(form.role) ? form.emp_code.trim() : null,
            branch_ids: isEmployeeRole(form.role) ? form.branch_ids.map(Number) : [],
            /* Edit keeps the chosen status (Status control below) — new users
               always start Active. Never silently re-activate on edit. */
            is_active: drawer.editing ? !!form.is_active : true,
        };
        if (form.password) body.password = form.password;

        mutationRef.current = true;
        setSaveError('');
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
            queryClient.invalidateQueries({ queryKey: ['org', 'users'] });
        } catch (err) {
            const message = getApiErrorMessage(err, 'Save failed.');
            setSaveError(message);
            toast.error(message);
        } finally {
            mutationRef.current = false;
            setSaving(false);
        }
    };

    /* One-click Activate/Deactivate from the row (reversible — no confirm).
       Full-row PUT (the update endpoint has no PATCH); password untouched. */
    const onToggleActive = async (row) => {
        if (mutationRef.current) return;
        mutationRef.current = true;
        setActionError('');
        const key = `${row.account_type}-${row.id}`;
        setToggleKey(key);
        try {
            const branchIds = Array.isArray(row.branches) && row.branches.length
                ? row.branches.map((branch) => Number(branch.id))
                : (row.branch_id ? [Number(row.branch_id)] : []);
            await orgApi.userUpdate(row.account_type, row.id, {
                full_name: row.full_name,
                email: row.email,
                role: row.role,
                emp_code: row.emp_code || null,
                branch_ids: branchIds,
                is_active: !row.is_active,
            });
            toast.success(row.is_active
                ? `${row.full_name} marked inactive — sign-in blocked.`
                : `${row.full_name} marked active.`);
            queryClient.invalidateQueries({ queryKey: ['org', 'users'] });
        } catch (err) {
            const message = getApiErrorMessage(err, 'Status change failed.');
            setActionError(`${row.full_name}: ${message}`);
            toast.error(message);
        } finally {
            mutationRef.current = false;
            setToggleKey(null);
        }
    };

    const onDelete = async () => {
        if (mutationRef.current || !confirm.open || !confirm.row) return;
        mutationRef.current = true;
        setDeleteError('');
        setDelBusy(true);
        try {
            await orgApi.userDelete(confirm.row.account_type, confirm.row.id);
            toast.success('User deleted.');
            setConfirm({ open: false, row: null });
            queryClient.invalidateQueries({ queryKey: ['org', 'users'] });
        } catch (err) {
            const message = getApiErrorMessage(err, 'Delete failed.');
            setDeleteError(message);
            toast.error(message);
        } finally {
            mutationRef.current = false;
            setDelBusy(false);
        }
    };

    const onBulkUpload = async (file) => {
        try {
            const result = await orgApi.usersBulk(file);
            const errs = result.errors || [];
            if (result.inserted > 0) toast.success(`Inserted ${result.inserted} user(s).`);
            if (result.inserted > 0 && !errs.length) setBulkOpen(false);
            queryClient.invalidateQueries({ queryKey: ['org', 'users'] });
            return { summary: `Inserted ${result.inserted || 0} user(s). ${errs.length} row(s) not added.`, errors: errs };
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Upload failed.'));
            throw err;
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
        <div className="page orgx">
            <EntityToolbar
                search={(
                    <AppSearchBar
                        placeholder="Search name, email or employee code…"
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        width="100%"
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
            {branchNotice}
            {actionError && <p className="app-field__error" role="alert">{actionError}</p>}

            <SectionCard
                id="orgx-users-list"
                title="Users"
                sub={showSkeleton ? 'loading…' : `${fullN(data.pagination.total)} accounts`}
                footer={(
                    <AppPagination
                        page={listQ.data ? data.pagination.page : page}
                        pageCount={listQ.data ? data.pagination.pages : 0}
                        totalRecords={listQ.data ? data.pagination.total : 0}
                        onChange={(nextPage) => {
                            setOpenIds(new Set());
                            setPage(nextPage);
                        }}
                        loading={busy}
                        ariaControls="orgx-users-list"
                        ariaLabel="User list pagination"
                    />
                )}
            >
                {showSkeleton && <BrandLoader label="Loading users…" className="orgx-loader" />}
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
                        className={`orgx-list orgx-list--users${busy ? ' is-busy' : ''}`}
                        role="table"
                        aria-label="Users"
                        aria-busy={busy || undefined}
                    >
                        <div className="orgx-gr orgx-gr--head" role="row">
                            <span role="columnheader">User</span>
                            <span role="columnheader" className="hide-sm">Email</span>
                            <span role="columnheader" className="hide-sm">Role</span>
                            <span role="columnheader" className="hide-md">Branches</span>
                            <span role="columnheader">Status</span>
                            <span role="columnheader" className="col-end">Actions</span>
                        </div>
                        {rows.map((row) => (
                            <UserRow
                                key={`${row.account_type}-${row.id}`}
                                row={row}
                                isOpen={openIds.has(`${row.account_type}-${row.id}`)}
                                onToggle={() => toggleOpen(`${row.account_type}-${row.id}`)}
                                onEdit={openEdit}
                                onDelete={(r) => { if (!mutationRef.current) { setDeleteError(''); setConfirm({ open: true, row: r }); } }}
                                onToggleActive={onToggleActive}
                                toggleBusy={toggleKey === `${row.account_type}-${row.id}`}
                                isSelf={!!me?.email && String(row.email).toLowerCase() === String(me.email).toLowerCase()}
                                roleText={row.role_display || roleLabel(row.role)}
                            />
                        ))}
                    </div>
                )}
            </SectionCard>

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit user' : 'Add user'}
                sub={drawer.editing ? `Editing ${drawer.editing.email}` : 'Create a staff account and assign access.'}
                onClose={close}
                isDirty={drawer.open && formDirty && !mutationRef.current}
                discardMessage="This user form has unsaved changes. Closing now will lose them."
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
                {saveError && <p className="app-field__error" role="alert">{saveError}</p>}
                {branchNotice}
                <form onSubmit={onSubmit} className="drawer-form" noValidate aria-busy={saving || undefined} inert={saving ? '' : undefined}>
                    <AppDropdown
                        label="Role"
                        required
                        value={form.role}
                        onChange={handleRoleChange}
                        options={formRoleOptions}
                        allowClear={false}
                        error={showErr('role')}
                    />

                    {drawer.editing && (
                        <AppDropdown
                            label="Status"
                            value={form.is_active ? 'true' : 'false'}
                            onChange={(value) => setForm((current) => ({ ...current, is_active: value === 'true' }))}
                            options={STATUS_OPTIONS}
                            allowClear={false}
                        />
                    )}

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
                message={<>{confirm.row ? `"${confirm.row.full_name} <${confirm.row.email}>" will be permanently deleted.` : ''}{deleteError && <p className="app-field__error" role="alert">{deleteError}</p>}</>}
                confirmLabel="Delete"
                onCancel={() => !mutationRef.current && setConfirm({ open: false, row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

export default UsersList;
