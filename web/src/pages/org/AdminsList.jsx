import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { FormDrawer }    from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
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
    IconPlus, IconDownload, IconCheck, IconX,
    IconEdit, IconTrash, IconRefresh, IconUserX,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN } from '../../utils/numberFormat.js';

import '../../styles/org-pages.css';

/* Admins are not branch-scoped and carry no employee code, so this page is
   deliberately narrower than Users: no branch picker, no emp code, no bulk
   import. Only a Super Admin can reach it (route + API both gate on it). */
const ROLE_OPTIONS = [
    { value: 'super_admin', label: 'Super Admin' },
    { value: 'admin',       label: 'Admin'       },
];

const STATUS_OPTIONS = [
    { value: 'true',  label: 'Active'   },
    { value: 'false', label: 'Inactive' },
];

const EMPTY = {
    full_name: '',
    email: '',
    password: '',
    password2: '',
    role: 'admin',
    is_active: true,
};

const initialsOf = (name) => {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    return parts.slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'A';
};

const fmtDateTime = (v) => (v ? new Date(v).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

const roleLabel = (value) => ROLE_OPTIONS.find((role) => role.value === value)?.label || value || '-';
const statusLabel = (value) => (value === true || value === 'true' ? 'Active' : 'Inactive');

const validate = (admin, { isEdit = false } = {}) => {
    const errors = {};
    if (!admin.full_name?.trim()) errors.full_name = 'Name is required.';
    if (!admin.email?.trim()) errors.email = 'Email is required.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(admin.email)) errors.email = 'Enter a valid email.';
    if (!admin.role) errors.role = 'Role is required.';

    if (!isEdit || admin.password) {
        if (!admin.password) errors.password = 'Password is required.';
        else if (admin.password.length < 8) errors.password = 'Min 8 characters.';
        else if (!/[A-Z]/.test(admin.password)) errors.password = 'Need an uppercase letter.';
        else if (!/[a-z]/.test(admin.password)) errors.password = 'Need a lowercase letter.';
        else if (!/[0-9]/.test(admin.password)) errors.password = 'Need a number.';
        if (admin.password !== admin.password2) errors.password2 = 'Passwords do not match.';
    }
    return errors;
};

/* ─── Single admin row (grid table) with expandable detail ──────────── */

const AdminRow = ({ row, isOpen, onToggle, onEdit, onDelete, onToggleActive, toggleBusy, isSelf, roleText }) => {
    const detailId = `admin-${row.id}-detail`;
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
                        {isSelf && <span>You</span>}
                    </span>
                </span>
                <span role="cell" className="orgx-celltext hide-sm" title={row.email}>{row.email || '—'}</span>
                <span role="cell" className="hide-sm">
                    <span className="orgx-chip orgx-chip--indigo">{roleText}</span>
                </span>
                <span role="cell" className="orgx-celltext hide-md" title={fmtDateTime(row.last_login_at)}>
                    {fmtDateTime(row.last_login_at)}
                </span>
                <span role="cell">
                    <span className={`orgx-state ${row.is_active ? 'orgx-state--on' : 'orgx-state--off'}`}>
                        <span className="orgx-state__dot" aria-hidden />
                        {row.is_active ? 'Active' : 'Inactive'}
                    </span>
                </span>
                <span role="cell" className="orgx-acts" onClick={(e) => e.stopPropagation()}>
                    {/* Self-deactivate and self-delete are refused by the API too —
                        hiding the buttons just avoids offering a dead action. */}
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
                        title="Edit admin"
                        aria-label={`Edit ${row.full_name}`}
                        onClick={() => onEdit(row)}
                    >
                        <IconEdit size={13} />
                    </AppButton>
                    {!isSelf && (
                        <AppButton variant="ghost" contentLayout="grid"
                            type="button"
                            className="orgx-act orgx-act--danger"
                            title="Delete admin"
                            aria-label={`Delete ${row.full_name}`}
                            onClick={() => onDelete(row)}
                        >
                            <IconTrash size={13} />
                        </AppButton>
                    )}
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
                                    <dd><span className="orgx-chip orgx-chip--indigo">{roleText}</span></dd>
                                </div>
                                <div>
                                    <dt>Last sign-in</dt>
                                    <dd>{fmtDateTime(row.last_login_at)}</dd>
                                </div>
                                <div>
                                    <dt>Added</dt>
                                    <dd>{row.created_at ? new Date(row.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—'}</dd>
                                </div>
                            </dl>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export const AdminsList = () => {
    const { user: me } = useAuth();

    usePageHeaderSet({
        label: 'Organisation',
        title: 'Admins',
        tag: 'Manage Admin and Super Admin accounts.',
    });

    const [q, setQ]                  = useState('');
    const [statusFilter, setStatusF] = useState([]);
    const [roleFilter, setRoleF]     = useState([]);
    const [page, setPage]            = useState(1);
    const [drawer, setDrawer]        = useState({ open: false, editing: null });
    const [form, setForm]            = useState(EMPTY);
    /* Snapshot the form AS SEEDED when the drawer opens (setForm and
       setDrawer are batched in the same handler, so this render already
       holds the seeded values). Dirty then means the operator actually
       typed — closing a drawer they only looked at does not nag them. */
    const [formBase, setFormBase] = useState(EMPTY);
    useEffect(() => { if (drawer.open) setFormBase(form); }, [drawer.open]);
    const formDirty = JSON.stringify(form) !== JSON.stringify(formBase);
    const [touched, setTouched]      = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving]        = useState(false);
    const [confirm, setConfirm]      = useState({ open: false, row: null });
    const [delBusy, setDelBusy]      = useState(false);
    const [toggleKey, setToggleKey]  = useState(null);
    const [openIds, setOpenIds]      = useState(() => new Set());
    const mutationRef = useRef(false);
    const [saveError, setSaveError] = useState('');
    const [deleteError, setDeleteError] = useState('');
    const [actionError, setActionError] = useState('');

    const errors = useMemo(() => validate(form, { isEdit: !!drawer.editing }), [form, drawer.editing]);
    const showErr = (key) => ((touched[key] || submitAttempted) ? errors[key] : undefined);
    const isValid = Object.keys(errors).length === 0;

    useEffect(() => {
        if (!drawer.open) {
            setTouched({});
            setSubmitAttempted(false);
        }
    }, [drawer.open]);

    const listQ = useApiQuery(
        ['org', 'admins', { q, statusFilter, roleFilter, page, perPage: PAGINATION_PAGE_SIZE }],
        () => orgApi.adminsList({
            q,
            is_active: statusFilter,
            role: roleFilter,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }),
        { placeholderData: (prev) => prev },
    );
    const data = listQ.data ?? {
        data: [],
        pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    };
    const busy = listQ.isFetching;
    const loadError = listQ.error || '';
    const load = listQ.refetch;

    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

    /* Deletes and filters can shrink the last page — reconcile only once the
       controlled request settles, so placeholder data can't walk the page back
       while the next result is still in flight. */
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

    const setStatusFilter = (next) => { setPage(1); setStatusF(next); };
    const setRoleFilter   = (next) => { setPage(1); setRoleF(next); };

    const toggleOpen = (id) => setOpenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });

    const updateField = (key) => (value) => setForm((current) => ({ ...current, [key]: value }));
    const touchField = (key) => () => setTouched((current) => (
        current[key] ? current : { ...current, [key]: true }
    ));

    const isSelfRow = (row) => !!me?.email && String(row.email).toLowerCase() === String(me.email).toLowerCase();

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
        setDrawer({ open: true, editing: row });
        setForm({
            ...EMPTY,
            full_name: row.full_name || '',
            email: row.email || '',
            role: row.role,
            is_active: row.is_active !== false,
        });
        setTouched({});
        setSubmitAttempted(false);
    };

    const close = () => { if (!mutationRef.current) setDrawer({ open: false, editing: null }); };

    const onSubmit = async (event) => {
        event?.preventDefault?.();
        if (mutationRef.current || !drawer.open) return;
        setSubmitAttempted(true);
        if (Object.keys(validate(form, { isEdit: !!drawer.editing })).length) return;

        const body = {
            full_name: form.full_name.trim(),
            email: form.email.trim(),
            role: form.role,
            /* New admins always start Active; edit keeps whatever the Status
               control says. Never silently re-activate on edit. */
            is_active: drawer.editing ? !!form.is_active : true,
        };
        if (form.password) body.password = form.password;

        mutationRef.current = true;
        setSaveError('');
        setSaving(true);
        try {
            if (drawer.editing) {
                await orgApi.adminUpdate(drawer.editing.id, body);
                toast.success('Admin updated.');
            } else {
                await orgApi.adminCreate(body);
                toast.success('Admin added.');
            }
            setDrawer({ open: false, editing: null });
            queryClient.invalidateQueries({ queryKey: ['org', 'admins'] });
            /* The Users register can surface admin rows too — keep it honest. */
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

    /* One-click Activate/Deactivate (reversible — no confirm). Full-row PUT:
       the update endpoint has no PATCH; password is left untouched. */
    const onToggleActive = async (row) => {
        if (mutationRef.current) return;
        mutationRef.current = true;
        setActionError('');
        setToggleKey(row.id);
        try {
            await orgApi.adminUpdate(row.id, {
                full_name: row.full_name,
                email: row.email,
                role: row.role,
                is_active: !row.is_active,
            });
            toast.success(row.is_active
                ? `${row.full_name} marked inactive — sign-in blocked.`
                : `${row.full_name} marked active.`);
            queryClient.invalidateQueries({ queryKey: ['org', 'admins'] });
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
            await orgApi.adminDelete(confirm.row.id);
            toast.success('Admin deleted.');
            setConfirm({ open: false, row: null });
            queryClient.invalidateQueries({ queryKey: ['org', 'admins'] });
        } catch (err) {
            const message = getApiErrorMessage(err, 'Delete failed.');
            setDeleteError(message);
            toast.error(message);
        } finally {
            mutationRef.current = false;
            setDelBusy(false);
        }
    };

    const rows = data.data || [];
    const hasQuery = !!q.trim();
    const hasFilters = statusFilter.length > 0 || roleFilter.length > 0;
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;

    const filterGroups = [
        {
            key: 'role',
            label: 'Role',
            shortLabel: 'Role',
            options: ROLE_OPTIONS,
            selected: roleFilter,
            onChange: setRoleFilter,
            formatValue: roleLabel,
        },
        {
            key: 'status',
            label: 'Status',
            shortLabel: 'Status',
            options: STATUS_OPTIONS,
            selected: statusFilter,
            onChange: setStatusFilter,
            formatValue: statusLabel,
        },
    ];

    return (
        <div className="page orgx">
            <EntityToolbar
                search={(
                    <AppSearchBar
                        placeholder="Search name or email…"
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        width="100%"
                    />
                )}
                actions={(
                    <>
                        <EntityFilterPopover
                            title="Filter admins"
                            triggerLabel="Filters"
                            sections={filterGroups}
                        />
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconDownload size={13} />}
                            onClick={() => orgApi.adminsExport()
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
                            Add Admin
                        </AppButton>
                    </>
                )}
            />

            <EntityActiveFilters groups={filterGroups} />
            {actionError && <p className="app-field__error" role="alert">{actionError}</p>}

            <SectionCard
                id="orgx-admins-list"
                title="Admins"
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
                        ariaControls="orgx-admins-list"
                        ariaLabel="Admin list pagination"
                    />
                )}
            >
                {showSkeleton && <BrandLoader label="Loading admins…" className="orgx-loader" />}
                {showError && (
                    <EntityEmptyState
                        title="Could not load admins"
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
                        title={hasQuery || hasFilters ? 'No admins match your filters' : 'No admins added yet'}
                        hint={hasQuery || hasFilters
                            ? 'Try a shorter search term or clear one of the filters above.'
                            : 'Add an Admin account to share organisation-wide access.'}
                        action={!hasQuery && !hasFilters ? (
                            <AppButton
                                variant="primary"
                                size="sm"
                                icon={<IconPlus size={13} />}
                                onClick={openAdd}
                            >
                                Add Admin
                            </AppButton>
                        ) : null}
                    />
                )}
                {rows.length > 0 && (
                    <div
                        className={`orgx-list orgx-list--admins${busy ? ' is-busy' : ''}`}
                        role="table"
                        aria-label="Admins"
                        aria-busy={busy || undefined}
                    >
                        <div className="orgx-gr orgx-gr--head" role="row">
                            <span role="columnheader">Admin</span>
                            <span role="columnheader" className="hide-sm">Email</span>
                            <span role="columnheader" className="hide-sm">Role</span>
                            <span role="columnheader" className="hide-md">Last Sign-in</span>
                            <span role="columnheader">Status</span>
                            <span role="columnheader" className="col-end">Actions</span>
                        </div>
                        {rows.map((row) => (
                            <AdminRow
                                key={row.id}
                                row={row}
                                isOpen={openIds.has(row.id)}
                                onToggle={() => toggleOpen(row.id)}
                                onEdit={openEdit}
                                onDelete={(r) => { if (!mutationRef.current) { setDeleteError(''); setConfirm({ open: true, row: r }); } }}
                                onToggleActive={onToggleActive}
                                toggleBusy={toggleKey === row.id}
                                isSelf={isSelfRow(row)}
                                roleText={row.role_display || roleLabel(row.role)}
                            />
                        ))}
                    </div>
                )}
            </SectionCard>

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit admin' : 'Add admin'}
                sub={drawer.editing ? `Editing ${drawer.editing.email}` : 'Create an account with organisation-wide access.'}
                onClose={close}
                isDirty={drawer.open && formDirty && !mutationRef.current}
                discardMessage="This admin form has unsaved changes. Closing now will lose them."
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
                                {saving ? 'Saving...' : drawer.editing ? 'Save changes' : 'Add admin'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                {saveError && <p className="app-field__error" role="alert">{saveError}</p>}
                <form onSubmit={onSubmit} className="drawer-form" noValidate aria-busy={saving || undefined} inert={saving ? '' : undefined}>
                    <AppDropdown
                        label="Role"
                        required
                        value={form.role}
                        onChange={(value) => {
                            setForm((current) => ({ ...current, role: value }));
                            setTouched((current) => ({ ...current, role: true }));
                        }}
                        options={ROLE_OPTIONS}
                        allowClear={false}
                        error={showErr('role')}
                        /* Changing your own role would take away the very access
                           you need to change it back — the API refuses it too. */
                        disabled={!!drawer.editing && isSelfRow(drawer.editing)}
                        hint={drawer.editing && isSelfRow(drawer.editing)
                            ? 'You cannot change your own role.'
                            : undefined}
                    />

                    {drawer.editing && !isSelfRow(drawer.editing) && (
                        <AppDropdown
                            label="Status"
                            value={form.is_active ? 'true' : 'false'}
                            onChange={(value) => setForm((current) => ({ ...current, is_active: value === 'true' }))}
                            options={STATUS_OPTIONS}
                            allowClear={false}
                        />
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
                        placeholder="admin@sunaar.com"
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

            <ConfirmDialog
                open={confirm.open}
                busy={delBusy}
                title="Delete admin?"
                message={<>{confirm.row
                    ? `"${confirm.row.full_name} <${confirm.row.email}>" will be permanently deleted and can no longer sign in.`
                    : ''}{deleteError && <p className="app-field__error" role="alert">{deleteError}</p>}</>}
                confirmLabel="Delete"
                onCancel={() => !mutationRef.current && setConfirm({ open: false, row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

export default AdminsList;
