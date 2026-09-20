import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { trainingApi } from '../../api/training.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canManageTraining } from '../../utils/permissions.js';
import { AppButton } from '../../components/shared/AppButton.jsx';
import { AppDataTable } from '../../components/shared/AppDataTable.jsx';
import { AppDropdown } from '../../components/shared/AppDropdown.jsx';
import { AppFilterBar } from '../../components/shared/AppFilterBar.jsx';
import { AppInput } from '../../components/shared/AppInput.jsx';
import { AppSearchBar } from '../../components/shared/AppSearchBar.jsx';
import { AppTextarea } from '../../components/shared/AppTextarea.jsx';
import { PageContainer } from '../../components/shared/PageContainer.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import {
    IconArchive,
    IconArrowL,
    IconCheck,
    IconCheckCircle,
    IconEdit,
    IconFile,
    IconInfo,
    IconLock,
    IconPlus,
    IconRefresh,
} from '../../components/ui/Icons.jsx';
import {
    formatDateTime,
    formatDuration,
    friendlyError,
    normalizeResource,
    statusLabel,
    typeLabel,
} from './trainingPageUtils.js';
import { trainingLibraryPage, clearTrainingSearch } from './trainingLibraryModel.js';
import { TRAINING_FORM_LIMITS, trainingManageFilters, trainingManageParams, trainingResourceForm,
    trainingFormFingerprint, validateTrainingResourceForm, trainingResourcePayload,
    decodeManagedTrainingResource, emptyTrainingManagementDraft, trainingManagementActorKey } from './trainingManageModel.js';
import '../../styles/training-pages.css';

const TYPE_OPTIONS = [
    { value: '', label: 'All types' },
    { value: 'video', label: 'Video' },
    { value: 'pdf', label: 'PDF' },
    { value: 'document', label: 'Document' },
];

const FILTER_STATUS_OPTIONS = [
    { value: '', label: 'All statuses' },
    { value: 'draft', label: 'Draft' },
    { value: 'published', label: 'Published' },
    { value: 'archived', label: 'Archived' },
];

const FORM_STATUS_OPTIONS = FILTER_STATUS_OPTIONS.slice(1);

// An actor-owned in-memory draft also owns its pending request. Navigating away
// and back cannot launch a second save while the original request is unresolved.
function useManagementDraft(actorKey) {
    const key = useMemo(() => ['training', 'management-draft', actorKey], [actorKey]);
    const { data } = useQuery({ queryKey: key, enabled: false, queryFn: emptyTrainingManagementDraft,
        initialData: emptyTrainingManagementDraft, staleTime: Infinity, gcTime: Infinity });
    const ownedQuery = queryClient.getQueryCache().find({ queryKey: key, exact: true });
    const isCurrent = () => queryClient.getQueryCache().find({ queryKey: key, exact: true }) === ownedQuery;
    const read = () => queryClient.getQueryData(key) || emptyTrainingManagementDraft();
    const update = patch => {
        // Logout clears this query. A late response must not recreate its draft.
        if (!isCurrent()) return;
        queryClient.setQueryData(key, current => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) }));
    };
    const setter = name => value => update(current => ({ [name]: typeof value === 'function' ? value(current[name]) : value }));
    const begin = operation => {
        if (read().operation) return false;
        update({ operation });
        return true;
    };
    return { state: data, read, update, setter, begin, isCurrent, finish: () => update({ operation: '' }) };
}

const SourceFileSummary = ({ file, locked = false, onChange }) => {
    const source = file || {};
    const fileName = source.fileName || source.title || 'Drive file';
    const meta = [
        source.type ? typeLabel(source.type) : null,
        source.type === 'video' && source.durationSeconds > 0
            ? formatDuration(source.durationSeconds)
            : null,
    ].filter(Boolean).join(' · ');

    return (
        <div className={`training-source-file ${locked ? 'is-locked' : 'is-verified'}`} aria-live="polite">
            <span className="training-source-file__mark" aria-hidden>
                {locked ? <IconLock size={16} /> : <IconFile size={16} />}
            </span>
            <div className="training-source-file__identity">
                <strong title={fileName}>{fileName}</strong>
                <span>{meta}</span>
            </div>
            <span className="training-source-file__state">
                {locked ? <IconLock size={12} /> : <IconCheckCircle size={13} />}
                {locked ? 'Source locked' : 'Link verified'}
            </span>
            {!locked && onChange ? (
                <AppButton variant="ghost" size="sm" onClick={onChange}>Change link</AppButton>
            ) : null}
        </div>
    );
};

export default function TrainingManage() {
    const { user } = useAuth();
    const actorKey = trainingManagementActorKey(user);
    if (!canManageTraining(user)) return <Navigate to="/training" replace />;
    return <TrainingManagement key={actorKey} actorKey={actorKey} />;
}

function TrainingManagement({ actorKey }) {
    const navigate = useNavigate();
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const addResourceButtonRef = useRef(null);
    const driveLinkInputRef = useRef(null);
    const titleInputRef = useRef(null);
    const failureRef = useRef(null);
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => trainingManageFilters(params), [params]);
    const filterKey = JSON.stringify(filters);
    const [draft, setDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const page = trainingLibraryPage(params.get('page'));
    const management = useManagementDraft(actorKey);
    const { drawerMode, selected, form, initialForm, formErrors, validatedFile, submitAttempted,
        formFailure, archiveTarget, archiveFailure, conflict, latestResource, operation } = management.state;
    const setForm = management.setter('form');
    const setFormErrors = management.setter('formErrors');
    const setValidatedFile = management.setter('validatedFile');
    const setSubmitAttempted = management.setter('submitAttempted');
    const busy = Boolean(operation);
    const saving = operation === 'save';
    const validating = operation === 'verify';
    const archiving = operation === 'archive' || operation === 'review';
    const dirty = Boolean(drawerMode) && trainingFormFingerprint(form) !== trainingFormFingerprint(initialForm);
    const commit = (next, nextPage = 1, replace = false) => {
        if (!management.read().operation) setParams(trainingManageParams(params, next, nextPage), { replace });
    };
    const setPage = next => commit(filters, next);
    const apply = () => commit(trainingManageFilters(new URLSearchParams(draft)));
    const query = useApiQuery(['training', 'manage', actorKey, filters, page], async ({ signal }) => {
        const response = await trainingApi.listResources({ ...filters, status: filters.status || 'all', page, perPage: PAGINATION_PAGE_SIZE }, signal);
        return { ...response, data: response.data.map(row => decodeManagedTrainingResource(row)) };
    }, { retry: false, staleTime: 0 });
    const result = query.data || { data: [], pagination: { page, perPage: PAGINATION_PAGE_SIZE, total: 0, pages: 1 } };
    const loading = query.isFetching;
    const error = query.error;
    const refreshResources = () => query.refetch();
    const invalidateResources = () => {
        if (!management.isCurrent()) return;
        queryClient.invalidateQueries({ queryKey: ['training', 'manage'] });
        queryClient.invalidateQueries({ queryKey: ['training', 'library'] });
    };
    useEffect(() => {
        setDraft(clearDraftRef.current?.key === filterKey ? clearDraftRef.current.draft : JSON.parse(filterKey));
        clearDraftRef.current = null;
    }, [filterKey]);
    useEffect(() => {
        if (query.data && !loading && !error && page > result.pagination.pages) commit(filters, result.pagination.pages, true);
    }, [error, loading, page, result.pagination.pages]);
    useEffect(() => {
        const onUnload = event => { if (dirty || management.read().operation) { event.preventDefault(); event.returnValue = ''; } };
        window.addEventListener('beforeunload', onUnload);
        return () => window.removeEventListener('beforeunload', onUnload);
    }, [dirty]);
    useEffect(() => { if (formFailure && !busy) failureRef.current?.focus(); }, [formFailure, busy]);

    useEffect(() => {
        if (drawerMode !== 'create' || !validatedFile) return undefined;
        const frame = window.requestAnimationFrame(() => {
            // Verification removes its source input/button. Only restore focus
            // when it was lost; never steal it from a field the user just chose.
            if (document.activeElement === document.body || document.activeElement === driveLinkInputRef.current) {
                titleInputRef.current?.focus({ preventScroll: true });
            }
        });
        return () => window.cancelAnimationFrame(frame);
    }, [drawerMode, validatedFile]);

    const activeFilterCount = useMemo(
        () => [filters.q.trim(), filters.type, filters.status].filter(Boolean).length,
        [filters],
    );

    const activeFilters = useMemo(() => [
        filters.q.trim() ? {
            key: 'search',
            label: `Search: ${filters.q.trim()}`,
            onRemove: () => commit({ ...filters, q: '' }),
        } : null,
        filters.type ? {
            key: 'type',
            label: `Type: ${typeLabel(filters.type)}`,
            onRemove: () => commit({ ...filters, type: '' }),
        } : null,
        filters.status ? {
            key: 'status',
            label: `Status: ${statusLabel(filters.status)}`,
            onRemove: () => commit({ ...filters, status: '' }),
        } : null,
    ].filter(Boolean), [filterKey, params, busy]);

    const clearFilters = () => {
        if (management.read().operation) return;
        setDraft({ q: '', type: '', status: '' });
        commit({ q: '', type: '', status: '' });
    };

    const openCreate = () => {
        if (management.read().operation) return;
        management.update({ ...emptyTrainingManagementDraft(), drawerMode: 'create' });
    };

    const openEdit = (resource) => {
        if (management.read().operation) return;
        const nextForm = trainingResourceForm(resource);
        management.update({ ...emptyTrainingManagementDraft(), drawerMode: 'edit', selected: resource,
            form: nextForm, initialForm: nextForm, validatedFile: resource });
    };

    const closeDrawer = () => {
        management.update(emptyTrainingManagementDraft());
    };

    /* FormDrawer owns the close path: isDirty opens its discard prompt and busy
       blocks Cancel, Escape, the scrim and the close button while an operation
       runs. The operation check here also covers one that started while the
       prompt was open. */
    const discardDrawer = () => {
        if (!management.read().operation) closeDrawer();
    };

    const updateForm = (key, value) => {
        if (management.read().operation) return;
        setForm((current) => ({ ...current, [key]: value }));
        setFormErrors((current) => ({ ...current, [key]: '' }));
        if (key === 'driveLink') setValidatedFile(null);
    };

    const validateForm = () => {
        const nextErrors = validateTrainingResourceForm(form, { create: drawerMode === 'create', verified: Boolean(validatedFile) });
        setFormErrors(nextErrors);
        const first = Object.keys(nextErrors)[0];
        if (first) window.requestAnimationFrame(() => document.getElementById(`training-resource-${first}`)?.focus());
        return Object.keys(nextErrors).length === 0;
    };

    const validateDriveLink = async () => {
        if (management.read().operation) return;
        if (!form.driveLink.trim() || form.driveLink.trim().length > TRAINING_FORM_LIMITS.driveLink) {
            setFormErrors((current) => ({ ...current, driveLink: !form.driveLink.trim() ? 'Google Drive link is required' : 'Google Drive link must be 1000 characters or fewer' }));
            driveLinkInputRef.current?.focus();
            return;
        }
        if (!management.begin('verify')) return;
        setFormErrors((current) => ({ ...current, driveLink: '' }));
        try {
            const response = await trainingApi.validateDrive(form.driveLink.trim());
            if (!management.isCurrent()) return;
            if (!response?.data || typeof response.data !== 'object'
                || typeof (response.data.title ?? response.data.sourceName) !== 'string'
                || !(response.data.title ?? response.data.sourceName).trim()
                || !['video', 'pdf', 'document'].includes(response.data.type ?? response.data.resourceType)) throw new Error('Invalid Drive metadata');
            const file = normalizeResource(response.data);
            setValidatedFile(file);
            setForm((current) => ({
                ...current,
                title: current.title.trim() ? current.title : file.title,
            }));
            setSubmitAttempted(false);
            if (mounted.current) toast.success('Drive link verified');
        } catch (requestError) {
            const message = friendlyError(
                requestError,
                'Could not access this Drive file. Set General access to Anyone with the link (Viewer), then try again.',
            );
            setFormErrors((current) => ({ ...current, driveLink: message }));
        } finally {
            management.finish();
        }
    };

    const changeDriveLink = () => {
        if (management.read().operation) return;
        management.update({ formFailure: '', conflict: '', latestResource: null });
        setForm((current) => ({
            ...current,
            title: current.title.trim() === String(validatedFile?.title || '').trim()
                ? ''
                : current.title,
        }));
        setValidatedFile(null);
        setFormErrors((current) => ({ ...current, driveLink: '' }));
        window.requestAnimationFrame(() => driveLinkInputRef.current?.focus({ preventScroll: true }));
    };

    const saveResource = async () => {
        if (management.read().operation || conflict || selected?.status === 'archived') return;
        setSubmitAttempted(true);
        if (!validateForm()) return;
        if (!management.begin('save')) return;
        management.update({ formFailure: '' });
        const payload = trainingResourcePayload(form, drawerMode === 'edit' ? selected : null);

        try {
            const response = drawerMode === 'create'
                ? await trainingApi.createResource(payload)
                : await trainingApi.updateResource(selected.id, payload);
            if (!management.isCurrent()) return;
            const saved = decodeManagedTrainingResource(response.data, drawerMode === 'edit' ? selected.id : undefined);
            if (saved.title !== payload.title || saved.topic !== payload.topic || saved.description !== payload.description || saved.status !== payload.status) {
                throw new Error('Saved resource details did not match the request');
            }
            if (mounted.current) toast.success(drawerMode === 'create' ? 'Training resource created' : 'Training resource updated');
            closeDrawer();
            invalidateResources();
        } catch (requestError) {
            if (drawerMode === 'create' && requestError?.response?.status === 409) {
                management.update({ formFailure: 'This Drive file is already in the library. Your details are retained. Choose another source link or check the existing resource.',
                    validatedFile: null, conflict: '', latestResource: null });
                return;
            }
            management.update({ formFailure: friendlyError(requestError, 'Could not save the resource. Your changes are retained.'),
                conflict: drawerMode === 'edit' && requestError?.response?.status === 409 ? 'edit' : '', latestResource: null });
        } finally {
            management.finish();
        }
    };

    const submitResourceForm = (event) => {
        event.preventDefault();
        if (drawerMode === 'create' && !validatedFile) {
            validateDriveLink();
            return;
        }
        saveResource();
    };

    const archiveResource = async () => {
        if (!archiveTarget || conflict === 'archive' || !management.begin('archive')) return;
        management.update({ archiveFailure: '' });
        try {
            const response = await trainingApi.updateResource(archiveTarget.id, { status: 'archived', expectedRevision: archiveTarget.revision });
            if (!management.isCurrent()) return;
            const archived = decodeManagedTrainingResource(response.data, archiveTarget.id);
            if (archived.status !== 'archived') throw new Error('Resource archive was not confirmed');
            if (mounted.current) toast.success('Training resource archived');
            management.update({ archiveTarget: null });
            invalidateResources();
        } catch (requestError) {
            management.update({ archiveFailure: friendlyError(requestError, 'Could not archive the resource. Try again.'),
                conflict: requestError?.response?.status === 409 ? 'archive' : '' });
        } finally {
            management.finish();
        }
    };

    const reviewResource = async () => {
        const target = conflict === 'archive' ? archiveTarget : selected;
        if (!target || !management.begin('review')) return;
        try {
            const response = await trainingApi.getResource(target.id);
            if (!management.isCurrent()) return;
            const latest = decodeManagedTrainingResource(response.data, target.id);
            if (conflict === 'archive') {
                management.update({ archiveTarget: latest.status === 'archived' ? null : latest, conflict: '',
                    archiveFailure: 'Latest details loaded. Review the resource name and confirm again.' });
                if (latest.status === 'archived' && mounted.current) toast.success('This resource is already archived');
            } else management.update({ latestResource: latest, formFailure: '' });
        } catch (requestError) {
            management.update({ [conflict === 'archive' ? 'archiveFailure' : 'formFailure']:
                friendlyError(requestError, 'Latest details could not load. Your changes are retained.') });
        } finally { management.finish(); }
    };
    const acceptLatest = keepChanges => {
        if (!latestResource || latestResource.status === 'archived' || management.read().operation) return;
        const baseline = trainingResourceForm(latestResource);
        management.update({ selected: latestResource, validatedFile: latestResource, initialForm: baseline,
            form: keepChanges ? { ...form, status: latestResource.status === 'published' ? 'published' : form.status } : baseline,
            latestResource: null, conflict: '', formFailure: '', formErrors: {} });
    };

    const availableFormStatusOptions = useMemo(() => {
        if (drawerMode !== 'edit' || selected?.status !== 'published') return FORM_STATUS_OPTIONS.filter((option) => option.value !== 'archived');
        return FORM_STATUS_OPTIONS.filter((option) => option.value === 'published');
    }, [drawerMode, selected]);

    const showResourceDetails = drawerMode === 'edit'
        || Boolean(validatedFile)
        || Boolean(form.title.trim() || form.topic.trim() || form.description.trim());

    const hasVisibleFormErrors = Object.values(formErrors).some(Boolean);
    const footerHint = drawerMode === 'create' && !validatedFile
        ? 'Verify the Drive link to continue.'
        : submitAttempted && hasVisibleFormErrors
            ? 'Fix the highlighted fields to save.'
            : form.status === 'published'
                ? 'Published resources are visible to all internal staff.'
                : 'Draft resources stay hidden from staff.';

    const saveLabel = drawerMode === 'edit'
        ? 'Save changes'
        : form.status === 'published'
            ? 'Publish resource'
            : 'Save draft';

    const columns = useMemo(() => [
        {
            key: 'title',
            header: 'RESOURCE',
            width: 'minmax(var(--cols-card-min), 2fr)',
            render: (row) => (
                <div className="training-table-title" title={row.title}>
                    <strong>{row.title}</strong>
                    <span>{row.topic || 'General'}</span>
                </div>
            ),
        },
        {
            key: 'type',
            header: 'TYPE',
            width: 'minmax(var(--cols-kpi-min), 1fr)',
            render: (row) => <span className="training-badge">{typeLabel(row.type)}</span>,
        },
        {
            key: 'status',
            header: 'STATUS',
            width: 'minmax(var(--cols-kpi-min), 1fr)',
            render: (row) => <span className={`training-status training-status--${row.status}`}>{statusLabel(row.status)}</span>,
        },
        {
            key: 'duration',
            header: 'DURATION',
            width: 'minmax(var(--cols-kpi-min), 1fr)',
            render: (row) => row.type === 'video' && row.durationSeconds ? formatDuration(row.durationSeconds) : '-',
        },
        {
            key: 'updatedAt',
            header: 'UPDATED',
            width: 'minmax(var(--cols-kpi-min), 1fr)',
            render: (row) => formatDateTime(row.updatedAt || row.createdAt),
        },
    ], []);

    return (
        <PageContainer
            className="training-page training-manage-page"
            title="Manage Training Resources"
            subtitle="Keep staff learning material organised, searchable and up to date."
            actions={(
                <>
                    <AppButton variant="ghost" size="sm" icon={<IconArrowL size={15} />} onClick={() => navigate('/training')}>
                        Resource library
                    </AppButton>
                    <AppButton ref={addResourceButtonRef} icon={<IconPlus size={15} />} onClick={openCreate} disabled={busy}>Add resource</AppButton>
                </>
            )}
        >
            <AppFilterBar
                className="training-manage-toolbar"
                mobileTitle="Search & filters"
                activeCount={activeFilterCount}
                activeFilters={activeFilters}
                onApply={apply}
                onReset={clearFilters}
                actions={<>
                    <AppButton onClick={apply} disabled={busy} className="training-manage-apply">Apply filters</AppButton>
                    <AppButton variant="secondary" icon={<IconRefresh size={15} />} loading={loading} disabled={busy} onClick={refreshResources}>Refresh</AppButton>
                </>}
                keyboardShortcut="/"
                shortcutFocusSelector=".training-manage-search input"
            >
                <AppSearchBar
                    className="training-manage-search"
                    label="Search"
                    value={draft.q}
                    onChange={(q) => {
                        if (management.read().operation) return;
                        setDraft(current => ({ ...current, q }));
                        if (!q && filters.q) {
                            const cleared = clearTrainingSearch(filters, draft);
                            clearDraftRef.current = { key: JSON.stringify(cleared.applied), draft: cleared.draft };
                            commit(cleared.applied);
                        }
                    }}
                    onSubmit={apply}
                    maxLength={160}
                    disabled={busy}
                    placeholder="Search title or topic"
                />
                <AppDropdown
                    label="Type"
                    value={draft.type}
                    onChange={(type) => setDraft((current) => ({ ...current, type }))}
                    disabled={busy}
                    options={TYPE_OPTIONS}
                    searchable={false}
                    allowClear={false}
                />
                <AppDropdown
                    label="Status"
                    value={draft.status}
                    onChange={(status) => setDraft((current) => ({ ...current, status }))}
                    disabled={busy}
                    options={FILTER_STATUS_OPTIONS}
                    searchable={false}
                    allowClear={false}
                />
            </AppFilterBar>
            {JSON.stringify(draft) !== filterKey && <p className="training-library-draft-note" role="status">Filters have changed. Apply them to update the resources.</p>}
            {query.backgroundError && <div className="training-library-refresh-error" role="alert">
                <p>Resources could not refresh. Previously loaded resources remain visible.</p>
                <AppButton variant="secondary" onClick={refreshResources} disabled={busy}>Retry resources</AppButton>
            </div>}

            <section className="training-catalogue" aria-labelledby="training-catalogue-title">
                <header className="training-catalogue__head">
                    <div>
                        <h2 id="training-catalogue-title">All resources</h2>
                        <p>
                            {error ? 'Resource count unavailable' : !query.data
                                ? 'Loading resources…'
                                : `${result.pagination.total.toLocaleString('en-IN')} ${result.pagination.total === 1 ? 'resource' : 'resources'}`}
                        </p>
                    </div>
                </header>

                <AppDataTable
                    className="training-manage-table"
                    caption="Training resources"
                    columns={columns}
                    rows={result.data}
                    loading={query.loading && !error}
                    refreshing={loading && Boolean(query.data)}
                    density="compact"
                    error={error}
                    onRetry={refreshResources}
                    emptyTitle={activeFilterCount ? 'No matching resources' : 'No resources yet'}
                    emptyMessage={activeFilterCount
                        ? 'Try clearing a filter or searching with a different title or topic.'
                        : 'Add the first Drive video, PDF, Google Doc or Google Slides resource.'}
                    emptyAction={!activeFilterCount ? (
                        <AppButton size="sm" icon={<IconPlus size={13} />} onClick={openCreate}>Add resource</AppButton>
                    ) : null}
                    pagination={{
                        page: result.pagination.page || page,
                        pageCount: result.pagination.pages,
                        totalRecords: result.pagination.total,
                        onChange: setPage,
                        loading,
                        ariaLabel: 'Training resource pagination',
                    }}
                    mobileCard={(row) => ({
                        title: row.title,
                        meta: (
                            <div className="training-mobile-resource-meta">
                                <span className={`training-status training-status--${row.status}`}>{statusLabel(row.status)}</span>
                                <span className="training-badge">{typeLabel(row.type)}</span>
                            </div>
                        ),
                        fields: [
                            { key: 'topic', label: 'Topic', value: row.topic || 'General' },
                            ...(row.type === 'video' && row.durationSeconds
                                ? [{ key: 'duration', label: 'Duration', value: formatDuration(row.durationSeconds) }]
                                : []),
                            { key: 'updated', label: 'Updated', value: formatDateTime(row.updatedAt || row.createdAt) },
                        ],
                    })}
                    actions={(row) => row.status !== 'archived' ? (
                        <>
                            <AppButton variant="ghost" size="sm" icon={<IconEdit size={13} />} onClick={() => openEdit(row)} disabled={busy}>
                                Edit
                            </AppButton>
                            <AppButton variant="ghost" size="sm" icon={<IconArchive size={13} />} disabled={busy} onClick={() => {
                                if (!management.read().operation) management.update({ archiveTarget: row, archiveFailure: '', conflict: '' });
                            }}>
                                Archive
                            </AppButton>
                        </>
                    ) : null}
                />
            </section>

            <FormDrawer
                open={Boolean(drawerMode)}
                className="training-resource-drawer"
                title={drawerMode === 'create' ? 'Add Resource' : 'Edit Resource'}
                sub={drawerMode === 'create'
                    ? 'Paste a shared Drive link, verify it, then add the staff-facing details.'
                    : 'Update how this resource appears in the staff library.'}
                onClose={discardDrawer}
                isDirty={dirty}
                busy={busy}
                discardTitle="Discard Changes?"
                discardMessage="Your unsaved resource details will be lost."
                discardConfirmLabel="Discard changes"
                discardCancelLabel="Keep editing"
                initialFocusRef={drawerMode === 'create' ? driveLinkInputRef : titleInputRef}
                fallbackFocusRef={addResourceButtonRef}
                footer={({ requestClose }) => (
                    <div className="entity-form-foot training-resource-foot">
                        <span
                            className={`training-resource-foot__hint ${submitAttempted && hasVisibleFormErrors ? 'is-error' : ''}`}
                            role="status"
                        >
                            {footerHint}
                        </span>
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" onClick={requestClose} disabled={busy}>Cancel</AppButton>
                            <AppButton
                                type="submit"
                                form="training-resource-form"
                                loading={saving}
                                disabled={busy || Boolean(conflict) || selected?.status === 'archived' || (drawerMode === 'create' && !validatedFile)}
                                icon={<IconCheck size={14} />}
                            >
                                {saveLabel}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                <form id="training-resource-form" className="training-drawer-form" onSubmit={submitResourceForm} noValidate>
                    {formFailure && <div ref={failureRef} className="training-library-refresh-error" role="alert" tabIndex={-1}>{formFailure}</div>}
                    {conflict === 'edit' && <section className="training-resource-review" aria-label="Review changed resource">
                        <p>This resource changed after you opened it. Your draft is retained. Review its latest details before saving.</p>
                        {!latestResource ? <AppButton variant="secondary" loading={operation === 'review'} onClick={reviewResource}>Load latest details</AppButton> : <>
                            <dl>
                                <div><dt>Latest title</dt><dd>{latestResource.title}</dd></div>
                                <div><dt>Latest topic</dt><dd>{latestResource.topic}</dd></div>
                                <div><dt>Latest description</dt><dd>{latestResource.description || 'No description'}</dd></div>
                                <div><dt>Latest availability</dt><dd>{statusLabel(latestResource.status)}</dd></div>
                            </dl>
                            {latestResource.status === 'archived' ? <p>This resource is archived and cannot be edited. Your draft remains visible for reference.</p> : <div className="training-resource-review__actions">
                                <AppButton variant="secondary" onClick={() => acceptLatest(false)}>Use latest details</AppButton>
                                <AppButton onClick={() => acceptLatest(true)}>Keep my changes</AppButton>
                            </div>}
                        </>}
                    </section>}
                    {drawerMode === 'create' ? (
                        <section className="training-resource-step" aria-labelledby="training-source-step-title">
                            <header className="training-resource-step__head">
                                <span className="training-resource-step__index" aria-hidden>1</span>
                                <div>
                                    <h4 id="training-source-step-title">Choose source file</h4>
                                    <p>Videos, PDFs, Google Docs and Google Slides are supported.</p>
                                </div>
                            </header>

                            {validatedFile ? (
                                <SourceFileSummary file={validatedFile} onChange={busy ? undefined : changeDriveLink} />
                            ) : (
                                <div className="training-link-entry">
                                    <AppInput
                                        ref={driveLinkInputRef}
                                        id="training-resource-driveLink"
                                        maxLength={TRAINING_FORM_LIMITS.driveLink}
                                        label="Drive share link"
                                        value={form.driveLink}
                                        onChange={(value) => updateForm('driveLink', value)}
                                        error={formErrors.driveLink}
                                        placeholder="Paste a Drive, Docs or Slides link"
                                        type="url"
                                        inputMode="url"
                                        autoCapitalize="none"
                                        autoCorrect="off"
                                        required
                                        disabled={busy}
                                    />
                                    <div className="training-link-entry__support">
                                        <span className="training-link-rule">
                                            <IconInfo size={14} aria-hidden />
                                            General access must be Anyone with the link (Viewer).
                                        </span>
                                        <AppButton
                                            variant="secondary"
                                            size="sm"
                                            onClick={validateDriveLink}
                                            loading={validating}
                                            disabled={!form.driveLink.trim() || busy}
                                            icon={<IconCheckCircle size={14} />}
                                        >
                                            Verify link
                                        </AppButton>
                                    </div>
                                </div>
                            )}
                        </section>
                    ) : (
                        <section className="training-resource-step" aria-labelledby="training-source-step-title">
                            <header className="training-resource-step__head">
                                <span className="training-resource-step__index is-locked" aria-hidden><IconLock size={14} /></span>
                                <div>
                                    <h4 id="training-source-step-title">Source file</h4>
                                    <p>Source files stay locked so engagement history remains accurate.</p>
                                </div>
                            </header>
                            <SourceFileSummary file={validatedFile || selected} locked />
                        </section>
                    )}

                    {showResourceDetails ? (
                        <section className="training-resource-step training-resource-step--details" aria-labelledby="training-details-step-title">
                            <header className="training-resource-step__head">
                                <span className="training-resource-step__index" aria-hidden>2</span>
                                <div>
                                    <h4 id="training-details-step-title">Resource details</h4>
                                    <p>Use clear details so staff can find the right material quickly.</p>
                                </div>
                            </header>

                            <div className="training-resource-form-grid">
                                <AppInput
                                    ref={titleInputRef}
                                    id="training-resource-title"
                                    maxLength={TRAINING_FORM_LIMITS.title}
                                    label="Title"
                                    value={form.title}
                                    onChange={(value) => updateForm('title', value)}
                                    error={formErrors.title}
                                    placeholder="Resource title"
                                    required
                                    disabled={busy}
                                />
                                <AppInput
                                    id="training-resource-topic"
                                    maxLength={TRAINING_FORM_LIMITS.topic}
                                    label="Topic"
                                    value={form.topic}
                                    onChange={(value) => updateForm('topic', value)}
                                    error={formErrors.topic}
                                    placeholder="For example: CRM follow-up"
                                    required
                                    disabled={busy}
                                />
                            </div>
                            <AppTextarea
                                id="training-resource-description"
                                maxLength={TRAINING_FORM_LIMITS.description}
                                error={formErrors.description}
                                label="Description"
                                value={form.description}
                                onChange={(value) => updateForm('description', value)}
                                placeholder="Briefly explain what staff will learn"
                                rows={4}
                                disabled={busy}
                            />
                            {availableFormStatusOptions.length > 1 ? (
                                <AppDropdown
                                    id="training-resource-status"
                                    error={formErrors.status}
                                    label="Availability"
                                    hint={form.status === 'published'
                                        ? 'Visible to all internal staff as soon as you save.'
                                        : 'Hidden from staff until you publish it.'}
                                    value={form.status}
                                    onChange={(value) => updateForm('status', value)}
                                    options={availableFormStatusOptions}
                                    searchable={false}
                                    allowClear={false}
                                    disabled={busy}
                                />
                            ) : (
                                <div className="training-readonly-status">
                                    <span className="app-field__label">Availability</span>
                                    <div>
                                        <span className="training-status training-status--published">Published</span>
                                        <p>Archive this resource from the list if it should no longer be visible.</p>
                                    </div>
                                </div>
                            )}
                        </section>
                    ) : null}
                </form>
            </FormDrawer>

            <ConfirmDialog
                open={Boolean(archiveTarget)}
                title="Archive Training Resource?"
                message={archiveTarget ? <>
                    This will remove “{archiveTarget.title}” from the staff library while keeping its engagement history.
                    {archiveFailure && <span className="training-archive-failure" role="alert">{archiveFailure}</span>}
                </> : ''}
                confirmLabel={conflict === 'archive' ? 'Review latest resource' : 'Archive resource'}
                tone="danger"
                busy={archiving}
                onConfirm={conflict === 'archive' ? reviewResource : archiveResource}
                onCancel={() => { if (!management.read().operation) management.update({ archiveTarget: null, archiveFailure: '', conflict: '' }); }}
            />
        </PageContainer>
    );
}
