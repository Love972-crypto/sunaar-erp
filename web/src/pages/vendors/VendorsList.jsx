/* Vendor List — staff CRUD for vendor accounts (.vnx redesign).
 *
 * Toolbar (search + filters + Add) → SectionCard with a sov-style grid
 * table; rows expand in place for full detail. FormDrawer create/edit,
 * ConfirmDialogs for activate/deactivate + empty-categories — ALL
 * original handlers, payloads and validation preserved.
 * Styles: styles/vendors-pages.css (.vnx namespace).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';

import { vendorApi } from '../../api/vendor.api.js';
import { masterApi } from '../../api/master.api.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { FormDrawer }    from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import {
    AppButton,
    AppDropdown,
    AppInput,
    AppPagination,
    AppSearchBar,
    BrandLoader,
    EntityActiveFilters,
    EntityFilterPopover,
    EntityToolbar,
    SectionCard,
} from '../../components/shared/index.js';
import {
    IconPlus, IconCheck, IconDownload, IconX,
    IconEdit, IconPlay, IconStop,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN } from '../../utils/numberFormat.js';

import '../../styles/vendors-pages.css';

const STATUS_OPTIONS = [
    { value: 'true',  label: 'Active'   },
    { value: 'false', label: 'Inactive' },
];

/* Fallback labels for the 4 canonical main-category slugs. The API is
 * the source of truth; this map keeps the UI usable if the API hasn't
 * loaded yet (e.g. while rendering a row before the master list
 * arrives). */
const FALLBACK_CATEGORY_LABELS = {
    'gold-plain':        'Gold Plain',
    'diamond-jewellery': 'Diamond Jewellery',
    'pjws':              'PJWS Jewellery',
    'others':            'Others',
};

const EMPTY = {
    vendor_name: '',
    contact_person: '',
    email: '',
    mobile: '',
    main_categories: [],
    password: '',
    password2: '',
    is_active: true,
};

const EMAIL_RE  = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MOBILE_RE = /^\+?[0-9\s\-()]{8,20}$/;
const FILE_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Kolkata',
});

const saveBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
};

const fileDateStamp = () => {
    const parts = Object.fromEntries(
        FILE_DATE_FORMATTER.formatToParts(new Date())
            .filter(({ type }) => type !== 'literal')
            .map(({ type, value }) => [type, value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
};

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

/* Compact category-chip strip — canonical palette, one identity
   everywhere (RULEBOOK §2). */
const CatChips = ({ slugs, labelFor }) => {
    if (!slugs.length) {
        return (
            <span
                className="vnx-pill vnx-pill--rose"
                title="Admin must assign at least one main category before this vendor can upload products."
            >
                No categories
            </span>
        );
    }
    return (
        <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, minWidth: 0 }}>
            {slugs.map((slug) => (
                <span key={slug} className={`vnx-cat vnx-cat--${slug}`}>{labelFor(slug)}</span>
            ))}
        </span>
    );
};

/* One vendor row + expandable detail panel (BranchesList pattern). */
const VendorRow = ({ row, labelFor, isOpen, onToggle, onEdit, onConfirmStatus }) => {
    const detailId = `vendor-${row.id}-detail`;
    const active = row.is_active !== false;
    const cats = Array.isArray(row.main_categories) ? row.main_categories : [];
    return (
        <div className={`vnx-rg${isOpen ? ' is-open' : ''}`}>
            <div
                className="vnx-tr vnx-tr--click"
                role="row"
                tabIndex={0}
                aria-expanded={isOpen}
                aria-controls={detailId}
                onClick={onToggle}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); }
                }}
            >
                <span role="cell" className="vnx-entity__col">
                    <span className="vnx-entity__name" title={row.vendor_name}>{row.vendor_name}</span>
                    <span className="vnx-entity__sub">{row.contact_person || '—'}</span>
                </span>
                <span role="cell" className="vnx-entity__col hide-md">
                    <span className="vnx-when" title={row.email}>{row.email || '—'}</span>
                </span>
                <span role="cell" className="hide-md">
                    <span className="vnx-when">{row.mobile || '—'}</span>
                </span>
                <span role="cell" className="hide-sm">
                    <CatChips slugs={cats} labelFor={labelFor} />
                </span>
                <span role="cell">
                    <span className={`vnx-pill ${active ? 'vnx-pill--emerald' : 'vnx-pill--slate'}`}>
                        {active ? 'Active' : 'Inactive'}
                    </span>
                </span>
                <span role="cell" className="vnx-acts" onClick={(e) => e.stopPropagation()}>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="vnx-act"
                        title="Edit vendor"
                        aria-label={`Edit ${row.vendor_name}`}
                        onClick={() => onEdit(row)}
                    >
                        <IconEdit size={13} />
                    </AppButton>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className={`vnx-act${active ? ' vnx-act--danger' : ''}`}
                        title={active ? 'Deactivate vendor' : 'Activate vendor'}
                        aria-label={`${active ? 'Deactivate' : 'Activate'} ${row.vendor_name}`}
                        onClick={() => onConfirmStatus(row)}
                    >
                        {active ? <IconStop size={12} /> : <IconPlay size={12} />}
                    </AppButton>
                </span>
            </div>
            <AnimatePresence initial={false}>
                {isOpen && (
                    <motion.div
                        key="xp"
                        id={detailId}
                        className="vnx-xp"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
                    >
                        <div className="vnx-xp__inner">
                            <dl className="vnx-xp__grid">
                                <div>
                                    <dt>Contact person</dt>
                                    <dd>{row.contact_person || '—'}</dd>
                                </div>
                                <div>
                                    <dt>Email</dt>
                                    <dd>{row.email || '—'}</dd>
                                </div>
                                <div>
                                    <dt>Mobile</dt>
                                    <dd>{row.mobile || '—'}</dd>
                                </div>
                                <div>
                                    <dt>Main categories</dt>
                                    <dd><CatChips slugs={cats} labelFor={labelFor} /></dd>
                                </div>
                                <div>
                                    <dt>Vendor ID</dt>
                                    <dd>{row.id ? `#${row.id}` : '—'}</dd>
                                </div>
                                <div>
                                    <dt>Last login</dt>
                                    <dd>
                                        {row.last_login_at
                                            ? new Date(row.last_login_at).toLocaleString()
                                            : 'Never'}
                                    </dd>
                                </div>
                            </dl>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

export const VendorsList = () => {
    usePageHeaderSet({
        label: 'Vendors',
        title: 'Vendor List',
        tag: 'Onboard vendors, manage credentials, activate or deactivate accounts.',
    });

    const [q, setQ]             = useState('');
    const [statusFilter, setStatusF] = useState([]);
    const [categoryFilter, setCategoryF] = useState([]);
    const [page, setPage]       = useState(1);
    const [drawer, setDrawer]   = useState({ open: false, editing: null });
    const [form, setForm]       = useState(EMPTY);
    const [touched, setTouched] = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving]   = useState(false);
    /* `saving` is state, so it does not update until the next render — two
       Enter keypresses in the same tick both pass a `if (saving) return` test.
       The ref flips synchronously, which is what actually blocks the second
       submit. Same guard as AddProductDrawer in VendorMyProducts.jsx. */
    const savingRef = useRef(false);
    const [confirm, setConfirm] = useState({ open: false, row: null });
    const [statusBusy, setStatusBusy] = useState(false);
    const [openIds, setOpenIds] = useState(() => new Set());
    const [emptyCatsConfirm, setEmptyCatsConfirm] = useState({ open: false });
    const [exporting, setExporting] = useState(false);

    /* Vendor list read (React Query). Key carries every param that changes
       the response so each variant caches independently; placeholderData
       keeps the current page on screen while the next loads. */
    const listQ = useApiQuery(
        ['vendors', 'list', {
            q,
            is_active: statusFilter,
            main_categories: categoryFilter,
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }],
        () => vendorApi.list({
            q,
            is_active: statusFilter,
            main_categories: categoryFilter,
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
    const loadError = listQ.error;
    const load = () => listQ.refetch();

    /* Canonical main-category list — cached read; fallback map still
       renders chips if it fails. */
    const catsQ = useApiQuery(
        ['vendors', 'main-categories'],
        () => masterApi.listMainCategories(),
    );
    const mainCategoryOptions = useMemo(
        () => (Array.isArray(catsQ.data) ? catsQ.data : []).map((row) => ({ value: row.slug, label: row.label })),
        [catsQ.data],
    );

    const errors = useMemo(() => validate(form, { isEdit: !!drawer.editing }), [form, drawer.editing]);
    const showErr = (key) => (touched[key] || submitAttempted) ? errors[key] : undefined;
    const isValid = Object.keys(errors).length === 0;

    /* Look up a category label by slug — prefer the live API list, fall
     * back to the canonical map if the API hasn't returned yet. */
    const categoryLabel = (slug) => {
        const fromApi = mainCategoryOptions.find((opt) => opt.value === slug);
        return fromApi?.label || FALLBACK_CATEGORY_LABELS[slug] || slug;
    };

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);
    /* Non-fatal: fallback map still renders chips if main-categories fail. */
    useEffect(() => { if (catsQ.error) toast.error(catsQ.error); }, [catsQ.error]);

    /* A mutation or filter change can shrink the final page. Wait for the
     * controlled request to settle so placeholder data cannot send the page
     * backwards, then reconcile to the last valid server page. */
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

    useEffect(() => {
        if (!drawer.open) {
            setTouched({});
            setSubmitAttempted(false);
        }
    }, [drawer.open]);

    const setStatusFilter = (next) => { setPage(1); setStatusF(next); };
    const setCategoryFilter = (next) => { setPage(1); setCategoryF(next); };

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
            vendor_name:     row.vendor_name    || '',
            contact_person:  row.contact_person || '',
            email:           row.email          || '',
            mobile:          row.mobile         || '',
            main_categories: Array.isArray(row.main_categories) ? row.main_categories : [],
            is_active:       row.is_active !== false,
        });
        setTouched({});
        setSubmitAttempted(false);
    };

    const close = () => {
        if (!saving) setDrawer({ open: false, editing: null });
    };

    /* Build & send the create/update payload. Extracted so that the
     * empty-categories confirm flow can call it after the user
     * acknowledges. */
    const submitPayload = async () => {
        const isEdit = !!drawer.editing;
        const payload = {
            vendor_name:     form.vendor_name.trim(),
            contact_person:  form.contact_person.trim(),
            email:           form.email.trim(),
            mobile:          form.mobile.trim(),
            main_categories: Array.isArray(form.main_categories) ? form.main_categories : [],
            is_active:       form.is_active,
        };
        if (form.password) payload.password = form.password;

        savingRef.current = true;
        setSaving(true);
        try {
            if (isEdit) {
                await vendorApi.update(drawer.editing.id, payload);
                if (payload.main_categories.length === 0) {
                    toast('Vendor updated. No main categories assigned — they cannot upload products.', {
                        icon: 'i',
                    });
                } else {
                    toast.success('Vendor updated.');
                }
            } else {
                await vendorApi.create(payload);
                if (payload.main_categories.length === 0) {
                    toast('Vendor created. Add main categories before they can upload products.', {
                        icon: 'i',
                    });
                } else {
                    toast.success('Vendor added.');
                }
            }
            setDrawer({ open: false, editing: null });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'list'] });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    const onSubmit = async (event) => {
        event?.preventDefault?.();
        if (savingRef.current) return;
        setSubmitAttempted(true);
        const errs = validate(form, { isEdit: !!drawer.editing });
        if (Object.keys(errs).length) return;

        // On EDIT with empty main_categories, ask for explicit confirmation.
        // On CREATE, allow empty silently (admin may add categories later)
        // but the submitPayload step still warns via toast.
        const isEdit = !!drawer.editing;
        const noCats = !Array.isArray(form.main_categories) || form.main_categories.length === 0;
        if (isEdit && noCats) {
            setEmptyCatsConfirm({ open: true });
            return;
        }

        await submitPayload();
    };

    const onToggleStatus = async () => {
        if (!confirm.row) return;
        setStatusBusy(true);
        try {
            const next = !confirm.row.is_active;
            await vendorApi.setActive(confirm.row.id, next);
            toast.success(next ? 'Vendor activated.' : 'Vendor deactivated.');
            setConfirm({ open: false, row: null });
            queryClient.invalidateQueries({ queryKey: ['vendors', 'list'] });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Status change failed.'));
        } finally {
            setStatusBusy(false);
        }
    };

    const exportVendors = async () => {
        setExporting(true);
        try {
            const blob = await vendorApi.exportList({
                q,
                is_active: statusFilter,
                main_categories: categoryFilter,
            });
            saveBlob(blob, `vendor-list-${fileDateStamp()}.xlsx`);
            toast.success('Vendor list exported');
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not export vendors. Try again.'));
        } finally {
            setExporting(false);
        }
    };

    const rows = data.data || [];

    const hasQuery = !!q.trim();
    const hasFilters = statusFilter.length > 0 || categoryFilter.length > 0;
    const showLoader = busy && rows.length === 0 && !loadError;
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
        },
        {
            key: 'category',
            label: 'Main category',
            shortLabel: 'Category',
            options: mainCategoryOptions,
            selected: categoryFilter,
            onChange: setCategoryFilter,
        },
    ];

    const editingHasNoCats = drawer.open
        && (!Array.isArray(form.main_categories) || form.main_categories.length === 0);

    return (
        <div className="page vnx">
            <EntityToolbar
                search={(
                    <AppSearchBar
                        placeholder="Search vendor name, contact, email or mobile…"
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        width="100%"
                        ariaLabel="Search vendors"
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
                            variant="secondary"
                            size="sm"
                            icon={<IconDownload size={13} />}
                            loading={exporting}
                            disabled={!listQ.data || data.pagination.total === 0}
                            onClick={exportVendors}
                        >
                            Export Excel
                        </AppButton>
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

            <SectionCard
                id="vnx-vendors-list"
                title="Vendors"
                sub={showLoader ? 'loading…' : `${fullN(data.pagination.total)} accounts`}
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
                        ariaControls="vnx-vendors-list"
                        ariaLabel="Vendor list pagination"
                    />
                )}
            >
                <div className="vnx-paged-region" aria-busy={busy || undefined}>
                    {showLoader && <BrandLoader label="Loading vendors…" className="vnx-pageloader" />}
                    {showError && (
                        <div className="vnx-empty" role="alert">
                            <strong>Could not load vendors</strong>
                            {loadError}
                            <div style={{ marginTop: 10 }}>
                                <AppButton variant="secondary" size="sm" onClick={load}>Retry</AppButton>
                            </div>
                        </div>
                    )}
                    {showEmpty && (
                        <div className="vnx-empty">
                            <strong>
                                {hasQuery || hasFilters ? 'No vendors match your filters' : 'No vendors added yet'}
                            </strong>
                            {hasQuery || hasFilters
                                ? 'Try a shorter search term or clear one of the filters above.'
                                : 'Add your first vendor to start receiving product uploads.'}
                            {!hasQuery && !hasFilters && (
                                <div style={{ marginTop: 10 }}>
                                    <AppButton
                                        variant="primary"
                                        size="sm"
                                        icon={<IconPlus size={13} />}
                                        onClick={openAdd}
                                    >
                                        Add Vendor
                                    </AppButton>
                                </div>
                            )}
                        </div>
                    )}
                    {rows.length > 0 && (
                        <div
                            className={`vnx-table vnx-table--vendlist${busy ? ' is-busy' : ''}`}
                            role="table"
                            aria-label="Vendors"
                            aria-busy={busy || undefined}
                        >
                            <div className="vnx-tr vnx-tr--head" role="row">
                                <span role="columnheader">Vendor</span>
                                <span role="columnheader" className="hide-md">Email</span>
                                <span role="columnheader" className="hide-md">Mobile</span>
                                <span role="columnheader" className="hide-sm">Categories</span>
                                <span role="columnheader">Status</span>
                                <span role="columnheader" style={{ textAlign: 'right' }}>Actions</span>
                            </div>
                            {rows.map((row) => (
                                <VendorRow
                                    key={row.id}
                                    row={row}
                                    labelFor={categoryLabel}
                                    isOpen={openIds.has(row.id)}
                                    onToggle={() => toggleOpen(row.id)}
                                    onEdit={openEdit}
                                    onConfirmStatus={(r) => setConfirm({ open: true, row: r })}
                                />
                            ))}
                        </div>
                    )}
                </div>
            </SectionCard>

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
                {editingHasNoCats && (
                    <div className="vendor-cat-banner" role="status">
                        <strong>This vendor has no main categories assigned.</strong>
                        <span>
                            They cannot create products until at least one category is selected below.
                        </span>
                    </div>
                )}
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
                    <AppDropdown
                        label="Main categories"
                        hint="Vendor will be able to upload products only in these categories. You can add or remove later."
                        multiple
                        value={Array.isArray(form.main_categories) ? form.main_categories : []}
                        onChange={(value) => updateField('main_categories')(
                            Array.isArray(value) ? value : (value ? [value] : []),
                        )}
                        options={mainCategoryOptions}
                        placeholder={mainCategoryOptions.length === 0
                            ? 'Loading categories...'
                            : 'Choose one or more...'}
                        disabled={mainCategoryOptions.length === 0}
                        allowClear={false}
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

            <ConfirmDialog
                open={emptyCatsConfirm.open}
                busy={saving}
                tone="danger"
                title="Save with no main categories?"
                message="This vendor will not be able to upload products until you assign at least one main category. Continue anyway?"
                confirmLabel="Save without categories"
                cancelLabel="Go back"
                onCancel={() => !saving && setEmptyCatsConfirm({ open: false })}
                onConfirm={async () => {
                    setEmptyCatsConfirm({ open: false });
                    await submitPayload();
                }}
            />
        </div>
    );
};

export default VendorsList;
