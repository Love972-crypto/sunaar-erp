import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { orgApi } from '../../api/org.js';
import { DataTable }        from '../../components/ui/DataTable.jsx';
import { FormDrawer }       from '../../components/ui/FormDrawer.jsx';
import { ConfirmDialog }    from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import {
    IconPlus, IconUpload, IconDownload, IconCheck, IconX,
    IconEdit, IconTrash,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const PER_PAGE = 20;
const EMPTY = { code: '', location: '', city: '', address: '', state: '', gmap_link: '' };

const validate = (b) => {
    const e = {};
    if (!b.code?.trim())     e.code     = 'Showroom Code is required.';
    else if (b.code.length > 20) e.code = 'Max 20 characters.';
    if (!b.location?.trim()) e.location = 'Location is required.';
    if (!b.city?.trim())     e.city     = 'City is required.';
    if (!b.address?.trim())  e.address  = 'Address is required.';
    if (!b.state?.trim())    e.state    = 'State is required.';
    if (!b.gmap_link?.trim())e.gmap_link= 'Google Map Link is required.';
    else if (!/^https?:\/\//i.test(b.gmap_link)) e.gmap_link = 'Must be a full URL (https://...).';
    return e;
};

export const BranchesList = () => {
    const [data, setData]       = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]       = useState(false);
    const [q, setQ]             = useState('');
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [facets, setFacets]   = useState({ codes: [], locations: [], states: [] });
    const [fCode, setFCode]     = useState([]);
    const [fLoc, setFLoc]       = useState([]);
    const [fState, setFState]   = useState([]);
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
            const res = await orgApi.branchesList({
                q, page, perPage,
                code:     fCode,
                location: fLoc,
                state:    fState,
            });
            setData(res);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load branches.'));
        } finally { setBusy(false); }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [page, perPage, q, fCode, fLoc, fState]);

    // Pull facet values for the 3 filter dropdowns (refreshed when data changes)
    const refreshFacets = () => orgApi.branchesFacets().then(setFacets).catch(() => {});
    useEffect(() => { refreshFacets(); }, []);

    const codeOptions  = useMemo(() => facets.codes.map((c)     => ({ value: c, label: c })), [facets.codes]);
    const locOptions   = useMemo(() => facets.locations.map((l) => ({ value: l, label: l })), [facets.locations]);
    const stateOptions = useMemo(() => facets.states.map((s)    => ({ value: s, label: s })), [facets.states]);

    const openAdd  = () => { setDrawer({ open: true, editing: null }); setForm(EMPTY); setErrors({}); };
    const openEdit = (row) => {
        setDrawer({ open: true, editing: row });
        setForm({
            code:      row.code      || '',
            location:  row.location  || '',
            city:      row.city      || '',
            address:   row.address   || '',
            state:     row.state     || '',
            gmap_link: row.gmap_link || '',
        });
        setErrors({});
    };
    const close = () => { if (!saving) setDrawer({ open: false, editing: null }); };

    const onChange = (k) => (e) => {
        const value = k === 'code' ? e.target.value.toUpperCase() : e.target.value;
        setForm((f) => ({ ...f, [k]: value }));
        if (errors[k]) setErrors((er) => ({ ...er, [k]: undefined }));
    };

    const onSubmit = async (e) => {
        e.preventDefault();
        const errs = validate(form);
        setErrors(errs);
        if (Object.keys(errs).length) return;
        setSaving(true);
        try {
            if (drawer.editing) {
                await orgApi.branchUpdate(drawer.editing.id, form);
                toast.success('Branch updated.');
            } else {
                await orgApi.branchCreate(form);
                toast.success('Branch added.');
            }
            setDrawer({ open: false, editing: null });
            load(); refreshFacets();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { setSaving(false); }
    };

    const onDelete = async () => {
        if (!confirm.row) return;
        setDelBusy(true);
        try {
            await orgApi.branchDelete(confirm.row.id);
            toast.success('Branch deleted.');
            setConfirm({ open: false, row: null });
            load(); refreshFacets();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Delete failed.'));
        } finally { setDelBusy(false); }
    };

    const onBulkUpload = async (file) => {
        try {
            const result = await orgApi.branchesBulk(file);
            toast.success(`Inserted ${result.inserted}, Updated ${result.updated}${result.errors?.length ? ', Errors ' + result.errors.length : ''}`);
            if (result.errors?.length) console.warn('Bulk errors:', result.errors);
            setBulkOpen(false);
            load(); refreshFacets();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Upload failed.'));
        }
    };

    const columns = [
        { key: 'code',     header: 'Showroom Code', render: (r) => <span className="mono-cell">{r.code}</span>, width: 140 },
        { key: 'location', header: 'Location' },
        { key: 'city',     header: 'City' },
        { key: 'state',    header: 'State' },
        { key: 'address',  header: 'Address',
            render: (r) => <span className="cell-truncate cell-address" title={r.address}>{r.address || '-'}</span> },
        { key: 'gmap_link', header: 'Map',
            render: (r) => r.gmap_link ? <a href={r.gmap_link} target="_blank" rel="noreferrer">Open</a> : '-' },
    ];

    return (
        <div className="page">
            <section className="greet rise d1">
                <div className="label">Organisation</div>
                <h1 className="name">Branches</h1>
                <p className="tag">Add, edit, search and bulk-upload your showrooms.</p>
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
                        <div style={{ minWidth: 170 }}>
                            <SearchableSelect
                                multi
                                value={fCode}
                                onChange={(v) => { setPage(1); setFCode(v); }}
                                options={codeOptions}
                                placeholder="All codes"
                            />
                        </div>
                        <div style={{ minWidth: 180 }}>
                            <SearchableSelect
                                multi
                                value={fLoc}
                                onChange={(v) => { setPage(1); setFLoc(v); }}
                                options={locOptions}
                                placeholder="All locations"
                            />
                        </div>
                        <div style={{ minWidth: 170 }}>
                            <SearchableSelect
                                multi
                                value={fState}
                                onChange={(v) => { setPage(1); setFState(v); }}
                                options={stateOptions}
                                placeholder="All states"
                            />
                        </div>
                        <button className="btn btn-ghost" onClick={() => setBulkOpen(true)}
                                style={{ padding: '10px 14px', fontSize: 11 }}>
                            <IconUpload size={13}/> Bulk
                        </button>
                        <button className="btn btn-ghost"
                                onClick={() => orgApi.branchesExport()
                                    .catch((err) => toast.error(getApiErrorMessage(err, 'Export failed.')))}
                                style={{ padding: '10px 14px', fontSize: 11 }}>
                            <IconDownload size={13}/> Export
                        </button>
                        <button className="btn btn-primary" onClick={openAdd}
                                style={{ padding: '10px 16px', fontSize: 11 }}>
                            <IconPlus size={13}/> Add Branch
                        </button>
                    </div>
                }
            />

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit Branch' : 'Add Branch'}
                sub={drawer.editing ? `Editing "${drawer.editing.code}"` : 'All fields are required.'}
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
                    <Field label="Showroom Code" value={form.code}     onChange={onChange('code')}
                           error={errors.code} placeholder="e.g. CHK" style={{ textTransform: 'uppercase' }} />
                    <Field label="Location"      value={form.location} onChange={onChange('location')}
                           error={errors.location} placeholder="Sector 22 / Panchkula" />
                    <Field label="City"          value={form.city}     onChange={onChange('city')}
                           error={errors.city} placeholder="Chandigarh" />
                    <Field label="State"         value={form.state}    onChange={onChange('state')}
                           error={errors.state} placeholder="Chandigarh" />
                    <Field label="Address"       value={form.address}  onChange={onChange('address')}
                           error={errors.address} placeholder="Full address" multiline />
                    <Field label="Google Map Link" value={form.gmap_link} onChange={onChange('gmap_link')}
                           error={errors.gmap_link} placeholder="https://maps.app.goo.gl/..." />
                </form>
            </FormDrawer>

            <BulkUploadDialog
                open={bulkOpen}
                title="Bulk Upload - Branches"
                acceptedColumns={['Showroom Code', 'Location', 'City', 'Address', 'State', 'Google Map Link']}
                onClose={() => setBulkOpen(false)}
                onDownloadTemplate={() => orgApi.branchesTemplate()}
                onUpload={onBulkUpload}
            />

            <ConfirmDialog
                open={confirm.open}
                busy={delBusy}
                title="Delete branch?"
                message={confirm.row ? `"${confirm.row.code} - ${confirm.row.location || confirm.row.city}" will be permanently deleted.` : ''}
                confirmLabel="Delete"
                onCancel={() => !delBusy && setConfirm({ open: false, row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

const Field = ({ label, value, onChange, error, placeholder, style, multiline }) => (
    <label className="d-field">
        <span>{label}</span>
        {multiline
            ? <textarea value={value} onChange={onChange} placeholder={placeholder} rows={3} />
            : <input type="text" value={value} onChange={onChange} placeholder={placeholder} style={style} />}
        {error && <em>{error}</em>}
    </label>
);

export default BranchesList;
