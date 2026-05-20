import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { FormDrawer }      from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog }   from '../../components/ui/ConfirmDialog.jsx';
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

const MAIN_OPTIONS = [
    { value: 'gold-plain',         label: 'Gold Plain'        },
    { value: 'diamond-jewellery',  label: 'Diamond Jewellery' },
    { value: 'pjws',               label: 'PJWS'              },
    { value: 'others',             label: 'Others'            },
];

const MAIN_SHORT = {
    'gold-plain': 'Gold',
    'diamond-jewellery': 'Diamond',
    pjws: 'PJWS',
    others: 'Other',
};

const EMPTY = { main_category: 'gold-plain', category_name: '' };

const mainLabel = (value) => MAIN_OPTIONS.find((option) => option.value === value)?.label || value;
const mainShort = (value) => MAIN_SHORT[value] || mainLabel(value);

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

    const [data, setData]       = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]       = useState(false);
    const [loadError, setLoadError] = useState('');
    const [q, setQ]             = useState('');
    const [main, setMain]       = useState([]);
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [drawer, setDrawer]   = useState({ open: false, editing: null });
    const [form, setForm]       = useState(EMPTY);
    const [touched, setTouched] = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving]   = useState(false);
    const [confirm, setConfirm] = useState({ open: false, row: null });
    const [delBusy, setDelBusy] = useState(false);
    const [bulkOpen, setBulkOpen] = useState(false);
    const [openIds, setOpenIds] = useState(() => new Set());

    const errors = useMemo(() => validate(form), [form]);
    const showErr = (key) => (touched[key] || submitAttempted) ? errors[key] : undefined;
    const isValid = Object.keys(errors).length === 0;

    const load = async () => {
        setBusy(true);
        setLoadError('');
        try {
            const res = await orgApi.categoriesList({ q, main, page, perPage });
            setData(res);
        } catch (err) {
            const message = getApiErrorMessage(err, 'Could not load categories.');
            setLoadError(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [q, main, page, perPage]);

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
        setDrawer({ open: true, editing: null });
        setForm(EMPTY);
        setTouched({});
        setSubmitAttempted(false);
    };

    const openEdit = (row) => {
        setDrawer({ open: true, editing: row });
        setForm({
            main_category: row.main_category || 'gold-plain',
            category_name: row.category_name || '',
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
        const errs = validate(form);
        if (Object.keys(errs).length) return;

        const payload = {
            main_category: form.main_category,
            category_name: form.category_name.trim(),
        };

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
            await orgApi.categoryDelete(confirm.row.id);
            toast.success('Category deleted.');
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
            const result = await orgApi.categoriesBulk(file);
            toast.success(`Inserted ${result.inserted}, Updated ${result.updated}${result.errors?.length ? ', Errors ' + result.errors.length : ''}`);
            if (result.errors?.length) console.warn('Bulk errors:', result.errors);
            setBulkOpen(false);
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Upload failed.'));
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
        <div className="page">
            <EntityToolbar
                search={(
                    <AppInput
                        placeholder="Search category name or main bucket..."
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        prefix={<IconSearch size={14} />}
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

            <div className="entity-list-wrap">
                {showSkeleton && <EntitySkeletonList count={6} />}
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
                                eyebrow={mainShort(row.main_category)}
                                title={row.category_name}
                                subtitle={mainLabel(row.main_category)}
                                tone={row.main_category}
                                status={(
                                    <span className={`pill ${row.is_active ? 'pill-success' : 'pill-muted'}`}>
                                        {row.is_active ? 'Active' : 'Inactive'}
                                    </span>
                                )}
                                details={[
                                    {
                                        label: 'Main category',
                                        value: <span className="pill pill-mid">{mainLabel(row.main_category)}</span>,
                                    },
                                    {
                                        label: 'Status',
                                        value: <span className={`pill ${row.is_active ? 'pill-success' : 'pill-muted'}`}>{row.is_active ? 'Active' : 'Inactive'}</span>,
                                    },
                                    {
                                        label: 'Record ID',
                                        value: row.id ? `#${row.id}` : '-',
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
                title={drawer.editing ? 'Edit category' : 'Add category'}
                sub={drawer.editing
                    ? `Updating "${drawer.editing.category_name}". All fields are required.`
                    : 'Create a product category under a main bucket.'}
                onClose={close}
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
                <form onSubmit={onSubmit} className="drawer-form" noValidate>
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
                message={confirm.row ? `"${confirm.row.category_name}" will be permanently deleted.` : ''}
                confirmLabel="Delete"
                onCancel={() => !delBusy && setConfirm({ open: false, row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

export default CategoriesList;
