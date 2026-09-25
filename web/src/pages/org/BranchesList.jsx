import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useSearchParams } from 'react-router-dom';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { BulkUploadDialog } from '../../components/ui/BulkUploadDialog.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { downloadCsv, fetchAllPages, toReportCsv } from '../../utils/csv.js';
import { businessToday } from '../../utils/salesReporting.js';
import { orgCount, orgFullCount } from './orgReportModel.js';
import {
    BRANCH_STATUS_OPTIONS, BRANCH_SELLS_OPTIONS, branchStatus, branchSellsLabel, branchTitle,
    branchForm, branchFingerprint, branchRecordFingerprint, branchPayload, validateBranchForm,
    branchFilters, branchFilterParams, branchMapUrl, branchLinkingNotice, emptyBranchDraft, sanitizeBranchDraft,
    BRANCH_OPENED_ON_HELP, branchOpenedOn,
} from './branchModel.js';
import { useOrgDirectoryDraft } from './useOrgDirectoryDraft.js';
import { EntityHistoryPanel } from './EntityHistoryPanel.jsx';
import { Drawer, PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { DateField, FieldGrid, SelectField, TextAreaField, TextField } from '../../anvatrix/Fields.jsx';
import { formatDate } from '../../anvatrix/format.js';

const positivePage = (value) => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1);
const signature = (value) => JSON.stringify(value);
const EMPTY_FILTERS = { q: '', code: [], location: [], state: [] };

export const BranchesList = () => {
    const { user } = useAuth();
    const actorKey = `${user?.account_type}:${user?.id}:${user?.role}`;
    return <BranchDirectory key={actorKey} actorKey={actorKey} />;
};

function BranchDirectory({ actorKey }) {
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => branchFilters(params), [params]);
    const [filterDraft, setFilterDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const page = positivePage(params.get('page'));
    const pending = useRef(false);
    const [operation, setOperation] = useState('');
    const busy = Boolean(operation);
    const draft = useOrgDirectoryDraft(actorKey, 'branches', emptyBranchDraft, sanitizeBranchDraft);
    const { drawer, form, baseline } = draft.state;
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const [touched, setTouched] = useState({});
    const [attempted, setAttempted] = useState(false);
    const [formFailure, setFormFailure] = useState('');
    const [listFailure, setListFailure] = useState('');
    const [linkingNotice, setLinkingNotice] = useState('');
    const [loadLatestConfirm, setLoadLatestConfirm] = useState(null);
    const [rowAction, setRowAction] = useState(null);
    const [actionFailure, setActionFailure] = useState('');
    const [bulkOpen, setBulkOpen] = useState(false);
    const failureRef = useRef(null);
    const exportFailureRef = useRef(null);
    const facetsQ = useApiQuery(['org', 'branches', 'facets', actorKey], orgApi.branchesFacets, { refetchOnMount: 'always' });
    const listQ = useApiQuery(
        ['org', 'branches', 'registry', actorKey, { ...filters, page, perPage: PAGINATION_PAGE_SIZE }],
        async () => ({ ...(await orgApi.branchesList({ ...filters, page, perPage: PAGINATION_PAGE_SIZE })), applied: filters }),
        { placeholderData: (previous) => previous, refetchOnMount: 'always' },
    );
    const data = listQ.data;
    const rows = data?.data || [];
    const pagination = data?.pagination;
    const showingPrevious = data?.applied && signature(data.applied) !== signature(filters);
    const dirty = drawer.open && branchFingerprint(form) !== branchFingerprint(baseline);
    const observed = drawer.editing && rows.find((row) => row.id === drawer.editing.id);
    const serverUnavailable = Boolean(drawer.editing && data && !listQ.isFetching && !showingPrevious && !observed);
    const serverChanged = Boolean(observed && branchRecordFingerprint(observed) !== branchRecordFingerprint(drawer.editing));
    const actionObserved = rowAction && rows.find((row) => row.id === rowAction.row.id);
    const actionUnavailable = Boolean(rowAction && data && !listQ.isFetching && !showingPrevious && !actionObserved);
    const actionChanged = Boolean(actionObserved && branchRecordFingerprint(actionObserved) !== branchRecordFingerprint(rowAction.row));
    const errors = validateBranchForm(form);
    const statusOptions = form.is_active === ''
        ? [{ value: '', label: 'Not recorded · unchanged', disabled: true }, ...BRANCH_STATUS_OPTIONS]
        : BRANCH_STATUS_OPTIONS;
    const sellsOptions = form.sells === ''
        ? [{ value: '', label: 'Not recorded · unchanged', disabled: true }, ...BRANCH_SELLS_OPTIONS]
        : BRANCH_SELLS_OPTIONS;
    const setPage = useCallback((next) => {
        if (!pending.current) setParams(branchFilterParams(params, filters, positivePage(next)), { replace: true });
    }, [params, filters, setParams]);

    useEffect(() => { setFilterDraft(clearDraftRef.current || filters); clearDraftRef.current = null; }, [filters]);
    useEffect(() => () => { if (!draftRef.current.read().dirty) draftRef.current.reset(); }, []);
    useEffect(() => { if (formFailure && !busy) failureRef.current?.focus(); }, [formFailure, busy]);
    useEffect(() => { if (listFailure && !busy) exportFailureRef.current?.focus(); }, [listFailure, busy]);
    useEffect(() => {
        if (data && !listQ.isFetching && !showingPrevious && page > positivePage(pagination?.pages)) setPage(positivePage(pagination?.pages));
    }, [data, listQ.isFetching, showingPrevious, page, pagination?.pages, setPage]);
    useEffect(() => {
        const unload = (event) => { if (dirty || pending.current) { event.preventDefault(); event.returnValue = ''; } };
        window.addEventListener('beforeunload', unload);
        return () => window.removeEventListener('beforeunload', unload);
    }, [dirty]);
    useEffect(() => {
        if (!drawer.open) return;
        requestAnimationFrame(() => document.getElementById('org-branches-code')?.focus());
    }, [drawer.open]);

    const begin = (name) => { if (pending.current) return false; pending.current = true; setOperation(name); return true; };
    const finish = () => { pending.current = false; setOperation(''); };
    const invalidate = () => {
        queryClient.invalidateQueries({ queryKey: ['org', 'branches'] });
        queryClient.invalidateQueries({ queryKey: ['org', 'dashboard'] });
    };
    const applyFilters = (next) => { if (!pending.current) setParams(branchFilterParams(params, next), { replace: true }); };
    const apply = () => { if (pending.current) return false; applyFilters(filterDraft); return true; };
    const discard = () => { draft.reset(); setTouched({}); setAttempted(false); setFormFailure(''); };
    /* "Load latest" keeps a page-level prompt: it discards and then reopens the form on
       the latest record, a follow-up action the drawer close guard cannot express. */
    const requestLoadLatest = (row) => {
        if (pending.current) return;
        if (dirty) setLoadLatestConfirm({ action: () => openForm(row) });
        else openForm(row);
    };
    const openForm = (row = null) => {
        if (pending.current) return;
        const value = branchForm(row);
        draft.update({ drawer: { open: true, editing: row }, form: value, baseline: value });
        setTouched({});
        setAttempted(false);
        setFormFailure('');
    };
    const updateField = (key, value) => {
        if (!pending.current) draft.update((current) => ({ form: { ...current.form, [key]: key === 'code' ? String(value || '').toUpperCase() : value } }));
    };
    const fieldError = (key) => (attempted || touched[key] ? errors[key] : undefined);
    const touch = (key) => setTouched((current) => ({ ...current, [key]: true }));
    const onSubmit = async (event) => {
        event?.preventDefault();
        if (pending.current || serverChanged || serverUnavailable || (drawer.editing && (listQ.isFetching || listQ.refreshError))) return;
        setAttempted(true);
        const invalid = Object.keys(validateBranchForm(form));
        if (invalid.length) {
            requestAnimationFrame(() => document.getElementById(`org-branches-${invalid[0]}`)?.focus());
            return;
        }
        if (!begin('save')) return;
        setFormFailure('');
        try {
            const result = drawer.editing
                ? await orgApi.branchUpdate(drawer.editing.id, branchPayload(form, drawer.editing))
                : await orgApi.branchCreate(branchPayload(form));
            toast.success(drawer.editing ? 'Showroom updated.' : 'Showroom added.');
            setLinkingNotice(branchLinkingNotice(result));
            discard();
            invalidate();
        } catch (error) {
            setFormFailure(getApiErrorMessage(error, 'Save failed. Your changes are retained.'));
        } finally {
            finish();
        }
    };
    const openAction = (type, row) => { if (!pending.current) { setRowAction({ type, row }); setActionFailure(''); } };
    const onRowAction = async () => {
        if (!rowAction || pending.current) return;
        if (actionUnavailable) { setRowAction(null); return; }
        if (actionChanged) { setRowAction(null); openForm(actionObserved); return; }
        if (listQ.refreshError) { await listQ.refetch(); return; }
        if (listQ.isFetching || showingPrevious || !begin(rowAction.type)) return;
        setActionFailure('');
        try {
            if (rowAction.type === 'delete') {
                await orgApi.branchDelete(rowAction.row.id);
                setLinkingNotice('');
            } else if (rowAction.type === 'sells') {
                const result = await orgApi.branchUpdate(rowAction.row.id, {
                    ...branchPayload(branchForm(rowAction.row), rowAction.row),
                    sells: !rowAction.row.sells,
                });
                setLinkingNotice(branchLinkingNotice(result));
            } else {
                const result = await orgApi.branchUpdate(rowAction.row.id, {
                    ...branchPayload(branchForm(rowAction.row), rowAction.row),
                    is_active: !rowAction.row.is_active,
                });
                setLinkingNotice(branchLinkingNotice(result));
            }
            toast.success(
                rowAction.type === 'delete'
                    ? 'Showroom deleted.'
                    : rowAction.type === 'sells'
                        ? (rowAction.row.sells ? 'Showroom marked warehouse.' : 'Showroom marked as sells.')
                        : (rowAction.row.is_active ? 'Showroom marked inactive.' : 'Showroom marked active.'),
            );
            setRowAction(null);
            invalidate();
        } catch (error) {
            setActionFailure(getApiErrorMessage(error, 'The change could not be saved. Try again.'));
        } finally {
            finish();
        }
    };
    const onBulkUpload = async (file) => {
        if (!begin('upload')) throw new Error('Another action is still running. Try again when it finishes.');
        try {
            const result = await orgApi.branchesBulk(file);
            setLinkingNotice(branchLinkingNotice(result));
            invalidate();
            return result;
        } finally {
            finish();
        }
    };
    const onExport = async () => {
        if (!begin('export')) return;
        setListFailure('');
        try {
            const result = await fetchAllPages(async (args) => {
                const response = await orgApi.branchesList(args);
                return { rows: response.data, pagination: response.pagination };
            }, filters, { perPage: PAGINATION_PAGE_SIZE });
            const meta = {
                report: 'Showrooms',
                scope: 'All showroom records, active and inactive',
                filters: [
                    ['Search', filters.q?.trim() || 'None'],
                    ['Showroom code', filters.code.length ? filters.code.join(', ') : 'All showrooms'],
                    ['Location', filters.location.length ? filters.location.join(', ') : 'All locations'],
                    ['State', filters.state.length ? filters.state.join(', ') : 'All states'],
                ],
                dateBasis: 'Not date-filtered; created time as recorded',
                coverage: 'Every record matching the filters, all pages, when the file was made',
            };
            downloadCsv(`branches-${businessToday()}.csv`, toReportCsv(meta, result.rows, [
                { key: 'code', label: 'Showroom Code', text: true },
                { key: 'location', label: 'Location' },
                { key: 'city', label: 'City' },
                { key: 'address', label: 'Address' },
                { key: 'state', label: 'State' },
                { key: 'gmap_link', label: 'Google Map Link' },
                { key: 'is_active', label: 'Active', format: (value) => (value === true ? true : value === false ? false : '') },
                { key: 'sells', label: 'Sells', format: (value) => (value === true ? true : value === false ? false : '') },
                { key: 'created_at', label: 'Created', format: (value) => value || '' },
            ]));
            toast.success(`Exported ${orgFullCount(result.total)} showroom records.`);
        } catch (error) {
            setListFailure(getApiErrorMessage(error, 'Export failed. No partial file was downloaded.'));
        } finally {
            finish();
        }
    };

    const activeFilters = [
        ...(filters.q ? [{ key: 'q', label: 'Showroom search applied', onRemove: () => applyFilters({ ...filters, q: '' }) }] : []),
        ...['code', 'location', 'state'].flatMap((key) => filters[key].map((value) => ({
            key: `${key}:${value}`,
            label: `${key === 'code' ? 'Code' : key === 'location' ? 'Location' : 'State'}: ${value}`,
            onRemove: () => applyFilters({ ...filters, [key]: filters[key].filter((item) => item !== value) }),
        }))),
    ];

    const mapLink = (value) => {
        const href = branchMapUrl(value);
        if (href) {
            return (
                <a className="org-report-link" href={href} target="_blank" rel="noopener noreferrer">
                    Open map link <span className="sr-only">(new tab)</span>
                </a>
            );
        }
        return <span>{value ? 'Map link unavailable · invalid address' : 'Map link not recorded'}</span>;
    };

    const items = rows.map((row) => {
        const statusKnown = row.is_active === true || row.is_active === false;
        const sellsKnown = row.sells === true || row.sells === false;
        const hasRequiredContext = !Object.keys(validateBranchForm(branchForm(row))).length;
        const disabled = busy || showingPrevious;
        return {
            id: String(row.id),
            title: branchTitle(row),
            meta: (
                <>
                    {row.code || 'Code not recorded'}
                    {' · '}
                    <span
                        className="ax-list-meta"
                        style={sellsKnown
                            ? (row.sells ? { color: 'var(--success)' } : undefined)
                            : { color: 'var(--warning)' }}
                    >
                        {sellsKnown ? branchSellsLabel(row.sells) : 'Sells not recorded'}
                    </span>
                </>
            ),
            figure: branchStatus(row.is_active),
            facts: [
                { k: 'Location', v: row.location || 'Not recorded' },
                { k: 'City', v: row.city || 'Not recorded' },
                { k: 'State', v: row.state || 'Not recorded' },
                { k: 'Status', v: branchStatus(row.is_active) },
                { k: 'Sells', v: branchSellsLabel(row.sells) },
                { k: 'Opening date', v: branchOpenedOn(row) ? formatDate(branchOpenedOn(row)) : 'Not set · taken from records' },
                { k: 'Address', v: row.address || 'Not recorded' },
                { k: 'Map', v: mapLink(row.gmap_link) },
            ],
            actions: (
                <>
                    <Button label="Edit" variant="ghost" size="sm" disabled={disabled} onClick={() => openForm(row)} />
                    <Button
                        label={row.is_active ? 'Deactivate' : 'Activate'}
                        variant="ghost"
                        size="sm"
                        disabled={disabled || !statusKnown || !hasRequiredContext}
                        onClick={() => openAction('status', row)}
                    />
                    <Button
                        label={row.sells ? 'Mark warehouse' : 'Mark sells'}
                        variant="ghost"
                        size="sm"
                        disabled={disabled || !sellsKnown || !hasRequiredContext}
                        onClick={() => openAction('sells', row)}
                    />
                    <Button label="Delete" variant="danger" size="sm" disabled={disabled} onClick={() => openAction('delete', row)} />
                </>
            ),
        };
    });

    const rowActionTitle = rowAction?.type === 'delete'
        ? 'Delete showroom?'
        : rowAction?.type === 'sells'
            ? (rowAction.row.sells ? 'Mark as warehouse?' : 'Mark as sells?')
            : (rowAction?.row.is_active ? 'Deactivate showroom?' : 'Activate showroom?');
    const rowActionConfirm = actionUnavailable
        ? 'Return to list'
        : actionChanged
            ? 'Review latest'
            : listQ.refreshError
                ? 'Refresh registry'
                : rowAction?.type === 'delete'
                    ? 'Delete'
                    : rowAction?.type === 'sells'
                        ? (rowAction.row.sells ? 'Mark warehouse' : 'Mark sells')
                        : (rowAction?.row.is_active ? 'Deactivate' : 'Activate');
    const rowActionTone = !actionChanged && !actionUnavailable && (rowAction?.type === 'delete' || rowAction?.row.is_active)
        ? 'danger'
        : 'primary';
    const rowActionMessage = rowAction && (
        <>
            {`“${branchTitle(rowAction.row)}” (${rowAction.row.code}) ${
                rowAction.type === 'delete'
                    ? 'will be permanently deleted. Linked business records can prevent deletion.'
                    : rowAction.type === 'sells'
                        ? (rowAction.row.sells
                            ? 'will be marked warehouse. Selling screens omit it; stock and organisation keep it.'
                            : 'will be marked as sells and return to selling screens when active.')
                        : (rowAction.row.is_active
                            ? 'will become inactive and leave operational showroom lists. It remains in this registry.'
                            : 'will become active in operational showroom lists. This does not establish a trading date.')
            }`}
            {actionUnavailable && <span className="org-branches-action-error" role="status">This showroom is no longer in the current results. Return to the registry and locate its latest record before continuing.</span>}
            {actionChanged && <span className="org-branches-action-error" role="status">This record changed. Review the latest row before continuing.</span>}
            {listQ.refreshError && <span className="org-branches-action-error" role="status">The registry refresh failed. Refresh it before confirming this change.</span>}
            {actionFailure && <span className="org-branches-action-error" role="alert">{actionFailure}</span>}
        </>
    );

    return (
        <Surface className="org-report-page org-branches-page">
            <PageHeader
                title="Showrooms"
                subtitle="Administrative registry includes inactive and unrecorded statuses. Sells marks showrooms versus warehouses."
                primary={<Button label="Add showroom" disabled={busy} onClick={() => openForm()} />}
                secondary={(
                    <>
                        <Button label="Refresh" variant="ghost" disabled={busy} onClick={() => { listQ.refetch(); facetsQ.refetch(); }} />
                        <Button label="Bulk upload" variant="ghost" disabled={busy} onClick={() => setBulkOpen(true)} />
                        <Button label="Export filtered" variant="ghost" disabled={busy} onClick={onExport} />
                    </>
                )}
            />
            <Tools
                ariaLabel="Showroom filters"
                search={filterDraft.q}
                searchLabel="Search showrooms"
                searchPlaceholder="Code, name or address"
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
                        key: 'code',
                        label: 'Showroom code',
                        values: filterDraft.code,
                        options: [...new Set([...(facetsQ.data?.codes || []), ...filterDraft.code])].map((value) => ({ value, label: value })),
                        onChange: (value) => { if (!busy && facetsQ.data) setFilterDraft((current) => ({ ...current, code: value })); },
                        placeholder: 'All codes',
                        disabled: busy,
                    },
                    {
                        type: 'multi',
                        key: 'location',
                        label: 'Location filter',
                        values: filterDraft.location,
                        options: [...new Set([...(facetsQ.data?.locations || []), ...filterDraft.location])].map((value) => ({ value, label: value })),
                        onChange: (value) => { if (!busy && facetsQ.data) setFilterDraft((current) => ({ ...current, location: value })); },
                        placeholder: 'All locations',
                        disabled: busy,
                    },
                    {
                        type: 'multi',
                        key: 'state',
                        label: 'State filter',
                        values: filterDraft.state,
                        options: [...new Set([...(facetsQ.data?.states || []), ...filterDraft.state])].map((value) => ({ value, label: value })),
                        onChange: (value) => { if (!busy && facetsQ.data) setFilterDraft((current) => ({ ...current, state: value })); },
                        placeholder: 'All states',
                        disabled: busy,
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply showroom filters" onClick={apply} disabled={busy} />
                        <Button label="Reset" variant="ghost" disabled={busy} onClick={() => applyFilters(EMPTY_FILTERS)} />
                    </>
                )}
            />
            {activeFilters.length ? (
                <p className="ax-muted">
                    Active filters: {activeFilters.map((item) => item.label).join(' · ')}
                </p>
            ) : null}
            {signature(filterDraft) !== signature(filters) ? <Banner tone="info" title="Filters changed" body="Apply showroom filters to update the registry." /> : null}
            {showingPrevious ? <Banner tone="info" title="Loading filters" body="Previously loaded showrooms remain visible." /> : null}
            {listQ.backgroundError ? <Banner tone="warning" title="Refresh failed" body="Previously loaded showrooms remain visible; use Refresh to retry." action={<Button label="Refresh" variant="ghost" onClick={listQ.refetch} />} /> : null}
            {facetsQ.refreshError ? <Banner tone="warning" title="Filter options could not be refreshed" body="Current selections remain visible." action={<Button label="Refresh filter options" variant="ghost" onClick={facetsQ.refetch} />} /> : null}
            {listFailure ? <p ref={exportFailureRef} tabIndex={-1} role="alert"><Banner tone="danger" title="Export failed" body={listFailure} /></p> : null}
            {linkingNotice ? <Banner tone="info" title="Linking" body={linkingNotice} /> : null}

            <div id="org-branches-list">
                <h2 className="ax-section-title">Showroom registry</h2>
                <p className="ax-muted">{data ? `${orgCount(pagination?.total)} matching showroom records` : 'All registered showrooms'}</p>
                {listQ.loading && !listQ.error && !data ? <SkeletonRows count={4} /> : null}
                {listQ.error && !data ? (
                    <Banner tone="danger" title="Could not load showrooms" body={String(listQ.error)} action={<Button label="Try again" variant="ghost" onClick={listQ.refetch} />} />
                ) : null}
                {data ? (
                    <>
                        <RecordList
                            items={items}
                            empty={activeFilters.length ? 'No showrooms match these filters' : 'No showrooms yet'}
                        />
                        <Pager
                            page={pagination?.page || page}
                            pages={pagination?.pages ?? 0}
                            records={pagination?.total ?? 0}
                            recordLabel="Records"
                            onGo={setPage}
                        />
                    </>
                ) : null}
            </div>

            <Drawer
                open={drawer.open}
                title={drawer.editing ? 'Edit showroom' : 'Add showroom'}
                sub="Keep address details current. Active status controls operational roster inclusion. Sells marks showrooms versus warehouses."
                onClose={discard}
                busy={busy}
                isDirty={dirty}
                discardTitle="Discard showroom changes?"
                discardMessage="Your unsaved showroom changes will be discarded."
                discardConfirmLabel="Discard changes"
                discardCancelLabel="Keep editing"
                footer={({ requestClose }) => (
                    <>
                        <Button label="Cancel" variant="ghost" disabled={busy} onClick={requestClose} />
                        <Button
                            label={drawer.editing ? 'Save changes' : 'Add showroom'}
                            disabled={busy || serverChanged || serverUnavailable || Boolean(drawer.editing && (listQ.isFetching || listQ.refreshError))}
                            onClick={onSubmit}
                        />
                    </>
                )}
            >
                <form onSubmit={onSubmit} className="org-branches-form" noValidate>
                    {dirty ? <Banner tone="info" title="Unsaved draft" body="Unsaved draft retained while you navigate in this session." /> : null}
                    {serverUnavailable ? <Banner tone="warning" title="Showroom unavailable" body="This showroom is no longer in the current results. Close this form and locate its latest record before saving." /> : null}
                    {serverChanged ? (
                        <Banner
                            tone="warning"
                            title="Showroom changed"
                            body="This showroom changed after editing began. Review the latest record before saving."
                            action={<Button label="Load latest showroom" variant="ghost" disabled={busy} onClick={() => requestLoadLatest(observed)} />}
                        />
                    ) : null}
                    {drawer.editing && listQ.refreshError ? (
                        <Banner
                            tone="warning"
                            title="Refresh required"
                            body="Refresh the registry before saving these changes."
                            action={<Button label="Refresh registry" variant="ghost" disabled={busy} onClick={listQ.refetch} />}
                        />
                    ) : null}
                    <FieldGrid>
                        <TextField
                            id="org-branches-code"
                            label="Showroom code"
                            required
                            value={form.code}
                            disabled={busy}
                            onChange={(value) => updateField('code', value)}
                            onBlur={() => touch('code')}
                            error={fieldError('code')}
                        />
                        <TextField
                            id="org-branches-location"
                            label="Location"
                            required
                            value={form.location}
                            disabled={busy}
                            onChange={(value) => updateField('location', value)}
                            onBlur={() => touch('location')}
                            error={fieldError('location')}
                        />
                        {drawer.editing?.name ? <p className="ax-muted">Display name retained: {drawer.editing.name}</p> : null}
                        <TextField
                            id="org-branches-city"
                            label="City"
                            required
                            value={form.city}
                            disabled={busy}
                            onChange={(value) => updateField('city', value)}
                            onBlur={() => touch('city')}
                            error={fieldError('city')}
                        />
                        <TextField
                            id="org-branches-state"
                            label="State"
                            required
                            value={form.state}
                            disabled={busy}
                            onChange={(value) => updateField('state', value)}
                            onBlur={() => touch('state')}
                            error={fieldError('state')}
                        />
                        <TextAreaField
                            id="org-branches-address"
                            label="Address"
                            required
                            value={form.address}
                            disabled={busy}
                            onChange={(value) => updateField('address', value)}
                            onBlur={() => touch('address')}
                            error={fieldError('address')}
                        />
                        <TextField
                            id="org-branches-gmap_link"
                            label="Map link"
                            required
                            value={form.gmap_link}
                            disabled={busy}
                            onChange={(value) => updateField('gmap_link', value)}
                            onBlur={() => touch('gmap_link')}
                            error={fieldError('gmap_link')}
                            help="Use a complete http:// or https:// link."
                        />
                        {branchMapUrl(form.gmap_link) ? mapLink(form.gmap_link) : null}
                        {drawer.editing ? (
                            <SelectField
                                label="Status"
                                value={form.is_active}
                                disabled={busy}
                                options={statusOptions}
                                placeholder="Not recorded · unchanged"
                                onChange={(value) => updateField('is_active', value)}
                            />
                        ) : null}
                        <SelectField
                            label="Sells"
                            value={form.sells}
                            disabled={busy}
                            options={sellsOptions}
                            placeholder="Not recorded · unchanged"
                            onChange={(value) => updateField('sells', value)}
                        />
                        <DateField
                            label="Opening date"
                            value={form.opened_on}
                            disabled={busy}
                            placeholder="Not set"
                            onChange={(value) => { updateField('opened_on', value || ''); touch('opened_on'); }}
                            error={fieldError('opened_on')}
                            help={BRANCH_OPENED_ON_HELP}
                        />
                        {form.opened_on ? (
                            <Button
                                label="Clear opening date"
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                onClick={() => updateField('opened_on', '')}
                            />
                        ) : null}
                    </FieldGrid>
                    <p className="ax-muted">
                        {drawer.editing
                            ? 'Inactive showrooms remain in this registry and are excluded from operational showroom lists. Warehouses stay on stock and organisation, leave selling screens. Unrecorded status stays unchanged unless you select a value.'
                            : 'New showrooms join the active selling roster. Registration alone does not set a trading date; fill in the opening date if the showroom has no sales, stock or collection history yet.'}
                    </p>
                    {formFailure ? <p ref={failureRef} tabIndex={-1} role="alert" className="org-report-error">{formFailure}</p> : null}
                </form>
                {drawer.editing ? <EntityHistoryPanel entityType="branch" entityId={drawer.editing.id} recordLabel="this showroom" /> : null}
            </Drawer>

            <ConfirmDialog
                open={Boolean(loadLatestConfirm)}
                title="Discard showroom changes?"
                message="Your unsaved showroom changes will be discarded."
                confirmLabel="Discard changes"
                cancelLabel="Keep editing"
                onCancel={() => setLoadLatestConfirm(null)}
                onConfirm={() => { const action = loadLatestConfirm?.action; setLoadLatestConfirm(null); action?.(); }}
            />
            <ConfirmDialog
                open={Boolean(rowAction)}
                busy={busy || Boolean(rowAction && listQ.isFetching)}
                tone={rowActionTone}
                title={rowActionTitle}
                confirmLabel={rowActionConfirm}
                message={rowActionMessage}
                onCancel={() => { if (!pending.current) setRowAction(null); }}
                onConfirm={onRowAction}
            />
            <BulkUploadDialog
                open={bulkOpen}
                title="Bulk Upload - Showrooms"
                templateNote="Showroom Code and City are required by the importer. Matching codes update existing records, including the importer-derived display name. Blank address, location, state and map values retain their stored values. Review partial results before retrying."
                acceptedColumns={['Showroom Code', 'Location', 'City', 'Address', 'State', 'Google Map Link']}
                maxFileBytes={8 * 1024 * 1024}
                onClose={() => setBulkOpen(false)}
                onDownloadTemplate={orgApi.branchesTemplate}
                onUpload={onBulkUpload}
            />
        </Surface>
    );
}

export default BranchesList;
