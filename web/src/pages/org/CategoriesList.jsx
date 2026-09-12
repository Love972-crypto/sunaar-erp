import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';

import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { FormDrawer }      from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog }   from '../../components/ui/ConfirmDialog.jsx';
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
    IconEdit, IconTrash, IconSearch, IconRefresh,
} from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN } from '../../utils/numberFormat.js';

import '../../styles/org-pages.css';

const MAIN_OPTIONS = [
    { value: 'gold-plain',         label: 'Gold Plain'        },
    { value: 'diamond-jewellery',  label: 'Diamond Jewellery' },
    { value: 'pjws',               label: 'PJWS'              },
    { value: 'others',             label: 'Others'            },
];

/* Canonical main-category slugs map straight onto the .orgx-chip
 * palette (same colors as the Sales category-mix bars). */
const MAIN_TONES = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];

const EMPTY = { main_category: 'gold-plain', category_name: '' };

const mainLabel = (value) => MAIN_OPTIONS.find((option) => option.value === value)?.label || value;
const mainTone = (value) => (MAIN_TONES.includes(value) ? value : 'others');
const positivePage = (value) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 1 ? Math.trunc(number) : 1;
};

const MainChip = ({ value }) => (
    <span className={`orgx-chip orgx-chip--${mainTone(value)}`}>
        <span className="orgx-chip__dot" aria-hidden />
        {mainLabel(value)}
    </span>
);

/* ─── Single category row (grid table) with expandable detail ───────── */

const CategoryRow = ({ row, isOpen, onToggle, onEdit, onDelete }) => {
    const detailId = `cat-${row.id}-detail`;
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
                <span role="cell" className="orgx-cellmain">
                    <strong title={row.category_name}>{row.category_name || '—'}</strong>
                </span>
                <span role="cell"><MainChip value={row.main_category} /></span>
                <span role="cell" className="hide-sm">
                    <span className={`orgx-state ${row.is_active ? 'orgx-state--on' : 'orgx-state--off'}`}>
                        <span className="orgx-state__dot" aria-hidden />
                        {row.is_active ? 'Active' : 'Inactive'}
                    </span>
                </span>
                <span role="cell" className="orgx-acts" onClick={(e) => e.stopPropagation()}>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="orgx-act"
                        title="Edit category"
                        aria-label={`Edit ${row.category_name}`}
                        onClick={() => onEdit(row)}
                    >
                        <IconEdit size={13} />
                    </AppButton>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="orgx-act orgx-act--danger"
                        title="Delete category"
                        aria-label={`Delete ${row.category_name}`}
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
                                    <dt>Main category</dt>
                                    <dd><MainChip value={row.main_category} /></dd>
                                </div>
                                <div>
                                    <dt>Status</dt>
                                    <dd>{row.is_active ? 'Active' : 'Inactive'}</dd>
                                </div>
                                <div>
                                    <dt>Record ID</dt>
                                    <dd>{row.id ? `#${row.id}` : '—'}</dd>
                                </div>
                            </dl>
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

const validate = (category) => {
    const errors = {};
    if (!category.main_category) {
        errors.main_category = 'Main category is required.';
    }

    const name = (category.category_name || '').trim();
    if (!name) {
        errors.category_name = 'Category name is required.';
    } else if (name.length < 2) {
        errors.category_name = 'Use at least 2 characters.';
    }
    return errors;
};

export const CategoriesList = () => {
    usePageHeaderSet({
        label: 'Organisation',
        title: 'Categories',
        tag: 'Create, search and bulk-upload product categories.',
    });

    const [searchParams, setSearchParams] = useSearchParams();
    const [q, setQ]             = useState('');
    const [main, setMain]       = useState([]);
    const page = positivePage(searchParams.get('page'));
    const setPage = useCallback((nextPage) => {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('page', String(positivePage(nextPage)));
        setSearchParams(nextParams, { replace: true });
    }, [searchParams, setSearchParams]);
    const [drawer, setDrawer]   = useState({ open: false, editing: null });
    const [form, setForm]       = useState(EMPTY);
    /* Snapshot the form AS SEEDED when the drawer opens (setForm and
       setDrawer are batched in the same handler, so this render already
       holds the seeded values). Dirty then means the operator actually
       typed — closing a drawer they only looked at does not nag them. */
    const [formBase, setFormBase] = useState(EMPTY);
    useEffect(() => { if (drawer.open) setFormBase(form); }, [drawer.open]);
    const formDirty = JSON.stringify(form) !== JSON.stringify(formBase);
    const [touched, setTouched] = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving]   = useState(false);
    const [confirm, setConfirm] = useState({ open: false, row: null });
    const [delBusy, setDelBusy] = useState(false);
    const [bulkOpen, setBulkOpen] = useState(false);
    const [openIds, setOpenIds] = useState(() => new Set());
    const mutationRef = useRef(false);
    const [saveError, setSaveError] = useState('');
    const [deleteError, setDeleteError] = useState('');

    const errors = useMemo(() => validate(form), [form]);
    const showErr = (key) => (touched[key] || submitAttempted) ? errors[key] : undefined;
    const isValid = Object.keys(errors).length === 0;

    useEffect(() => {
        if (searchParams.get('page') === String(page)) return;
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('page', String(page));
        setSearchParams(nextParams, { replace: true });
    }, [page, searchParams, setSearchParams]);

    const listQ = useApiQuery(
        ['org', 'categories', { q, main, page, perPage: PAGINATION_PAGE_SIZE }],
        () => orgApi.categoriesList({ q, main, page, perPage: PAGINATION_PAGE_SIZE }),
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
        const responsePage = positivePage(data.pagination.page);
        const lastPage = positivePage(data.pagination.pages);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) {
            setPage(validPage);
            setOpenIds(new Set());
        }
    }, [data.pagination.page, data.pagination.pages, listQ.data, listQ.isFetching, page, setPage]);

    useEffect(() => {
        if (!drawer.open) {
            setTouched({});
            setSubmitAttempted(false);
        }
    }, [drawer.open]);

    const setMainFilter = (next) => {
        setPage(1);
        setMain(next);
    };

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
            main_category: row.main_category || 'gold-plain',
            category_name: row.category_name || '',
        });
        setTouched({});
        setSubmitAttempted(false);
    };

    const close = () => {
        if (!mutationRef.current) setDrawer({ open: false, editing: null });
    };

    const onSubmit = async (event) => {
        event?.preventDefault?.();
        if (mutationRef.current || !drawer.open) return;
        setSubmitAttempted(true);
        const errs = validate(form);
        if (Object.keys(errs).length) return;

        const payload = {
            main_category: form.main_category,
            category_name: form.category_name.trim(),
        };

        mutationRef.current = true;
        setSaveError('');
        setSaving(true);
        try {
            if (drawer.editing) {
                await orgApi.categoryUpdate(drawer.editing.id, payload);
                toast.success('Category updated.');
            } else {
                await orgApi.categoryCreate(payload);
                toast.success('Category added.');
            }
            setDrawer({ open: false, editing: null });
            queryClient.invalidateQueries({ queryKey: ['org', 'categories'] });
        } catch (err) {
            const message = getApiErrorMessage(err, 'Save failed.');
            setSaveError(message);
            toast.error(message);
        } finally {
            mutationRef.current = false;
            setSaving(false);
        }
    };

    const onDelete = async () => {
        if (mutationRef.current || !confirm.open || !confirm.row) return;
        mutationRef.current = true;
        setDeleteError('');
        setDelBusy(true);
        try {
            await orgApi.categoryDelete(confirm.row.id);
            toast.success('Category deleted.');
            setConfirm({ open: false, row: null });
            queryClient.invalidateQueries({ queryKey: ['org', 'categories'] });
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
            const result = await orgApi.categoriesBulk(file);
            const errs = result.errors || [];
            const summary = `Inserted ${result.inserted || 0}, Updated ${result.updated || 0}. ${errs.length} row(s) not added.`;
            if (result.inserted > 0 || result.updated > 0) toast.success(`Inserted ${result.inserted || 0}, Updated ${result.updated || 0}.`);
            if (!errs.length) setBulkOpen(false);
            queryClient.invalidateQueries({ queryKey: ['org', 'categories'] });
            return { summary, errors: errs };
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Upload failed.'));
            throw err;
        }
    };

    const rows = data.data || [];
    const hasQuery = !!q.trim();
    const hasFilters = main.length > 0;
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;

    const filterGroups = [{
        key: 'main',
        label: 'Main category',
        shortLabel: 'Main',
        options: MAIN_OPTIONS,
        selected: main,
        onChange: setMainFilter,
    }];

    return (
        <div className="page orgx">
            <EntityToolbar
                search={(
                    <AppSearchBar
                        placeholder="Search category name or main bucket…"
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        width="100%"
                    />
                )}
                actions={(
                    <>
                        <EntityFilterPopover
                            title="Filter categories"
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
                            onClick={() => orgApi.categoriesExport()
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
                            Add Category
                        </AppButton>
                    </>
                )}
            />

            <EntityActiveFilters groups={filterGroups} />

            <SectionCard
                id="orgx-cats-list"
                title="Categories"
                sub={showSkeleton ? 'loading…' : `${fullN(data.pagination.total)} categories`}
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
                        ariaControls="orgx-cats-list"
                        ariaLabel="Category list pagination"
                    />
                )}
            >
                {showSkeleton && <BrandLoader label="Loading categories…" className="orgx-loader" />}
                {showError && (
                    <EntityEmptyState
                        title="Could not load categories"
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
                        title={hasQuery || hasFilters ? 'No categories match your filters' : 'No categories added yet'}
                        hint={hasQuery || hasFilters
                            ? 'Try a shorter search term or clear one of the filters above.'
                            : 'Add your first product category under one of the main buckets.'}
                        action={!hasQuery && !hasFilters ? (
                            <AppButton
                                variant="primary"
                                size="sm"
                                icon={<IconPlus size={13} />}
                                onClick={openAdd}
                            >
                                Add Category
                            </AppButton>
                        ) : null}
                    />
                )}
                {rows.length > 0 && (
                    <div
                        className={`orgx-list orgx-list--cats${busy ? ' is-busy' : ''}`}
                        role="table"
                        aria-label="Categories"
                        aria-busy={busy || undefined}
                    >
                        <div className="orgx-gr orgx-gr--head" role="row">
                            <span role="columnheader">Category</span>
                            <span role="columnheader">Main category</span>
                            <span role="columnheader" className="hide-sm">Status</span>
                            <span role="columnheader" className="col-end">Actions</span>
                        </div>
                        {rows.map((row) => (
                            <CategoryRow
                                key={row.id}
                                row={row}
                                isOpen={openIds.has(row.id)}
                                onToggle={() => toggleOpen(row.id)}
                                onEdit={openEdit}
                                onDelete={(r) => { if (!mutationRef.current) { setDeleteError(''); setConfirm({ open: true, row: r }); } }}
                            />
                        ))}
                    </div>
                )}
            </SectionCard>

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit category' : 'Add category'}
                sub={drawer.editing
                    ? `Updating "${drawer.editing.category_name}". All fields are required.`
                    : 'Create a product category under a main bucket.'}
                onClose={close}
                isDirty={drawer.open && formDirty && !mutationRef.current}
                discardMessage="This category form has unsaved changes. Closing now will lose them."
                width={430}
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
                                    : drawer.editing ? 'Save changes' : 'Add category'}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                {saveError && <p className="app-field__error" role="alert">{saveError}</p>}
                <form onSubmit={onSubmit} className="drawer-form" noValidate aria-busy={saving || undefined} inert={saving ? '' : undefined}>
                    <AppDropdown
                        label="Main category"
                        required
                        value={form.main_category}
                        onChange={(value) => {
                            updateField('main_category')(value);
                            setTouched((current) => ({ ...current, main_category: true }));
                        }}
                        options={MAIN_OPTIONS}
                        placeholder="Select main category"
                        allowClear={false}
                        error={showErr('main_category')}
                    />
                    <AppInput
                        label="Category name"
                        required
                        value={form.category_name}
                        onChange={updateField('category_name')}
                        onBlur={touchField('category_name')}
                        error={showErr('category_name')}
                        hint={!showErr('category_name') ? 'Use the showroom-facing category name.' : undefined}
                        placeholder="e.g. 22K Bangle"
                        autoComplete="off"
                    />
                </form>
            </FormDrawer>

            <BulkUploadDialog
                open={bulkOpen}
                title="Bulk Upload - Categories"
                acceptedColumns={['Main Category', 'Category Name']}
                onClose={() => setBulkOpen(false)}
                onDownloadTemplate={() => orgApi.categoriesTemplate()}
                onUpload={onBulkUpload}
            />

            <ConfirmDialog
                open={confirm.open}
                busy={delBusy}
                title="Delete category?"
                message={<>{confirm.row ? `"${confirm.row.category_name}" will be permanently deleted.` : ''}{deleteError && <p className="app-field__error" role="alert">{deleteError}</p>}</>}
                confirmLabel="Delete"
                onCancel={() => !mutationRef.current && setConfirm({ open: false, row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

export default CategoriesList;
