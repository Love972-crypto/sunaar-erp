import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import { AppButton, AppCheckbox, AppDropdown, AppInput, AppSearchBar, AppFilterBar, AppDataTable, MobileDataCard, PageContainer, SectionCard } from '../../components/shared/index.js';
import { IconPlus, IconUpload, IconDownload, IconCheck, IconEdit, IconTrash, IconRefresh } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount, orgDate } from './orgReportModel.js';
import { CATEGORY_MAIN_OPTIONS, categoryMainLabel, categoryStatus, categoryForm, categoryFingerprint, validateCategory, categoryFilters, categoryFilterParams, emptyCategoryDraft, sanitizeCategoryDraft } from './categoryModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';
import '../../styles/org-pages.css';

const positivePage = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
const filterSignature = (value) => JSON.stringify(value);
export const CategoriesList = () => {
    const { user } = useAuth();
    const actorKey = `${user?.account_type}:${user?.id}:${user?.role}`;
    return <CategoryDirectory key={actorKey} actorKey={actorKey} />;
};
function CategoryDirectory({ actorKey }) {
    usePageHeaderSet({ label: 'Organisation', title: 'Categories', tag: 'Create, search and bulk-upload product categories.' });
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => categoryFilters(params), [params]);
    const [filterDraft, setFilterDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const page = positivePage(params.get('page'));
    const [operation, setOperation] = useState('');
    const pending = useRef(false);
    const busy = Boolean(operation);
    const draft = useOrgDirectoryDraft(actorKey, 'categories', emptyCategoryDraft, sanitizeCategoryDraft);
    const { drawer, form, baseline } = draft.state;
    const setForm = (next) => draft.update((current) => ({ form: typeof next === 'function' ? next(current.form) : next }));
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const [touched, setTouched] = useState({});
    const [attempted, setAttempted] = useState(false);
    const [formFailure, setFormFailure] = useState('');
    const [listFailure, setListFailure] = useState('');
    const [loadLatestConfirm, setLoadLatestConfirm] = useState(null);
    const [deleteRow, setDeleteRow] = useState(null);
    const [deleteFailure, setDeleteFailure] = useState('');
    const [bulkOpen, setBulkOpen] = useState(false);
    const formRef = useRef(null);
    const nameRef = useRef(null);
    const addRef = useRef(null);
    const failureRef = useRef(null);
    const exportFailureRef = useRef(null);
    const errors = useMemo(() => validateCategory(form), [form]);
    const dirty = drawer.open && categoryFingerprint(form) !== categoryFingerprint(baseline);
    const listQ = useApiQuery(['org', 'categories', { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
        async () => ({ ...(await orgApi.categoriesList({ ...filters, page, perPage: PAGINATION_PAGE_SIZE })), applied: filters }), { placeholderData: (previous) => previous });
    const data = listQ.data;
    const rows = data?.data || [];
    const pagination = data?.pagination;
    const showingPrevious = data?.applied && filterSignature(data.applied) !== filterSignature(filters);
    const observed = drawer.editing && rows.find((row) => row.id === drawer.editing.id);
    const serverChanged = Boolean(observed && (categoryFingerprint(categoryForm(observed)) !== categoryFingerprint(baseline)
        || (observed.updated_at && drawer.editing.updated_at && observed.updated_at !== drawer.editing.updated_at)));
    const setPage = useCallback((next) => { if (!pending.current) setParams(categoryFilterParams(params, filters, positivePage(next)), { replace: true }); }, [params, filters, setParams]);
    useEffect(() => { setFilterDraft(clearDraftRef.current || filters); clearDraftRef.current = null; }, [filters]);
    /* Only unsaved changes are retained; a form left open without edits closes when the page is left. */
    useEffect(() => () => { if (!draftRef.current.read().dirty) draftRef.current.reset(); }, []);
    useEffect(() => { if (formFailure && !busy) failureRef.current?.focus(); }, [formFailure, busy]);
    useEffect(() => { if (listFailure && !busy) exportFailureRef.current?.focus(); }, [listFailure, busy]);
    useEffect(() => {
        if (data && !listQ.isFetching && !showingPrevious && page > positivePage(pagination?.pages)) setPage(positivePage(pagination?.pages));
    }, [data, listQ.isFetching, showingPrevious, page, pagination?.pages, setPage]);
    useEffect(() => {
        const unload = (event) => { if (dirty || pending.current) { event.preventDefault(); event.returnValue = ''; } };
        window.addEventListener('beforeunload', unload); return () => window.removeEventListener('beforeunload', unload);
    }, [dirty]);
    const begin = (name) => { if (pending.current) return false; pending.current = true; setOperation(name); return true; };
    const finish = () => { pending.current = false; setOperation(''); };
    const apply = () => { if (pending.current) return false; setParams(categoryFilterParams(params, filterDraft), { replace: true }); return true; };
    const applyFilters = (next) => { if (!pending.current) setParams(categoryFilterParams(params, next), { replace: true }); };
    const discard = () => { draft.reset(); setTouched({}); setAttempted(false); setFormFailure(''); };
    /* The close path (Cancel, Escape, scrim, close button) is FormDrawer's own isDirty guard.
       Only "Load latest" keeps a page-level prompt: it discards and then reopens the form on
       the latest record, a follow-up action FormDrawer's guard cannot express. */
    const requestLoadLatest = (row) => { if (pending.current) return; if (dirty) setLoadLatestConfirm({ action: () => openForm(row) }); else openForm(row); };
    const openForm = (row = null) => {
        if (pending.current) return;
        const value = categoryForm(row); draft.update({ drawer: { open: true, editing: row }, form: value, baseline: value }); setTouched({}); setAttempted(false); setFormFailure('');
    };
    const onSubmit = async (event) => {
        event?.preventDefault();
        if (pending.current || serverChanged) return;
        setAttempted(true);
        const invalid = Object.keys(validateCategory(form));
        if (invalid.length) { requestAnimationFrame(() => document.getElementById(`org-category-${invalid[0]}`)?.focus()); return; }
        if (!begin('save')) return;
        setFormFailure('');
        try {
            /* GAP-06 part (3): an edit carries the Active status, so a wrong
               category can be switched OFF instead of deleted; the backend
               applies it through COALESCE($3, is_active). A NEW category is
               active by default, so the create payload is unchanged. */
            const payload = { main_category: form.main_category, category_name: form.category_name.trim() };
            if (drawer.editing) await orgApi.categoryUpdate(drawer.editing.id, { ...payload, is_active: form.is_active !== false });
            else await orgApi.categoryCreate(payload);
            toast.success(drawer.editing ? 'Category updated.' : 'Category added.'); discard();
            queryClient.invalidateQueries({ queryKey: ['org', 'categories'] });
        } catch (error) { setFormFailure(getApiErrorMessage(error, 'Save failed. Your changes are retained.')); }
        finally { finish(); }
    };
    const onDelete = async () => {
        if (!deleteRow || !begin('delete')) return;
        setDeleteFailure('');
        try { await orgApi.categoryDelete(deleteRow.id); setDeleteRow(null); toast.success('Category deleted.'); queryClient.invalidateQueries({ queryKey: ['org', 'categories'] }); }
        catch (error) { setDeleteFailure(getApiErrorMessage(error, 'Delete failed. Try again.')); }
        finally { finish(); }
    };
    const onBulkUpload = async (file) => {
        const result = await orgApi.categoriesBulk(file);
        queryClient.invalidateQueries({ queryKey: ['org', 'categories'] });
        return result;
    };
    const onExport = async () => {
        if (!begin('export')) return;
        setListFailure('');
        try {
            const result = await fetchAllPages(async (args) => { const response = await orgApi.categoriesList(args); return { rows: response.data, pagination: response.pagination }; }, filters, { perPage: PAGINATION_PAGE_SIZE });
            /* SEC-19: the file states what it is and which filters made it. */
            const meta = {
                report: 'Product categories',
                scope: 'All category records',
                filters: [
                    ['Search', filters.q?.trim() || 'None'],
                    ['Main category', filters.main.length ? filters.main.map(categoryMainLabel).join(', ') : 'All main categories'],
                ],
                dateBasis: 'Not date-filtered; created time as recorded',
                coverage: 'Every record matching the filters, all pages, when the file was made',
            };
            downloadCsv(`categories-${businessToday()}.csv`, toReportCsv(meta, result.rows, [
                { key: 'main_category', label: 'Main Category' }, { key: 'category_name', label: 'Category Name' },
                { key: 'is_active', label: 'Active', format: (value) => value === true ? true : value === false ? false : '' }, { key: 'created_at', label: 'Created', format: (value) => value || '' },
            ]));
            toast.success(`Exported ${orgFullCount(result.total)} categories.`);
        } catch (error) { setListFailure(getApiErrorMessage(error, 'Export failed. No partial file was downloaded.')); }
        finally { finish(); }
    };
    const fieldError = (key) => attempted || touched[key] ? errors[key] : undefined;
    const actions = (row) => <><AppButton variant="secondary" size="sm" icon={<IconEdit size={13} />} disabled={busy || showingPrevious} onClick={() => openForm(row)} aria-label={`Edit ${row.category_name || 'category'}`}>Edit</AppButton>
        <AppButton variant="danger" size="sm" icon={<IconTrash size={13} />} disabled={busy || showingPrevious} onClick={() => { setDeleteFailure(''); setDeleteRow(row); }} aria-label={`Delete ${row.category_name || 'category'}`}>Delete</AppButton></>;
    return <PageContainer className="org-report-page org-category-page">
        <AppFilterBar className="org-category-filters" onApply={apply} onReset={() => applyFilters({ q: '', main: [] })} applyLabel="Apply categories"
            activeFilters={[...(filters.q ? [{ key: 'q', label: 'Category search applied', onRemove: () => applyFilters({ ...filters, q: '' }) }] : []), ...filters.main.map((main) => ({ key: main, label: categoryMainLabel(main), onRemove: () => applyFilters({ ...filters, main: filters.main.filter((value) => value !== main) }) }))]}
            actions={<><AppButton className="org-category-apply" variant="secondary" onClick={apply} disabled={busy}>Apply categories</AppButton>
                <AppButton variant="secondary" icon={<IconRefresh size={13} />} loading={listQ.isFetching} disabled={busy} onClick={listQ.refetch}>Refresh</AppButton>
                <AppButton variant="secondary" icon={<IconUpload size={13} />} disabled={busy} onClick={() => setBulkOpen(true)}>Bulk upload</AppButton>
                <AppButton variant="secondary" icon={<IconDownload size={13} />} loading={operation === 'export'} disabled={busy} onClick={onExport}>Export filtered</AppButton>
                <AppButton ref={addRef} variant="primary" icon={<IconPlus size={13} />} disabled={busy} onClick={() => openForm()}>Add category</AppButton></>}>
            <AppSearchBar label="Search categories" value={filterDraft.q} disabled={busy} onChange={(q) => { if (pending.current) return; setFilterDraft((current) => ({ ...current, q })); if (!q && (filters.q || page !== 1)) { clearDraftRef.current = { ...filterDraft, q: '' }; applyFilters({ ...filters, q: '' }); } }} placeholder="Category name or main category" onSubmit={apply} />
            <AppDropdown label="Main category filter" multiple value={filterDraft.main} options={CATEGORY_MAIN_OPTIONS} disabled={busy} onChange={(main) => setFilterDraft((current) => ({ ...current, main }))} placeholder="All main categories" />
        </AppFilterBar>
        {filterSignature(filterDraft) !== filterSignature(filters) && <p className="org-report-note" role="status">Filters changed. Apply categories to update the list.</p>}
        {showingPrevious && <p className="org-report-notice" role="status">Loading the requested filters. Previously loaded categories remain visible.</p>}
        {listQ.backgroundError && <p className="org-report-notice" role="status">Refresh failed. Previously loaded categories remain visible; use Refresh to retry.</p>}
        {listFailure && <p className="org-report-error" ref={exportFailureRef} tabIndex={-1} role="alert">{listFailure}</p>}
        <SectionCard id="org-category-list" title="Categories" sub={data ? `${orgCount(pagination?.total)} matching categories` : 'Category master records'}>
            <AppDataTable caption="Category directory" rows={rows} loading={listQ.loading && !listQ.error} refreshing={listQ.isFetching && Boolean(data)} error={listQ.error} onRetry={listQ.refetch}
                columns={[{ key: 'category_name', label: 'Category', render: (row) => <strong title={row.category_name}>{row.category_name || 'Not recorded'}</strong> },
                    { key: 'main_category', label: 'Main category', render: (row) => categoryMainLabel(row.main_category) },
                    { key: 'is_active', label: 'Status', render: (row) => categoryStatus(row.is_active) }, { key: 'created_at', label: 'Created · IST', render: (row) => orgDate(row.created_at) }]}
                actions={actions} getRowId={(row) => row.id} mobileCard={(row) => <MobileDataCard title={row.category_name || 'Not recorded'} fields={[
                    { label: 'Main category', value: categoryMainLabel(row.main_category) }, { label: 'Status', value: categoryStatus(row.is_active) }, { label: 'Created · IST', value: orgDate(row.created_at) },
                ]} />}
                emptyTitle={filters.q || filters.main.length ? 'No categories match these filters' : 'No categories yet'} emptyMessage="Change the filters or add a category under a main category."
                pagination={{ page: pagination?.page || page, pageCount: pagination?.pages ?? 0, totalRecords: pagination?.total ?? 0, onChange: setPage, loading: listQ.isFetching || busy }} />
        </SectionCard>
        <FormDrawer open={drawer.open} title={drawer.editing ? 'Edit category' : 'Add category'} className="org-category-drawer"
            sub={drawer.editing ? 'Update the category name and main category.' : 'Create a product category under a main category.'} onClose={discard} isDirty={dirty} busy={busy} initialFocusRef={nameRef} fallbackFocusRef={addRef}
            discardTitle="Discard category changes?" discardMessage="Your unsaved category name and main category will be discarded." discardConfirmLabel="Discard changes" discardCancelLabel="Keep editing"
            footer={({ requestClose }) => <div className="org-category-form-actions"><AppButton variant="secondary" disabled={busy} onClick={requestClose}>Cancel</AppButton>
                <AppButton variant="primary" onClick={onSubmit} loading={operation === 'save'} disabled={busy || serverChanged} icon={<IconCheck size={13} />}>{drawer.editing ? 'Save changes' : 'Add category'}</AppButton></div>}>
            <form ref={formRef} onSubmit={onSubmit} className="org-category-form" noValidate>
                {dirty && <p className="org-report-note">Unsaved draft retained while you navigate in this session.</p>}
                {serverChanged && <div className="org-report-notice" role="status"><p>This category changed after editing began. Review the latest record before saving.</p>
                    <AppButton variant="secondary" disabled={busy} onClick={() => requestLoadLatest(observed)}>Load latest category</AppButton></div>}
                <AppDropdown id="org-category-main_category" label="Main category" required value={form.main_category} disabled={busy} options={CATEGORY_MAIN_OPTIONS} allowClear={false}
                    onChange={(main_category) => { setForm((current) => ({ ...current, main_category })); setTouched((current) => ({ ...current, main_category: true })); }} error={fieldError('main_category')} />
                <AppInput ref={nameRef} id="org-category-category_name" label="Category name" required value={form.category_name} disabled={busy} onChange={(category_name) => setForm((current) => ({ ...current, category_name }))}
                    onBlur={() => setTouched((current) => ({ ...current, category_name: true }))} error={fieldError('category_name')} placeholder="e.g. 22K Bangle" autoComplete="off" />
                {/* GAP-06 part (3). Switching a category off is the SAFE correction:
                    the stock re-link never reads is_active, so every past figure
                    keeps its category. Deleting or renaming is what re-labels
                    history, and the server now refuses that with a 409 telling
                    the admin to deactivate — this is the control that answer
                    points at. Editing only: a new category is active already. */}
                {drawer.editing && <div className="org-category-status-field">
                    <AppCheckbox id="org-category-is_active" label="Active" checked={form.is_active !== false} disabled={busy}
                        onChange={(is_active) => { setForm((current) => ({ ...current, is_active })); setTouched((current) => ({ ...current, is_active: true })); }} />
                    <p className="app-field__hint">Switch this off to retire a wrong category. Every past stock figure keeps the category it was recorded under.</p>
                    {fieldError('is_active') && <p role="alert" className="org-report-error">{fieldError('is_active')}</p>}
                </div>}
                {formFailure && <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p>}
            </form>
            {/* OB-28 (owner decision, thirteenth batch, ref CLEANUP-R3-G3-FU3): who
                changed this record and when, from audit.entity_change_events. The panel
                repeats this screen's admin scope itself, so it can only ever narrow it. */}
            {drawer.editing && <EntityHistoryPanel entityType="category" entityId={drawer.editing.id} recordLabel="this category" />}
        </FormDrawer>
        <ConfirmDialog open={Boolean(loadLatestConfirm)} title="Discard category changes?" message="Your unsaved category name and main category will be discarded." confirmLabel="Discard changes" cancelLabel="Keep editing"
            onCancel={() => setLoadLatestConfirm(null)} onConfirm={() => { const action = loadLatestConfirm?.action; setLoadLatestConfirm(null); action?.(); }} />
        <ConfirmDialog open={Boolean(deleteRow)} busy={operation === 'delete'} title="Delete category?" confirmLabel="Delete" fallbackFocusRef={addRef}
            message={<>{deleteRow ? `Deleting “${deleteRow.category_name}” re-labels every past stock figure recorded under that name as “Others”, value included, on every past date. Switch it off instead to keep that history.` : ''}{deleteFailure && <span className="org-category-delete-error" role="alert">{deleteFailure}</span>}</>}
            onCancel={() => { if (!pending.current) setDeleteRow(null); }} onConfirm={onDelete} />
        <BulkUploadDialog open={bulkOpen} title="Bulk Upload - Categories" acceptedColumns={['Main Category', 'Category Name']} maxFileBytes={8 * 1024 * 1024} onClose={() => setBulkOpen(false)} onDownloadTemplate={orgApi.categoriesTemplate} onUpload={onBulkUpload} />
    </PageContainer>;
}
export default CategoriesList;
