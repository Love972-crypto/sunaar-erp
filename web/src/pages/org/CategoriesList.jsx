import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import { Drawer, PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { FieldGrid, SelectField, TextField } from '../../anvatrix/Fields.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount, orgDate } from './orgReportModel.js';
import { CATEGORY_MAIN_OPTIONS, categoryMainLabel, categoryStatus, categoryForm, categoryFingerprint, validateCategory, categoryFilters, categoryFilterParams, emptyCategoryDraft, sanitizeCategoryDraft } from './categoryModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';

const positivePage = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
const filterSignature = (value) => JSON.stringify(value);
export const CategoriesList = () => {
    const { user } = useAuth();
    const actorKey = `${user?.account_type}:${user?.id}:${user?.role}`;
    return <CategoryDirectory key={actorKey} actorKey={actorKey} />;
};
function CategoryDirectory({ actorKey }) {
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
    useEffect(() => {
        if (!drawer.open) return;
        requestAnimationFrame(() => document.getElementById('org-category-category_name')?.focus());
    }, [drawer.open]);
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
    const items = rows.map((row) => ({
        id: String(row.id),
        title: row.category_name || 'Not recorded',
        meta: categoryMainLabel(row.main_category),
        figure: categoryStatus(row.is_active),
        facts: [
            { k: 'Category', v: row.category_name || 'Not recorded' },
            { k: 'Main category', v: categoryMainLabel(row.main_category) },
            { k: 'Status', v: categoryStatus(row.is_active) },
            { k: 'Created · IST', v: orgDate(row.created_at) },
        ],
        actions: (
            <>
                <Button label="Edit" variant="ghost" size="sm" disabled={busy || showingPrevious} onClick={() => openForm(row)} />
                <Button label="Delete" variant="danger" size="sm" disabled={busy || showingPrevious} onClick={() => { setDeleteFailure(''); setDeleteRow(row); }} />
            </>
        ),
    }));
    return (
        <Surface className="org-report-page org-category-page">
            <PageHeader
                title="Categories"
                subtitle="Create, search and bulk-upload product categories."
                primary={<Button label="Add category" disabled={busy} onClick={() => openForm()} />}
                secondary={(
                    <>
                        <Button label="Refresh" variant="ghost" disabled={busy} onClick={listQ.refetch} />
                        <Button label="Bulk upload" variant="ghost" disabled={busy} onClick={() => setBulkOpen(true)} />
                        <Button label="Export filtered" variant="ghost" disabled={busy} onClick={onExport} />
                    </>
                )}
            />
            {/* Enter in the search box applies the drafted filters, as the Apply button does (IME composition excluded). */}
            <div style={{ display: 'contents' }} onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.target?.type !== 'search' || event.nativeEvent.isComposing || event.keyCode === 229) return;
                event.preventDefault(); apply();
            }}>
            <Tools
                ariaLabel="Category filters"
                search={filterDraft.q}
                searchLabel="Search categories"
                searchPlaceholder="Category name or main category"
                onSearch={(q) => {
                    if (pending.current) return;
                    setFilterDraft((current) => ({ ...current, q }));
                    if (!q && (filters.q || page !== 1)) {
                        clearDraftRef.current = { ...filterDraft, q: '' };
                        applyFilters({ ...filters, q: '' });
                    }
                }}
                filters={[
                    {
                        type: 'multi',
                        key: 'main',
                        label: 'Main category filter',
                        values: filterDraft.main,
                        options: CATEGORY_MAIN_OPTIONS,
                        onChange: (main) => { if (!busy) setFilterDraft((current) => ({ ...current, main })); },
                        placeholder: 'All main categories',
                        disabled: busy,
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply categories" onClick={apply} disabled={busy} />
                        <Button label="Reset" variant="ghost" disabled={busy} onClick={() => applyFilters({ q: '', main: [] })} />
                    </>
                )}
            />
            </div>
            {filterSignature(filterDraft) !== filterSignature(filters) ? <Banner tone="info" title="Filters changed" body="Apply categories to update the list." /> : null}
            {showingPrevious ? <Banner tone="info" title="Loading filters" body="Previously loaded categories remain visible." /> : null}
            {listQ.backgroundError ? <Banner tone="warning" title="Refresh failed" body="Previously loaded categories remain visible; use Refresh to retry." action={<Button label="Refresh" variant="ghost" onClick={listQ.refetch} />} /> : null}
            {listFailure ? <p ref={exportFailureRef} tabIndex={-1} role="alert"><Banner tone="danger" title="Export failed" body={listFailure} /></p> : null}

            <div id="org-category-list">
                <h2 className="ax-section-title">Categories</h2>
                <p className="ax-muted">{data ? `${orgCount(pagination?.total)} matching categories` : 'Category master records'}</p>
                {listQ.loading && !listQ.error && !data ? <SkeletonRows count={4} /> : null}
                {listQ.error && !data ? <Banner tone="danger" title="Could not load categories" body={String(listQ.error)} action={<Button label="Try again" variant="ghost" onClick={listQ.refetch} />} /> : null}
                {data ? (
                    <>
                        <RecordList items={items} empty={filters.q || filters.main.length ? 'No categories match these filters' : 'No categories yet'} />
                        <Pager page={pagination?.page || page} pages={pagination?.pages ?? 0} records={pagination?.total ?? 0} recordLabel="Records" onGo={setPage} />
                    </>
                ) : null}
            </div>

            <Drawer
                open={drawer.open}
                title={drawer.editing ? 'Edit category' : 'Add category'}
                sub={drawer.editing ? 'Update the category name and main category.' : 'Create a product category under a main category.'}
                onClose={discard}
                isDirty={dirty}
                busy={busy}
                discardTitle="Discard category changes?"
                discardMessage="Your unsaved category name and main category will be discarded."
                discardConfirmLabel="Discard changes"
                discardCancelLabel="Keep editing"
                footer={({ requestClose }) => (
                    <>
                        <Button label="Cancel" variant="ghost" disabled={busy} onClick={requestClose} />
                        <Button label={drawer.editing ? 'Save changes' : 'Add category'} disabled={busy || serverChanged} onClick={onSubmit} />
                    </>
                )}
            >
                <form ref={formRef} onSubmit={onSubmit} className="org-category-form" noValidate>
                    {dirty ? <Banner tone="info" title="Unsaved draft" body="Unsaved draft retained while you navigate in this session." /> : null}
                    {serverChanged ? (
                        <Banner
                            tone="warning"
                            title="Category changed"
                            body="This category changed after editing began. Review the latest record before saving."
                            action={<Button label="Load latest category" variant="ghost" disabled={busy} onClick={() => requestLoadLatest(observed)} />}
                        />
                    ) : null}
                    <FieldGrid>
                        <SelectField
                            label="Main category"
                            value={form.main_category}
                            disabled={busy}
                            options={CATEGORY_MAIN_OPTIONS}
                            onChange={(main_category) => { setForm((current) => ({ ...current, main_category })); setTouched((current) => ({ ...current, main_category: true })); }}
                            error={fieldError('main_category')}
                        />
                        <TextField
                            id="org-category-category_name"
                            label="Category name"
                            required
                            value={form.category_name}
                            disabled={busy}
                            onChange={(category_name) => setForm((current) => ({ ...current, category_name }))}
                            onBlur={() => setTouched((current) => ({ ...current, category_name: true }))}
                            error={fieldError('category_name')}
                            placeholder="e.g. 22K Bangle"
                        />
                    </FieldGrid>
                    {/* GAP-06 part (3). Switching a category off is the SAFE correction:
                        the stock re-link never reads is_active, so every past figure
                        keeps its category. Deleting or renaming is what re-labels
                        history, and the server now refuses that with a 409 telling
                        the admin to deactivate — this is the control that answer
                        points at. Editing only: a new category is active already. */}
                    {drawer.editing ? (
                        <div className="org-category-status-field">
                            <label className="ax-check" data-disabled={busy || undefined} htmlFor="org-category-is_active">
                                <span className="ax-check-box">
                                    <input
                                        id="org-category-is_active"
                                        type="checkbox"
                                        checked={form.is_active !== false}
                                        disabled={busy}
                                        onChange={(event) => {
                                            const is_active = event.target.checked;
                                            setForm((current) => ({ ...current, is_active }));
                                            setTouched((current) => ({ ...current, is_active: true }));
                                        }}
                                    />
                                    <span className="ax-check-mark" aria-hidden="true">✓</span>
                                </span>
                                <span className="ax-check-text">Active</span>
                            </label>
                            <p className="ax-muted">Switch this off to retire a wrong category. Every past stock figure keeps the category it was recorded under.</p>
                            {fieldError('is_active') ? <p role="alert" className="org-report-error">{fieldError('is_active')}</p> : null}
                        </div>
                    ) : null}
                    {formFailure ? <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p> : null}
                </form>
                {drawer.editing ? <EntityHistoryPanel entityType="category" entityId={drawer.editing.id} recordLabel="this category" /> : null}
            </Drawer>
            <ConfirmDialog open={Boolean(loadLatestConfirm)} title="Discard category changes?" message="Your unsaved category name and main category will be discarded." confirmLabel="Discard changes" cancelLabel="Keep editing"
                onCancel={() => setLoadLatestConfirm(null)} onConfirm={() => { const action = loadLatestConfirm?.action; setLoadLatestConfirm(null); action?.(); }} />
            <ConfirmDialog open={Boolean(deleteRow)} busy={operation === 'delete'} title="Delete category?" confirmLabel="Delete"
                message={<>{deleteRow ? `Deleting “${deleteRow.category_name}” re-labels every past stock figure recorded under that name as “Others”, value included, on every past date. Switch it off instead to keep that history.` : ''}{deleteFailure && <span className="org-category-delete-error" role="alert">{deleteFailure}</span>}</>}
                onCancel={() => { if (!pending.current) setDeleteRow(null); }} onConfirm={onDelete} />
            <BulkUploadDialog open={bulkOpen} title="Bulk Upload - Categories" acceptedColumns={['Main Category', 'Category Name']} maxFileBytes={8 * 1024 * 1024} onClose={() => setBulkOpen(false)} onDownloadTemplate={orgApi.categoriesTemplate} onUpload={onBulkUpload} />
        </Surface>
    );
}
export default CategoriesList;
