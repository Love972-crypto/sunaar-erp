import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { DataTable }       from '../../components/ui/DataTable.jsx';
import { FormDrawer }      from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog }   from '../../components/ui/ConfirmDialog.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import {
    IconPlus, IconUpload, IconDownload, IconCheck, IconX,
    IconEdit, IconTrash,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const PER_PAGE = 20;

const MAIN_OPTIONS = [
    { value: 'gold-plain',         label: 'Gold Plain'        },
    { value: 'diamond-jewellery',  label: 'Diamond Jewellery' },
    { value: 'pjws',               label: 'PJWS'              },
    { value: 'others',             label: 'Others'            },
];

const EMPTY = { main_category: 'gold-plain', category_name: '' };

const validate = (c) => {
    const e = {};
    if (!c.main_category)         e.main_category = 'Main Category required.';
    if (!c.category_name?.trim()) e.category_name = 'Category Name required.';
    return e;
};

export const CategoriesList = () => {
    const [data, setData]       = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]       = useState(false);
    const [q, setQ]             = useState('');
    const [main, setMain]       = useState([]);   // multi-select array
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [drawer, setDrawer]   = useState({ open: false, editing: null });
    const [form, setForm]       = useState(EMPTY);
    const [errors, setErrors]   = useState({});
    const [saving, setSaving]   = useState(false);
    const [confirm, setConfirm] = useState({ open: false, row: null });
    const [delBusy, setDelBusy] = useState(false);
    const [bulkOpen, setBulkOpen] = useState(false);

    const load = async () => {
        setBusy(true);
        try {
            const res = await orgApi.categoriesList({ q, main, page, perPage });
            setData(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load categories.'));
        } finally { setBusy(false); }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [q, main, page, perPage]);

    const openAdd  = () => { setDrawer({ open: true, editing: null });  setForm(EMPTY);                                setErrors({}); };
    const openEdit = (row) => { setDrawer({ open: true, editing: row }); setForm({ main_category: row.main_category, category_name: row.category_name }); setErrors({}); };
    const close    = () => { if (!saving) setDrawer({ open: false, editing: null }); };

    const onSubmit = async (e) => {
        e.preventDefault();
        const errs = validate(form);
        setErrors(errs);
        if (Object.keys(errs).length) return;
        setSaving(true);
        try {
            if (drawer.editing) {
                await orgApi.categoryUpdate(drawer.editing.id, form);
                toast.success('Category updated.');
            } else {
                await orgApi.categoryCreate(form);
                toast.success('Category added.');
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
            await orgApi.categoryDelete(confirm.row.id);
            toast.success('Category deleted.');
            setConfirm({ open: false, row: null });
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Delete failed.'));
        } finally { setDelBusy(false); }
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

    const mainLabel = (v) => MAIN_OPTIONS.find((o) => o.value === v)?.label || v;

    const columns = [
        { key: 'main_category', header: 'Main Category',
          render: (r) => <span className="pill pill-mid">{mainLabel(r.main_category)}</span> },
        { key: 'category_name', header: 'Category Name' },
        { key: 'is_active',     header: 'Status',
          render: (r) => <span className={`pill ${r.is_active ? 'pill-success' : 'pill-muted'}`}>
                            {r.is_active ? 'Active' : 'Inactive'}
                         </span> },
    ];

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label">Organisation</div>
                <h1 className="name">Categories</h1>
                <p className="tag">Master categories grouped under 4 main buckets.</p>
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
                        <div style={{ minWidth: 220 }}>
                            <SearchableSelect
                                multi
                                value={main}
                                onChange={(v) => { setPage(1); setMain(v); }}
                                options={MAIN_OPTIONS}
                                placeholder="All main categories"
                                allowClear
                            />
                        </div>
                        <button className="btn btn-ghost" onClick={() => setBulkOpen(true)}
                                style={{ padding: '10px 14px', fontSize: 11 }}>
                            <IconUpload size={13}/> Bulk
                        </button>
                        <button className="btn btn-ghost"
                                onClick={() => orgApi.categoriesExport()
                                    .catch((err) => toast.error(getApiErrorMessage(err, 'Export failed.')))}
                                style={{ padding: '10px 14px', fontSize: 11 }}>
                            <IconDownload size={13}/> Export
                        </button>
                        <button className="btn btn-primary" onClick={openAdd}
                                style={{ padding: '10px 16px', fontSize: 11 }}>
                            <IconPlus size={13}/> Add Category
                        </button>
                    </div>
                }
            />

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit Category' : 'Add Category'}
                sub="All fields are required."
                onClose={close}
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
                    <div className="d-field">
                        <span>Main Category</span>
                        <SearchableSelect
                            value={form.main_category}
                            onChange={(v) => { setForm({ ...form, main_category: v }); setErrors({ ...errors, main_category: undefined }); }}
                            options={MAIN_OPTIONS}
                            error={errors.main_category}
                        />
                    </div>
                    <label className="d-field">
                        <span>Category Name</span>
                        <input type="text" value={form.category_name}
                               onChange={(e) => { setForm({ ...form, category_name: e.target.value }); setErrors({ ...errors, category_name: undefined }); }}
                               placeholder="e.g. 22K Bangle" />
                        {errors.category_name && <em>{errors.category_name}</em>}
                    </label>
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
