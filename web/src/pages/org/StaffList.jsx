import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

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
    IconEdit, IconTrash, IconRefresh, IconUserX,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN } from '../../utils/numberFormat.js';

import '../../styles/org-pages.css';

/* Floor Managers moved to Users in 2026-09 — they log in now. Only
   Other Staff remains a non-login roster row. floor_manager is still a
   legal staff_role in the DB and still renders (see ROLE_TONE) so any
   row that predates the move is visible rather than silently blank. */
const ROLE_OPTIONS = [
    { value: 'other_staff',   label: 'Other Staff'   },
    /* Kept even though Floor Managers are Users now: rows still exist here
       until migrate-floor-managers.mjs runs, and without this option editing
       one shows an empty required Role whose only choice re-classes them onto
       the Other Staff incentive ladder. staff_role is payout math. */
    { value: 'floor_manager', label: 'Floor Manager (legacy)' },
];

const STATUS_OPTIONS = [
    { value: 'true',  label: 'Active'   },
    { value: 'false', label: 'Inactive' },
];

/* Soft tints, never loud (owner mandate). */
const ROLE_TONE = { floor_manager: 'violet', other_staff: 'slate' };

const initialsOf = (name) => {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    const chars = parts.slice(0, 2).map((part) => part[0]).join('');
    return chars.toUpperCase() || 'S';
};

const EMPTY = {
    emp_code: '',
    full_name: '',
    staff_role: 'other_staff',
    branch_id: '',
    is_active: true,
};

const validate = (s) => {
    const errors = {};
    if (!s.full_name?.trim()) errors.full_name = 'Name is required.';
    if (!s.emp_code?.trim())  errors.emp_code = 'Employee code is required.';
    if (!s.staff_role)        errors.staff_role = 'Role is required.';
    if (!s.branch_id)         errors.branch_id = 'Showroom is required.';
    return errors;
};

const roleLabel   = (value) => ROLE_OPTIONS.find((r) => r.value === value)?.label || value || '-';
const branchTextOf = (row) => row.branch_code ? `${row.branch_code} - ${row.branch_name || ''}`.trim() : '—';

/* ─── Single staff row (grid) with expandable detail ────────────────── */
const StaffRow = ({ row, isOpen, onToggle, onEdit, onDelete, onToggleActive, toggleBusy }) => {
    const detailId = `staff-${row.id}-detail`;
    const tone = ROLE_TONE[row.staff_role] || 'slate';
    return (
        <div className={`orgx-rg${isOpen ? ' is-open' : ''}`}>
            <div
                className="orgx-gr orgx-gr--row"
                role="row"
                tabIndex={0}
                aria-expanded={isOpen}
                aria-controls={detailId}
                onClick={onToggle}
                onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onToggle(); } }}
            >
                <span role="cell" className="orgx-who">
                    <span className="orgx-ava" aria-hidden>{initialsOf(row.full_name)}</span>
                    <span className="orgx-cellmain">
                        <strong title={row.full_name}>{row.full_name || '—'}</strong>
                        {row.emp_code && <span title="Employee code">{row.emp_code}</span>}
                    </span>
                </span>
                <span role="cell" className="hide-sm">
                    <span className={`orgx-chip orgx-chip--${tone}`}>{row.role_display || roleLabel(row.staff_role)}</span>
                </span>
                <span role="cell" className="hide-md">
                    {row.branch_code
                        ? <span className="orgx-codes" title={branchTextOf(row)}><span className="sov-code sov-code--soft">{row.branch_code}</span></span>
                        : <span className="orgx-muted">—</span>}
                </span>
                <span role="cell">
                    <span className={`orgx-state ${row.is_active ? 'orgx-state--on' : 'orgx-state--off'}`}>
                        <span className="orgx-state__dot" aria-hidden />
                        {row.is_active ? 'Active' : 'Inactive'}
                    </span>
                </span>
                <span role="cell" className="orgx-acts" onClick={(e) => e.stopPropagation()}>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="orgx-act"
                        disabled={toggleBusy}
                        title={row.is_active ? 'Mark inactive (drops from incentive & scoring)' : 'Mark active'}
                        aria-label={`${row.is_active ? 'Deactivate' : 'Activate'} ${row.full_name}`}
                        onClick={() => onToggleActive(row)}
                    >
                        {row.is_active ? <IconUserX size={13} /> : <IconCheck size={13} />}
                    </AppButton>
                    <AppButton variant="ghost" contentLayout="grid" type="button" className="orgx-act" title="Edit staff" aria-label={`Edit ${row.full_name}`} onClick={() => onEdit(row)}>
                        <IconEdit size={13} />
                    </AppButton>
                    <AppButton variant="ghost" contentLayout="grid" type="button" className="orgx-act orgx-act--danger" title="Delete staff" aria-label={`Delete ${row.full_name}`} onClick={() => onDelete(row)}>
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
                                <div><dt>Employee code</dt><dd>{row.emp_code || '—'}</dd></div>
                                <div><dt>Role</dt><dd><span className={`orgx-chip orgx-chip--${tone}`}>{row.role_display || roleLabel(row.staff_role)}</span></dd></div>
                                <div><dt>Showroom</dt><dd>{branchTextOf(row)}</dd></div>
                                <div><dt>Status</dt><dd>{row.is_active ? 'Active' : 'Inactive'}</dd></div>
                            </dl>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export const StaffList = () => {
    usePageHeaderSet({
        label: 'Organisation',
        title: 'Staff',
        tag: 'Other Staff (no login) — for incentive & scoring. Floor Managers are under Users.',
    });

    const [q, setQ]               = useState('');
    const [statusFilter, setStatusF] = useState([]);
    const [roleFilter, setRoleF]  = useState([]);
    const [branchFilter, setBrF]  = useState([]);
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

    const errors = useMemo(() => validate(form), [form]);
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
    useEffect(() => { if (!drawer.open) { setTouched({}); setSubmitAttempted(false); } }, [drawer.open]);

    const branchOptions = useMemo(
        () => branches.map((b) => ({ value: b.id, label: `${b.code} - ${b.name || b.city || ''}`.trim() })),
        [branches],
    );
    const branchLabel = (value) => branchOptions.find((b) => String(b.value) === String(value))?.label || value;

    const listQ = useApiQuery(
        ['org', 'staff', { q, statusFilter, roleFilter, branchFilter, page, perPage: PAGINATION_PAGE_SIZE }],
        () => orgApi.staffList({
            q,
            is_active: statusFilter,
            role: roleFilter,
            branch_id: branchFilter,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }),
        { placeholderData: (prev) => prev },   // keep current page visible while the next loads
    );
    const data = listQ.data ?? { data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE } };
    const busy = listQ.isFetching;
    const loadError = listQ.error || '';
    const load = listQ.refetch;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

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
    const setBranchFilter = (next) => { setPage(1); setBrF(next); };

    const toggleOpen = (id) => setOpenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const updateField = (key) => (value) => {
        const nextValue = key === 'emp_code' ? String(value || '').toUpperCase() : value;
        setForm((current) => ({ ...current, [key]: nextValue }));
    };
    const touchField = (key) => () => setTouched((current) => (current[key] ? current : { ...current, [key]: true }));

    const openAdd = () => { if (mutationRef.current) return; setSaveError(''); setDrawer({ open: true, editing: null }); setForm(EMPTY); setTouched({}); setSubmitAttempted(false); };
    const openEdit = (row) => {
        if (mutationRef.current) return;
        setSaveError('');
        setDrawer({ open: true, editing: row });
        setForm({
            emp_code: row.emp_code || '',
            full_name: row.full_name || '',
            staff_role: row.staff_role || 'other_staff',
            branch_id: row.branch_id || '',
            is_active: row.is_active !== false,
        });
        setTouched({}); setSubmitAttempted(false);
    };
    const close = () => { if (!mutationRef.current) setDrawer({ open: false, editing: null }); };

    const onSubmit = async (event) => {
        event?.preventDefault?.();
        if (mutationRef.current || !drawer.open) return;
        setSubmitAttempted(true);
        if (Object.keys(validate(form)).length) return;
        const body = {
            emp_code: form.emp_code.trim(),
            full_name: form.full_name.trim(),
            staff_role: form.staff_role,
            branch_id: Number(form.branch_id),
            is_active: !!form.is_active,
        };
        mutationRef.current = true;
        setSaveError('');
        setSaving(true);
        try {
            if (drawer.editing) { await orgApi.staffUpdate(drawer.editing.id, body); toast.success('Staff updated.'); }
            else                { await orgApi.staffCreate(body); toast.success('Staff added.'); }
            setDrawer({ open: false, editing: null });
            queryClient.invalidateQueries({ queryKey: ['org', 'staff'] });
        } catch (err) {
            const message = getApiErrorMessage(err, 'Save failed.');
            setSaveError(message);
            toast.error(message);
        } finally { mutationRef.current = false; setSaving(false); }
    };

    /* One-click Activate/Deactivate from the row (reversible — no confirm).
       Full-row PUT (no PATCH); inactive staff drop out of the incentive &
       scoring rosters (computeStaffPayout filters is_active). */
    const onToggleActive = async (row) => {
        if (mutationRef.current) return;
        mutationRef.current = true;
        setActionError('');
        setToggleKey(row.id);
        try {
            await orgApi.staffUpdate(row.id, {
                emp_code: row.emp_code,
                full_name: row.full_name,
                staff_role: row.staff_role,
                branch_id: Number(row.branch_id),
                is_active: !row.is_active,
            });
            toast.success(row.is_active
                ? `${row.full_name} marked inactive — dropped from incentive & scoring.`
                : `${row.full_name} marked active.`);
            queryClient.invalidateQueries({ queryKey: ['org', 'staff'] });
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
            await orgApi.staffDelete(confirm.row.id);
            toast.success('Staff deleted.');
            setConfirm({ open: false, row: null });
            queryClient.invalidateQueries({ queryKey: ['org', 'staff'] });
        } catch (err) {
            const message = getApiErrorMessage(err, 'Delete failed.');
            setDeleteError(message);
            toast.error(message);
        } finally { mutationRef.current = false; setDelBusy(false); }
    };

    const onBulkUpload = async (file) => {
        try {
            const result = await orgApi.staffBulk(file);
            const errs = result.errors || [];
            if (result.inserted > 0) toast.success(`Inserted ${result.inserted} staff member(s).`);
            if (result.inserted > 0 && !errs.length) setBulkOpen(false);
            queryClient.invalidateQueries({ queryKey: ['org', 'staff'] });
            return { summary: `Inserted ${result.inserted || 0} staff member(s). ${errs.length} row(s) not added.`, errors: errs };
        } catch (err) { toast.error(getApiErrorMessage(err, 'Upload failed.')); throw err; }
    };

    const rows = data.data || [];
    const hasQuery = !!q.trim();
    const hasFilters = statusFilter.length > 0 || roleFilter.length > 0 || branchFilter.length > 0;
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;

    const filterGroups = [
        { key: 'status', label: 'Status', shortLabel: 'Status', options: STATUS_OPTIONS, selected: statusFilter, onChange: setStatusFilter, formatValue: (v) => (v === 'true' ? 'Active' : 'Inactive') },
        { key: 'role',   label: 'Role',   shortLabel: 'Role',   options: ROLE_OPTIONS,   selected: roleFilter,   onChange: setRoleFilter,   formatValue: roleLabel },
        { key: 'branch', label: 'Showroom', shortLabel: 'Showroom', options: branchOptions, selected: branchFilter, onChange: setBranchFilter, formatValue: branchLabel },
    ];

    return (
        <div className="page orgx">
            <EntityToolbar
                search={(
                    <AppSearchBar
                        placeholder="Search name or employee code…"
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        width="100%"
                    />
                )}
                actions={(
                    <>
                        <EntityFilterPopover title="Filter staff" triggerLabel="Filters" sections={filterGroups} />
                        <AppButton variant="secondary" size="sm" icon={<IconUpload size={13} />} onClick={() => setBulkOpen(true)}>Bulk</AppButton>
                        <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />}
                            onClick={() => orgApi.staffExport().catch((err) => toast.error(getApiErrorMessage(err, 'Export failed.')))}>Export</AppButton>
                        <AppButton variant="primary" size="sm" icon={<IconPlus size={13} />} onClick={openAdd}>Add Staff</AppButton>
                    </>
                )}
            />

            <EntityActiveFilters groups={filterGroups} />
            {branchNotice}
            {actionError && <p className="app-field__error" role="alert">{actionError}</p>}

            <SectionCard
                id="orgx-staff-list"
                title="Staff"
                sub={showSkeleton ? 'loading…' : `${fullN(data.pagination.total)} staff`}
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
                        ariaControls="orgx-staff-list"
                        ariaLabel="Staff list pagination"
                    />
                )}
            >
                {showSkeleton && <BrandLoader label="Loading staff…" className="orgx-loader" />}
                {showError && (
                    <EntityEmptyState
                        title="Could not load staff"
                        hint={loadError}
                        action={<AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>Retry</AppButton>}
                    />
                )}
                {showEmpty && (
                    <EntityEmptyState
                        title={hasQuery || hasFilters ? 'No staff match your filters' : 'No staff added yet'}
                        hint={hasQuery || hasFilters
                            ? 'Try a shorter search term or clear one of the filters above.'
                            : 'Add Other Staff here. RSO, Manager and Floor Manager are login accounts — add them under Users.'}
                        action={!hasQuery && !hasFilters ? (
                            <AppButton variant="primary" size="sm" icon={<IconPlus size={13} />} onClick={openAdd}>Add Staff</AppButton>
                        ) : null}
                    />
                )}
                {rows.length > 0 && (
                    <div className={`orgx-list orgx-list--users${busy ? ' is-busy' : ''}`} role="table" aria-label="Staff" aria-busy={busy || undefined}>
                        <div className="orgx-gr orgx-gr--head" role="row">
                            <span role="columnheader">Staff</span>
                            <span role="columnheader" className="hide-sm">Role</span>
                            <span role="columnheader" className="hide-md">Showroom</span>
                            <span role="columnheader">Status</span>
                            <span role="columnheader" className="col-end">Actions</span>
                        </div>
                        {rows.map((row) => (
                            <StaffRow
                                key={row.id}
                                row={row}
                                isOpen={openIds.has(row.id)}
                                onToggle={() => toggleOpen(row.id)}
                                onEdit={openEdit}
                                onDelete={(r) => { if (!mutationRef.current) { setDeleteError(''); setConfirm({ open: true, row: r }); } }}
                                onToggleActive={onToggleActive}
                                toggleBusy={toggleKey === row.id}
                            />
                        ))}
                    </div>
                )}
            </SectionCard>

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit staff' : 'Add staff'}
                sub={drawer.editing ? `Editing ${drawer.editing.full_name}` : 'Other Staff (no login account).'}
                onClose={close}
                isDirty={drawer.open && formDirty && !mutationRef.current}
                discardMessage="This staff form has unsaved changes. Closing now will lose them."
                width={500}
                footer={(
                    <div className="entity-form-foot">
                        {submitAttempted && !isValid && (
                            <span className="entity-form-foot__hint" role="status">Fix the highlighted fields to save.</span>
                        )}
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" size="md" onClick={close} disabled={saving} icon={<IconX size={13} />}>Cancel</AppButton>
                            <AppButton variant="primary" size="md" onClick={onSubmit} loading={saving} icon={<IconCheck size={13} />} type="submit">
                                {saving ? 'Saving...' : drawer.editing ? 'Save changes' : 'Add staff'}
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
                        value={form.staff_role}
                        onChange={(v) => { setForm((c) => ({ ...c, staff_role: v })); setTouched((c) => ({ ...c, staff_role: true })); }}
                        options={ROLE_OPTIONS}
                        allowClear={false}
                        error={showErr('staff_role')}
                    />
                    <AppInput
                        label="Employee code"
                        required
                        value={form.emp_code}
                        onChange={updateField('emp_code')}
                        onBlur={touchField('emp_code')}
                        error={showErr('emp_code')}
                        placeholder="e.g. FM01"
                        autoComplete="off"
                    />
                    <AppDropdown
                        label="Showroom"
                        required
                        value={form.branch_id || ''}
                        onChange={(v) => { setForm((c) => ({ ...c, branch_id: v })); setTouched((c) => ({ ...c, branch_id: true })); }}
                        options={branchOptions}
                        placeholder="Select showroom..."
                        error={showErr('branch_id')}
                    />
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
                    <AppDropdown
                        label="Status"
                        value={form.is_active ? 'true' : 'false'}
                        onChange={(v) => setForm((c) => ({ ...c, is_active: v === 'true' }))}
                        options={STATUS_OPTIONS}
                        allowClear={false}
                    />
                </form>
            </FormDrawer>

            <BulkUploadDialog
                open={bulkOpen}
                title="Bulk Upload - Staff"
                templateNote="4 columns. Branch Code must match an existing showroom (e.g. CHK, MMK). Role is 'Other Staff' (blank → Other Staff). Imported staff are Active."
                acceptedColumns={['Employee Code', 'Branch Code', 'Name', 'Role']}
                onClose={() => setBulkOpen(false)}
                onDownloadTemplate={() => orgApi.staffTemplate()}
                onUpload={onBulkUpload}
            />

            <ConfirmDialog
                open={confirm.open}
                busy={delBusy}
                title="Delete staff?"
                message={<>{confirm.row ? `"${confirm.row.full_name}" (${confirm.row.emp_code}) will be permanently deleted.` : ''}{deleteError && <p className="app-field__error" role="alert">{deleteError}</p>}</>}
                confirmLabel="Delete"
                onCancel={() => !mutationRef.current && setConfirm({ open: false, row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

export default StaffList;
