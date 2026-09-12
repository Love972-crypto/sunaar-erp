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
    EntityFilterPopover, AppTextarea, AppButton, AppInput, AppPagination, AppSearchBar, BrandLoader, SectionCard,
} from '../../components/shared/index.js';
import {
    IconPlus, IconUpload, IconDownload, IconCheck, IconX,
    IconEdit, IconTrash, IconSearch, IconPlay, IconStop,
} from '../../components/ui/Icons.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';

import './BranchesList.css';
import '../../styles/org-pages.css';

/* Inline filter funnel icon — used only in this page so kept local
 * rather than added to the global Icons set. Matches stroke style of
 * other icons (1.6px, 24×24 viewBox, currentColor). */
const IconFilter = ({ size = 14 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24"
         fill="none" stroke="currentColor" strokeWidth="1.7"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
    </svg>
);

const EMPTY = { code: '', location: '', city: '', address: '', state: '', gmap_link: '' };
const CODE_MAX = 20;
const ADDRESS_MIN = 10;

const validate = (b) => {
    const e = {};
    const code = (b.code || '').trim();
    if (!code)                          e.code = 'Showroom code is required.';
    else if (code.length > CODE_MAX)    e.code = `Maximum ${CODE_MAX} characters.`;
    else if (!/^[A-Z0-9_-]+$/.test(code)) e.code = 'Only uppercase letters, numbers, dash or underscore.';

    const loc = (b.location || '').trim();
    if (!loc)                e.location = 'Location is required.';
    else if (loc.length < 2) e.location = 'At least 2 characters.';

    const city = (b.city || '').trim();
    if (!city)                e.city = 'City is required.';
    else if (city.length < 2) e.city = 'At least 2 characters.';

    const state = (b.state || '').trim();
    if (!state)                e.state = 'State is required.';
    else if (state.length < 2) e.state = 'At least 2 characters.';

    const addr = (b.address || '').trim();
    if (!addr)                       e.address = 'Address is required.';
    else if (addr.length < ADDRESS_MIN) e.address = `At least ${ADDRESS_MIN} characters — include street + landmark.`;

    const map = (b.gmap_link || '').trim();
    if (!map)                              e.gmap_link = 'Google Maps link is required.';
    else if (!/^https?:\/\//i.test(map))   e.gmap_link = 'Must start with https://';
    else if (map.length < 12)              e.gmap_link = 'Link looks incomplete.';

    return e;
};

/* Small inline icon for "open URL in new tab" suffix on the map field.
 * Matches stroke style of the other icons in /components/ui/Icons.jsx. */
const IconExternal = ({ size = 14 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24"
         fill="none" stroke="currentColor" strokeWidth="1.7"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M15 3h6v6" />
        <path d="M10 14L21 3" />
        <path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" />
    </svg>
);



/* ─── Filter popover ─────────────────────────────────────────────────
 * Single trigger that opens a popover with toggle-chip sections for
 * codes / locations / states. Replaces three side-by-side dropdowns —
 * less visual weight, fully responsive (popover on desktop, bottom
 * sheet on mobile). */

const BranchesFilters = ({ codeOptions, locOptions, stateOptions, fCode, fLoc, fState, setFCode, setFLoc, setFState }) => (
    <EntityFilterPopover title="Filter branches" sections={[
        { key: 'code', label: 'Showroom code', options: codeOptions, selected: fCode, onChange: setFCode },
        { key: 'location', label: 'Location', options: locOptions, selected: fLoc, onChange: setFLoc },
        { key: 'state', label: 'State', options: stateOptions, selected: fState, onChange: setFState },
    ]} />
);

const ActiveFiltersRow = ({
    fCode, fLoc, fState,
    setFCode, setFLoc, setFState,
}) => {
    const total = fCode.length + fLoc.length + fState.length;
    if (total === 0) return null;
    const remove = (setter) => (v) => setter((cur) => cur.filter((x) => x !== v));
    return (
        <div className="branches-active-filters">
            <span className="branches-active-label">Active</span>
            {fCode.map((v) => (
                <span key={`c-${v}`} className="branches-active-chip">
                    <span className="branches-active-chip-kind">Code</span>{v}
                    <AppButton variant="ghost" contentLayout="grid" type="button" onClick={() => remove(setFCode)(v)} aria-label={`Remove code ${v}`}>
                        <IconX size={10} />
                    </AppButton>
                </span>
            ))}
            {fLoc.map((v) => (
                <span key={`l-${v}`} className="branches-active-chip">
                    <span className="branches-active-chip-kind">Loc</span>{v}
                    <AppButton variant="ghost" contentLayout="grid" type="button" onClick={() => remove(setFLoc)(v)} aria-label={`Remove location ${v}`}>
                        <IconX size={10} />
                    </AppButton>
                </span>
            ))}
            {fState.map((v) => (
                <span key={`s-${v}`} className="branches-active-chip">
                    <span className="branches-active-chip-kind">State</span>{v}
                    <AppButton variant="ghost" contentLayout="grid" type="button" onClick={() => remove(setFState)(v)} aria-label={`Remove state ${v}`}>
                        <IconX size={10} />
                    </AppButton>
                </span>
            ))}
            <AppButton variant="ghost" contentLayout="grid"
                type="button"
                className="branches-active-clear"
                onClick={() => { setFCode([]); setFLoc([]); setFState([]); }}
            >
                Clear all
            </AppButton>
        </div>
    );
};

/* ─── Single branch row (grid table) with expandable detail ──────────
 * Row click toggles an indented sub-card (address + map). Action
 * icon-buttons stop propagation so Edit / Toggle / Delete never
 * collapse-expand the row. */

const BranchRow = ({ row, isOpen, onToggle, onEdit, onDelete, onToggleActive, toggling }) => {
    const detailId = `branch-${row.id}-detail`;
    const active = row.is_active !== false;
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
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onToggle(); }
                }}
            >
                <span role="cell"><span className="sov-code">{row.code}</span></span>
                <span role="cell" className="orgx-cellmain">
                    <strong title={row.location}>{row.location || '—'}</strong>
                    {row.name && row.name !== row.location && <span title={row.name}>{row.name}</span>}
                </span>
                <span role="cell" className="orgx-celltext hide-sm">{row.city || '—'}</span>
                <span role="cell" className="orgx-celltext hide-md">{row.state || '—'}</span>
                <span role="cell" className="hide-sm">
                    <span className={`orgx-state ${active ? 'orgx-state--on' : 'orgx-state--off'}`}>
                        <span className="orgx-state__dot" aria-hidden />
                        {active ? 'Active' : 'Inactive'}
                    </span>
                </span>
                <span role="cell" className="orgx-acts" onClick={(e) => e.stopPropagation()}>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="orgx-act"
                        title="Edit branch"
                        aria-label={`Edit ${row.code}`}
                        onClick={() => onEdit(row)}
                    >
                        <IconEdit size={13} />
                    </AppButton>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="orgx-act"
                        disabled={toggling}
                        title={active ? 'Deactivate branch' : 'Activate branch'}
                        aria-label={`${active ? 'Deactivate' : 'Activate'} ${row.code}`}
                        onClick={() => onToggleActive(row)}
                    >
                        {active ? <IconStop size={12} /> : <IconPlay size={12} />}
                    </AppButton>
                    <AppButton variant="ghost" contentLayout="grid"
                        type="button"
                        className="orgx-act orgx-act--danger"
                        title="Delete branch"
                        aria-label={`Delete ${row.code}`}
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
                                    <dt>Address</dt>
                                    <dd>{row.address || '—'}</dd>
                                </div>
                                <div>
                                    <dt>City / State</dt>
                                    <dd>{[row.city, row.state].filter(Boolean).join(' · ') || '—'}</dd>
                                </div>
                                <div>
                                    <dt>Google Map</dt>
                                    <dd>
                                        {row.gmap_link ? (
                                            <a href={row.gmap_link} target="_blank" rel="noreferrer">
                                                Open in Maps <span aria-hidden>↗</span>
                                            </a>
                                        ) : '—'}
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

/* ─── Empty state — adapts copy to whether filters are active ────────── */

const BranchesEmpty = ({ hasQuery, hasFilters, onAdd }) => {
    if (hasQuery || hasFilters) {
        return (
            <div className="branches-empty">
                <p className="branches-empty-title">No branches match your filters</p>
                <p className="branches-empty-hint">
                    Try a shorter search term or clear one of the filters above.
                </p>
            </div>
        );
    }
    return (
        <div className="branches-empty">
            <p className="branches-empty-title">No branches added yet</p>
            <p className="branches-empty-hint">
                Add your first showroom to start tracking sales, stock and customers.
            </p>
            <AppButton
                variant="primary"
                size="sm"
                icon={<IconPlus size={13} />}
                onClick={onAdd}
            >
                Add Branch
            </AppButton>
        </div>
    );
};

/* ════════════════════════════════════════════════════════════════════ */

export const BranchesList = () => {
    /* Push page metadata into the topbar (replaces the old inline
     * <section className="greet"> block — main content area gets the
     * vertical space back). */
    usePageHeaderSet({
        label: 'Organisation',
        title: 'Branches',
        tag: 'Add, edit, search and bulk-upload your showrooms.',
    });

    const [q, setQ]             = useState('');
    const [page, setPage]       = useState(1);
    const facetsQ = useApiQuery(['org', 'branches-facets'], () => orgApi.branchesFacets());
    const facets = facetsQ.data || { codes: [], locations: [], states: [] };
    const [fCode, setFCode]     = useState([]);
    const [fLoc, setFLoc]       = useState([]);
    const [fState, setFState]   = useState([]);
    const [drawer, setDrawer]   = useState({ open: false, editing: null });
    const [form, setForm]       = useState(EMPTY);
    /* Baseline of the form AS SEEDED (EMPTY for add, the row for edit). Dirty
       means the operator actually changed something — so closing a drawer they
       only looked at does not nag them. */
    const [formBase, setFormBase] = useState(EMPTY);
    const [touched, setTouched] = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving]   = useState(false);
    const mutationRef = useRef(false);
    const [actionError, setActionError] = useState('');

    /* Live errors derived from form state. Field-level visibility is
     * gated by touched[field] || submitAttempted so users don't see
     * errors before they've interacted with the field. */
    const errors = useMemo(() => validate(form), [form]);
    const showErr = (k) => (touched[k] || submitAttempted) ? errors[k] : undefined;
    const isValid = Object.keys(errors).length === 0;

    /* Reset touched + submit-attempted whenever the drawer opens or
     * closes so the next session starts clean. */
    useEffect(() => {
        if (!drawer.open) {
            setTouched({});
            setSubmitAttempted(false);
        }
    }, [drawer.open]);
    const [confirm, setConfirm] = useState({ open: false, row: null });
    const [delBusy, setDelBusy] = useState(false);
    const [bulkOpen, setBulkOpen] = useState(false);

    /* Which cards are expanded (Set of row ids). */
    const [openIds, setOpenIds] = useState(() => new Set());
    const toggleOpen = (id) => setOpenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const listQ = useApiQuery(
        ['org', 'branches', { q, page, perPage: PAGINATION_PAGE_SIZE, fCode, fLoc, fState }],
        () => orgApi.branchesList({
            q, page, perPage: PAGINATION_PAGE_SIZE,
            code:     fCode,
            location: fLoc,
            state:    fState,
        }),
        { placeholderData: (prev) => prev },   // keep current page visible while the next loads
    );
    const data = listQ.data ?? {
        data: [],
        pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    };
    const busy = listQ.isFetching;
    const loadError = listQ.error;
    const load = () => listQ.refetch();

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (listQ.error) toast.error(listQ.error); }, [listQ.error]);

    /* A mutation or filter change can leave the controlled page beyond the
     * new last page. Wait for the request to settle so placeholder data cannot
     * move the page backwards, then reconcile to the server's valid page. */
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

    // Pull facet values for the 3 filter dropdowns (refreshed when data changes)
    const refreshFacets = facetsQ.refetch;

    const codeOptions  = useMemo(() => facets.codes.map((c)     => ({ value: c, label: c })), [facets.codes]);
    const locOptions   = useMemo(() => facets.locations.map((l) => ({ value: l, label: l })), [facets.locations]);
    const stateOptions = useMemo(() => facets.states.map((s)    => ({ value: s, label: s })), [facets.states]);

    const hasFilters = fCode.length > 0 || fLoc.length > 0 || fState.length > 0;

    const openAdd  = () => { setActionError(''); setDrawer({ open: true, editing: null }); setForm(EMPTY); setFormBase(EMPTY); };
    const openEdit = (row) => { setActionError('');
        setDrawer({ open: true, editing: row });
        const seeded = {
            code:      row.code      || '',
            location:  row.location  || '',
            city:      row.city      || '',
            address:   row.address   || '',
            state:     row.state     || '',
            gmap_link: row.gmap_link || '',
        };
        setForm(seeded);
        setFormBase(seeded);
    };
    const formDirty = JSON.stringify(form) !== JSON.stringify(formBase);
    const close = () => { if (!mutationRef.current) setDrawer({ open: false, editing: null }); };

    /* Single update path used by every field. Auto-uppercases the
     * showroom code at the source so the user's typing always reflects
     * what the validator will check. */
    const updateField = (k) => (value) => {
        const next = k === 'code' ? String(value || '').toUpperCase() : value;
        setForm((f) => ({ ...f, [k]: next }));
    };
    const touchField = (k) => () => setTouched((t) => t[k] ? t : { ...t, [k]: true });

    const onSubmit = async (e) => {
        e?.preventDefault?.();
        setSubmitAttempted(true);
        const errs = validate(form);
        if (Object.keys(errs).length) return;
        if (mutationRef.current) return;
        mutationRef.current = true; setActionError('');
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
            queryClient.invalidateQueries({ queryKey: ['org', 'branches'] }); refreshFacets();
        } catch (err) {
            setActionError(getApiErrorMessage(err));
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { mutationRef.current = false; setSaving(false); }
    };

    const canOpenMap = /^https?:\/\//i.test((form.gmap_link || '').trim());

    const onDelete = async () => {
        if (!confirm.row || mutationRef.current) return;
        mutationRef.current = true; setActionError('');
        setDelBusy(true);
        try {
            await orgApi.branchDelete(confirm.row.id);
            toast.success('Branch deleted.');
            setConfirm({ open: false, row: null });
            queryClient.invalidateQueries({ queryKey: ['org', 'branches'] }); refreshFacets();
        } catch (err) {
            setActionError(getApiErrorMessage(err));
            toast.error(getApiErrorMessage(err, 'Delete failed.'));
        } finally { mutationRef.current = false; setDelBusy(false); }
    };

    /* Activate / deactivate. The update endpoint validates ALL branch
     * fields, so the toggle resends the row's own values with is_active
     * flipped (no separate status endpoint exists). */
    const [tglBusyId, setTglBusyId] = useState(null);
    const onToggleActive = async (row) => {
        if (mutationRef.current) return;
        mutationRef.current = true; setActionError('');
        setTglBusyId(row.id);
        const nextActive = row.is_active === false;
        try {
            await orgApi.branchUpdate(row.id, {
                code:      row.code,
                location:  row.location,
                city:      row.city,
                address:   row.address,
                state:     row.state,
                gmap_link: row.gmap_link,
                is_active: nextActive,
            });
            toast.success(`${row.code} ${nextActive ? 'activated' : 'deactivated'}.`);
            queryClient.invalidateQueries({ queryKey: ['org', 'branches'] }); refreshFacets();
        } catch (err) {
            setActionError(getApiErrorMessage(err));
            toast.error(getApiErrorMessage(err, 'Could not update branch status.'));
        } finally { mutationRef.current = false; setTglBusyId(null); }
    };

    const onBulkUpload = async (file) => {
        const result = await orgApi.branchesBulk(file);
        const errors = result.errors || [];
        const summary = `Inserted ${result.inserted || 0}, updated ${result.updated || 0}`;
        if (!errors.length) toast.success(summary);
        queryClient.invalidateQueries({ queryKey: ['org', 'branches'] }); refreshFacets();
        return { summary, errors };
    };

    const rows = data.data || [];
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError    = !!loadError && rows.length === 0;
    const showEmpty    = !busy && !showError && rows.length === 0;

    return (
        <div className="page orgx">
            {facetsQ.error && <div className="orgx-recovery" role="alert">Could not load filter options.<AppButton variant="secondary" loading={facetsQ.isFetching} onClick={refreshFacets}>Retry filters</AppButton></div>}
            {actionError && !drawer.open && !confirm.open && <p className="orgx-recovery" role="alert">{actionError}</p>}
            {listQ.backgroundError && <div className="orgx-recovery" role="alert">Refresh failed. Previously loaded branches remain visible.<AppButton variant="secondary" onClick={load}>Retry</AppButton></div>}
            {/* Page header is rendered in the topbar via usePageHeaderSet
                above. No inline greet block here — main content area
                opens up. */}

            {/* Toolbar — search + single Filters trigger + action buttons.
                The 3 old SearchableSelect filters were replaced with one
                popover-based Filters control (see BranchesFilters): less
                visual weight, fully responsive, becomes a bottom sheet on
                mobile. */}
            <div className="branches-toolbar">
                <div className="branches-toolbar-search">
                    <AppSearchBar
                        placeholder="Search by code, location, city, address…"
                        value={q}
                        onChange={(v) => { setPage(1); setQ(v); }}
                        width="100%"
                    />
                </div>
                <div className="branches-toolbar-actions">
                    <BranchesFilters
                        codeOptions={codeOptions}
                        locOptions={locOptions}
                        stateOptions={stateOptions}
                        fCode={fCode}
                        fLoc={fLoc}
                        fState={fState}
                        setFCode={(next) => { setPage(1); setFCode(next); }}
                        setFLoc={(next) => { setPage(1); setFLoc(next); }}
                        setFState={(next) => { setPage(1); setFState(next); }}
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
                        onClick={() => orgApi.branchesExport()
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
                        Add Branch
                    </AppButton>
                </div>
            </div>

            {/* Active filters row — shows what's currently filtering, with
                inline remove per-chip + "Clear all". Only renders when
                at least one filter is set. */}
            <ActiveFiltersRow
                fCode={fCode}
                fLoc={fLoc}
                fState={fState}
                setFCode={(next) => { setPage(1); setFCode(next); }}
                setFLoc={(next) => { setPage(1); setFLoc(next); }}
                setFState={(next) => { setPage(1); setFState(next); }}
            />

            {/* List — sov-style grid table inside a SectionCard. Skeleton
                only on first load; on subsequent refetches the existing
                rows dim slightly so the user keeps their context. */}
            <SectionCard
                id="orgx-branches-list"
                title="Branches"
                sub={showSkeleton ? 'loading…' : showError ? 'count unavailable' : `${fullN(data.pagination.total)} showrooms`}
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
                        ariaControls="orgx-branches-list"
                        ariaLabel="Branch list pagination"
                    />
                )}
            >
                {showSkeleton && <BrandLoader label="Loading branches…" className="orgx-loader" />}
                {showError && (
                    <div className="branches-empty" role="alert">
                        <p className="branches-empty-title">Could not load branches</p>
                        <p className="branches-empty-hint">Try again. Your filters will stay in place.</p>
                        <AppButton variant="secondary" size="sm" loading={busy} onClick={load}>Try again</AppButton>
                    </div>
                )}
                {showEmpty && (
                    <BranchesEmpty
                        hasQuery={!!q.trim()}
                        hasFilters={hasFilters}
                        onAdd={openAdd}
                    />
                )}
                {rows.length > 0 && (
                    <div
                        className={`orgx-list orgx-list--branches${busy ? ' is-busy' : ''}`}
                        role="table"
                        aria-label="Branches"
                        aria-busy={busy || undefined}
                    >
                        <div className="orgx-gr orgx-gr--head" role="row">
                            <span role="columnheader">Code</span>
                            <span role="columnheader">Location</span>
                            <span role="columnheader" className="hide-sm">City</span>
                            <span role="columnheader" className="hide-md">State</span>
                            <span role="columnheader" className="hide-sm">Status</span>
                            <span role="columnheader" className="col-end">Actions</span>
                        </div>
                        {rows.map((row) => (
                            <BranchRow
                                key={row.id}
                                row={row}
                                isOpen={openIds.has(row.id)}
                                onToggle={() => toggleOpen(row.id)}
                                onEdit={openEdit}
                                onDelete={(r) => { setActionError(''); setConfirm({ open: true, row: r }); }}
                                onToggleActive={onToggleActive}
                                toggling={tglBusyId === row.id}
                            />
                        ))}
                    </div>
                )}
            </SectionCard>

            <FormDrawer
                open={drawer.open}
                title={drawer.editing ? 'Edit branch' : 'Add branch'}
                sub={drawer.editing
                    ? `Updating "${drawer.editing.code}". All fields are required.`
                    : 'Add a new showroom. All fields are required.'}
                onClose={close}
                isDirty={drawer.open && formDirty && !mutationRef.current}
                discardMessage="This branch form has unsaved changes. Closing now will lose them."
                footer={
                    <div className="branches-form-foot">
                        {submitAttempted && !isValid && (
                            <span className="branches-form-foot-hint" role="status">
                                Fix the highlighted fields to save.
                            </span>
                        )}
                        <div className="branches-form-foot-actions">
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
                                    ? 'Saving…'
                                    : drawer.editing ? 'Save changes' : 'Add branch'}
                            </AppButton>
                        </div>
                    </div>
                }
            >
                <form onSubmit={onSubmit} className="branches-form" noValidate>
                    {actionError && <p className="orgx-recovery" role="alert">{actionError}</p>}
                    <fieldset className="orgx-form-lock" disabled={saving}>
                    <AppInput
                        label="Showroom code"
                        required
                        value={form.code}
                        onChange={updateField('code')}
                        onBlur={touchField('code')}
                        error={showErr('code')}
                        hint={
                            !showErr('code') && form.code.length > 0
                                ? `${form.code.length} / ${CODE_MAX} characters`
                                : !showErr('code')
                                    ? 'Short unique code (e.g., CHK). Uppercase only.'
                                    : undefined
                        }
                        placeholder="e.g., CHK"
                        maxLength={CODE_MAX}
                        autoComplete="off"
                        inputClassName="branches-form-code-input"
                    />
                    <AppInput
                        label="Location"
                        required
                        value={form.location}
                        onChange={updateField('location')}
                        onBlur={touchField('location')}
                        error={showErr('location')}
                        hint={!showErr('location') ? 'Locality or area within the city.' : undefined}
                        placeholder="Sector 22 / Lajpat Nagar"
                        autoComplete="off"
                    />
                    <div className="branches-form-row">
                        <AppInput
                            label="City"
                            required
                            value={form.city}
                            onChange={updateField('city')}
                            onBlur={touchField('city')}
                            error={showErr('city')}
                            placeholder="Chandigarh"
                            autoComplete="address-level2"
                        />
                        <AppInput
                            label="State"
                            required
                            value={form.state}
                            onChange={updateField('state')}
                            onBlur={touchField('state')}
                            error={showErr('state')}
                            placeholder="Chandigarh"
                            autoComplete="address-level1"
                        />
                    </div>
                    <AppTextarea autoGrow={false}
                        label="Address"
                        required
                        value={form.address}
                        onChange={updateField('address')}
                        onBlur={touchField('address')}
                        error={showErr('address')}
                        hint={!showErr('address')
                            ? 'Full street address as it appears on signage.'
                            : undefined}
                        placeholder="Building, street, locality, city, PIN"
                        rows={3}
                    />
                    <AppInput
                        label="Google Maps link"
                        required
                        type="url"
                        value={form.gmap_link}
                        onChange={updateField('gmap_link')}
                        onBlur={touchField('gmap_link')}
                        error={showErr('gmap_link')}
                        hint={!showErr('gmap_link')
                            ? 'Paste from the Google Maps share menu.'
                            : undefined}
                        placeholder="https://maps.app.goo.gl/..."
                        autoComplete="off"
                        inputClassName="branches-form-map-input"
                        suffix={canOpenMap ? (
                            <a
                                href={form.gmap_link}
                                target="_blank"
                                rel="noreferrer"
                                className="branches-form-map-open"
                                aria-label="Open this link in Google Maps"
                                onMouseDown={(e) => e.stopPropagation()}
                            >
                                <IconExternal size={14} />
                            </a>
                        ) : null}
                    />
                </fieldset>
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
                message={<>{confirm.row ? `"${confirm.row.code} - ${confirm.row.location || confirm.row.city}" will be permanently deleted.` : ''}{actionError && <p role="alert">{actionError}</p>}</>}
                confirmLabel="Delete"
                onCancel={() => !delBusy && setConfirm({ open: false, row: null })}
                onConfirm={onDelete}
            />
        </div>
    );
};

export default BranchesList;
