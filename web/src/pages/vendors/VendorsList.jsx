import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { vendorApi } from '../../api/vendor.api.js';
import { FormDrawer }    from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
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
    IconPlus, IconCheck, IconX,
    IconEdit, IconSearch, IconRefresh,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const PER_PAGE = 20;

const STATUS_OPTIONS = [
    { value: 'true',  label: 'Active'   },
    { value: 'false', label: 'Inactive' },
];

const EMPTY = {
    vendor_name: '',
    contact_person: '',
    email: '',
    mobile: '',
    password: '',
    password2: '',
    is_active: true,
};

const EMAIL_RE  = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MOBILE_RE = /^\+?[0-9\s\-()]{8,20}$/;

const validate = (vendor, { isEdit = false } = {}) => {
    const errors = {};
    if (!vendor.vendor_name?.trim())    errors.vendor_name = 'Vendor name is required.';
    if (!vendor.contact_person?.trim()) errors.contact_person = 'Contact person is required.';
    if (!vendor.email?.trim())          errors.email = 'Email is required.';
    else if (!EMAIL_RE.test(vendor.email)) errors.email = 'Enter a valid email.';
    if (!vendor.mobile?.trim())         errors.mobile = 'Mobile number is required.';
    else if (!MOBILE_RE.test(vendor.mobile)) errors.mobile = 'Enter a valid mobile number.';

    // Password: required on create; on edit only if user typed something
    if (!isEdit || vendor.password) {
        if (!vendor.password) errors.password = 'Password is required.';
        else if (vendor.password.length < 8) errors.password = 'Min 8 characters.';
        else if (!/[A-Z]/.test(vendor.password)) errors.password = 'Need an uppercase letter.';
        else if (!/[a-z]/.test(vendor.password)) errors.password = 'Need a lowercase letter.';
        else if (!/[0-9]/.test(vendor.password)) errors.password = 'Need a number.';
        if (vendor.password !== vendor.password2) errors.password2 = 'Passwords do not match.';
    }
    return errors;
};

export const VendorsList = () => {
    usePageHeaderSet({
        label: 'Vendors',
        title: 'Vendor List',
        tag: 'Onboard vendors, manage credentials, activate or deactivate accounts.',
    });

    const [data, setData]       = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]       = useState(false);
    const [loadError, setLoadError] = useState('');
    const [q, setQ]             = useState('');
    const [statusFilter, setStatusF] = useState([]);
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [drawer, setDrawer]   = useState({ open: false, editing: null });
    const [form, setForm]       = useState(EMPTY);
    const [touched, setTouched] = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving]   = useState(false);
    const [confirm, setConfirm] = useState({ open: false, row: null });
    const [statusBusy, setStatusBusy] = useState(false);
    const [openIds, setOpenIds] = useState(() => new Set());

    const errors = useMemo(() => validate(form, { isEdit: !!drawer.editing }), [form, drawer.editing]);
    const showErr = (key) => (touched[key] || submitAttempted) ? errors[key] : undefined;
    const isValid = Object.keys(errors).length === 0;

    const load = async () => {
        setBusy(true);
        setLoadError('');
        try {
            const res = await vendorApi.list({ q, is_active: statusFilter, page, perPage });
            setData(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load vendors.');
            setLoadError(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [q, statusFilter, page, perPage]);

    useEffect(() => {
        if (!drawer.open) {
            setTouched({});
            setSubmitAttempted(false);
        }
    }, [drawer.open]);

    const setStatusFilter = (next) => { setPage(1); setStatusF(next); };

    const toggleOpen = (id) => setOpenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });

    const updateField = (key) => (value) => {
        setForm((current) => ({ ...current, [key]: value }));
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
        setDrawer({ open: true, editing: row });
        setForm({
            ...EMPTY,
            vendor_name:    row.vendor_name    || '',
            contact_person: row.contact_person || '',
            email:          row.email          || '',
            mobile:         row.mobile         || '',
            is_active:      row.is_active !== false,
        });
        setTouched({});
        setSubmitAttempted(false);
    };

    const close = () => {
        if (!saving) setDrawer({ open: false, editing: null });
    };

    const onSubmit = async (event) => {
        event?.preventDefault?.();
        setSubmitAttempted(true);
        const errs = validate(form, { isEdit: !!drawer.editing });
        if (Object.keys(errs).length) return;

        const payload = {
            vendor_name:    form.vendor_name.trim(),
            contact_person: form.contact_person.trim(),
            email:          form.email.trim(),
            mobile:         form.mobile.trim(),
            is_active:      form.is_active,
        };
        if (form.password) payload.password = form.password;

        setSaving(true);
        try {
            if (drawer.editing) {
                await vendorApi.update(drawer.editing.id, payload);
                toast.success('Vendor updated.');
            } else {
                await vendorApi.create(payload);
                toast.success('Vendor added.');
            }
            setDrawer({ open: false, editing: null });
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally {
            setSaving(false);
        }
    };

    const onToggleStatus = async () => {
        if (!confirm.row) return;
        setStatusBusy(true);
        try {
            const next = !confirm.row.is_active;
            await vendorApi.setActive(confirm.row.id, next);
            toast.success(next ? 'Vendor activated.' : 'Vendor deactivated.');
            setConfirm({ open: false, row: null });
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Status change failed.'));
        } finally {
            setStatusBusy(false);
        }
    };

    const rows = data.data || [];
    const hasQuery = !!q.trim();
    const hasFilters = statusFilter.length > 0;
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;

    const filterGroups = [{
        key: 'status',
        label: 'Status',
        shortLabel: 'Status',
        options: STATUS_OPTIONS,
        selected: statusFilter,
        onChange: setStatusFilter,
    }];

    return (
        <div className="page">
            <EntityToolbar
                search={(
                    <AppInput
                        placeholder="Search vendor name, contact, email or mobile..."
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        prefix={<IconSearch size={14} />}
                    />
                )}
                actions={(
                    <>
                        <EntityFilterPopover
                            title="Filter vendors"
                            triggerLabel="Filters"
                            sections={filterGroups}
                        />
                        <AppButton
                            variant="primary"
                            size="sm"
                            icon={<IconPlus size={13} />}
                            onClick={openAdd}
                        >
                            Add Vendor
                        </AppButton>
                    </>
                )}
            />

            <EntityActiveFilters groups={filterGroups} />

            <div className="entity-list-wrap">
                {showSkeleton && <EntitySkeletonList count={6} />}
                {showError && (
                    <EntityEmptyState
                        title="Could not load vendors"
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
                        title={hasQuery || hasFilters ? 'No vendors match your filters' : 'No vendors added yet'}
                        hint={hasQuery || hasFilters
                            ? 'Try a shorter search term or clear one of the filters above.'
                            : 'Add your first vendor to start receiving product uploads.'}
                        action={!hasQuery && !hasFilters ? (
                            <AppButton
                                variant="primary"
                                size="sm"
                                icon={<IconPlus size={13} />}
                                onClick={openAdd}
                            >
                                Add Vendor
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
                                key={row.id}
                                id={row.id}
                                isOpen={openIds.has(row.id)}
                                onToggle={() => toggleOpen(row.id)}
                                eyebrow={row.contact_person || 'Vendor'}
                                title={row.vendor_name}
                                subtitle={row.email}
                                status={(
                                    <span className={`pill ${row.is_active ? 'pill-success' : 'pill-muted'}`}>
                                        {row.is_active ? 'Active' : 'Inactive'}
                                    </span>
                                )}
                                details={[
                                    { label: 'Contact person', value: row.contact_person || '-' },
                                    { label: 'Email',          value: row.email          || '-' },
                                    { label: 'Mobile',         value: row.mobile         || '-' },
                                    {
                                        label: 'Status',
                                        value: <span className={`pill ${row.is_active ? 'pill-success' : 'pill-muted'}`}>{row.is_active ? 'Active' : 'Inactive'}</span>,
                                    },
                                    { label: 'Vendor ID', value: row.id ? `#${row.id}` : '-' },
                                    {
                                        label: 'Last login',
                                        value: row.last_login_at
                                            ? new Date(row.last_login_at).toLocaleString()
                                            : 'Never',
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
                                            icon={row.is_active ? <IconX size={13} /> : <IconCheck size={13} />}
                                            onClick={() => setConfirm({ open: true, row })}
                                            className={row.is_active ? 'is-danger-subtle' : ''}
                                        >
                                            {row.is_active ? 'Deactivate' : 'Activate'}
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
                title={drawer.editing ? 'Edit vendor' : 'Add vendor'}
                sub={drawer.editing
                    ? `Updating "${drawer.editing.vendor_name}". Leave password fields blank to keep the current one.`
                    : 'Onboard a new vendor. They will use the email + password set here to log in.'}
                onClose={close}
                width={460}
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
                                {saving
                                    ? 'Saving...'
                                    : drawer.editing ? 'Save changes' : 'Add vendor'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                <form onSubmit={onSubmit} className="drawer-form" noValidate>
                    <AppInput
                        label="Vendor name"
                        required
                        value={form.vendor_name}
                        onChange={updateField('vendor_name')}
                        onBlur={touchField('vendor_name')}
                        error={showErr('vendor_name')}
                        placeholder="e.g. Acme Gold Pvt Ltd"
                        autoComplete="off"
                    />
                    <AppInput
                        label="Contact person"
                        required
                        value={form.contact_person}
                        onChange={updateField('contact_person')}
                        onBlur={touchField('contact_person')}
                        error={showErr('contact_person')}
                        placeholder="e.g. Ravi Shah"
                        autoComplete="off"
                    />
                    <AppInput
                        label="Email"
                        required
                        type="email"
                        value={form.email}
                        onChange={updateField('email')}
                        onBlur={touchField('email')}
                        error={showErr('email')}
                        placeholder="vendor@example.com"
                        autoComplete="off"
                    />
                    <AppInput
                        label="Mobile number"
                        required
                        value={form.mobile}
                        onChange={updateField('mobile')}
                        onBlur={touchField('mobile')}
                        error={showErr('mobile')}
                        placeholder="9876543210"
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
                        hint={!showErr('password') ? 'Min 8 chars, mix of upper, lower & a number.' : undefined}
                        placeholder={drawer.editing ? 'Leave blank to keep current' : 'Set login password'}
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
                        placeholder="Repeat the password"
                        autoComplete="new-password"
                    />
                    <AppDropdown
                        label="Status"
                        value={form.is_active ? 'true' : 'false'}
                        onChange={(value) => {
                            updateField('is_active')(value === 'true');
                            setTouched((current) => ({ ...current, is_active: true }));
                        }}
                        options={STATUS_OPTIONS}
                        placeholder="Status"
                        allowClear={false}
                    />
                </form>
            </FormDrawer>

            <ConfirmDialog
                open={confirm.open}
                busy={statusBusy}
                title={confirm.row?.is_active ? 'Deactivate vendor?' : 'Activate vendor?'}
                message={confirm.row
                    ? (confirm.row.is_active
                        ? `"${confirm.row.vendor_name}" will no longer be able to log in. Existing data stays intact.`
                        : `"${confirm.row.vendor_name}" will be able to log in again.`)
                    : ''}
                confirmLabel={confirm.row?.is_active ? 'Deactivate' : 'Activate'}
                onCancel={() => !statusBusy && setConfirm({ open: false, row: null })}
                onConfirm={onToggleStatus}
            />
        </div>
    );
};

export default VendorsList;
