import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { trainingApi } from '../../api/training.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canManageTraining } from '../../utils/permissions.js';
import { Drawer, PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { FieldGrid, SelectField, TextAreaField, TextField } from '../../anvatrix/Fields.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import {
    formatDateTime,
    formatDuration,
    friendlyError,
    normalizeResource,
    statusLabel,
    typeLabel,
} from './trainingPageUtils.js';
import { trainingLibraryPage, clearTrainingSearch } from './trainingLibraryModel.js';
import {
    TRAINING_FORM_LIMITS,
    trainingManageFilters,
    trainingManageParams,
    trainingResourceForm,
    trainingFormFingerprint,
    validateTrainingResourceForm,
    trainingResourcePayload,
    decodeManagedTrainingResource,
    emptyTrainingManagementDraft,
    trainingManagementActorKey,
} from './trainingManageModel.js';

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

const statusMetaStyle = (status) => {
    if (status === 'published') return { color: 'var(--success)' };
    if (status === 'draft') return { color: 'var(--warning)' };
    return undefined;
};

const durationText = (row) => {
    if (row.type !== 'video') return 'Not applicable';
    if (!row.durationSeconds) return 'Not set';
    return formatDuration(row.durationSeconds);
};

// An actor-owned in-memory draft also owns its pending request. Navigating away
// and back cannot launch a second save while the original request is unresolved.
function useManagementDraft(actorKey) {
    const key = useMemo(() => ['training', 'management-draft', actorKey], [actorKey]);
    const { data } = useQuery({
        queryKey: key,
        enabled: false,
        queryFn: emptyTrainingManagementDraft,
        initialData: emptyTrainingManagementDraft,
        staleTime: Infinity,
        gcTime: Infinity,
    });
    const ownedQuery = queryClient.getQueryCache().find({ queryKey: key, exact: true });
    const isCurrent = () => queryClient.getQueryCache().find({ queryKey: key, exact: true }) === ownedQuery;
    const read = () => queryClient.getQueryData(key) || emptyTrainingManagementDraft();
    const update = (patch) => {
        // Logout clears this query. A late response must not recreate its draft.
        if (!isCurrent()) return;
        queryClient.setQueryData(key, (current) => ({ ...current, ...(typeof patch === 'function' ? patch(current) : patch) }));
    };
    const setter = (name) => (value) => update((current) => ({ [name]: typeof value === 'function' ? value(current[name]) : value }));
    const begin = (operation) => {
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
        <div className={`ax-training-source ${locked ? 'is-locked' : 'is-verified'}`} aria-live="polite">
            <div className="ax-stack">
                <strong title={fileName}>{fileName}</strong>
                {meta ? <small>{meta}</small> : null}
                <small>{locked ? 'Source locked' : 'Link verified'}</small>
            </div>
            {!locked && onChange ? (
                <Button label="Change link" variant="ghost" size="sm" onClick={onChange} />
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
    const {
        drawerMode, selected, form, initialForm, formErrors, validatedFile, submitAttempted,
        formFailure, archiveTarget, archiveFailure, conflict, latestResource, operation,
    } = management.state;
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
    const setPage = (next) => commit(filters, next);
    const apply = () => commit(trainingManageFilters(new URLSearchParams(draft)));
    const query = useApiQuery(['training', 'manage', actorKey, filters, page], async ({ signal }) => {
        const response = await trainingApi.listResources({ ...filters, status: filters.status || 'all', page, perPage: PAGINATION_PAGE_SIZE }, signal);
        return { ...response, data: response.data.map((row) => decodeManagedTrainingResource(row)) };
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
        const onUnload = (event) => { if (dirty || management.read().operation) { event.preventDefault(); event.returnValue = ''; } };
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
        management.update({
            ...emptyTrainingManagementDraft(),
            drawerMode: 'edit',
            selected: resource,
            form: nextForm,
            initialForm: nextForm,
            validatedFile: resource,
        });
    };

    const closeDrawer = () => {
        management.update(emptyTrainingManagementDraft());
    };

    /* Drawer owns the close path: isDirty opens its discard prompt and busy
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
        if (first) {
            window.requestAnimationFrame(() => {
                const node = document.getElementById(`training-resource-${first}`)
                    || document.querySelector('#training-resource-form [role="combobox"]');
                node?.focus();
            });
        }
        return Object.keys(nextErrors).length === 0;
    };

    const validateDriveLink = async () => {
        if (management.read().operation) return;
        if (!form.driveLink.trim() || form.driveLink.trim().length > TRAINING_FORM_LIMITS.driveLink) {
            setFormErrors((current) => ({
                ...current,
                driveLink: !form.driveLink.trim()
                    ? 'Google Drive link is required'
                    : 'Google Drive link must be 1000 characters or fewer',
            }));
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
                || !['video', 'pdf', 'document'].includes(response.data.type ?? response.data.resourceType)) {
                throw new Error('Invalid Drive metadata');
            }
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
                management.update({
                    formFailure: 'This Drive file is already in the library. Your details are retained. Choose another source link or check the existing resource.',
                    validatedFile: null,
                    conflict: '',
                    latestResource: null,
                });
                return;
            }
            management.update({
                formFailure: friendlyError(requestError, 'Could not save the resource. Your changes are retained.'),
                conflict: drawerMode === 'edit' && requestError?.response?.status === 409 ? 'edit' : '',
                latestResource: null,
            });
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
            management.update({
                archiveFailure: friendlyError(requestError, 'Could not archive the resource. Try again.'),
                conflict: requestError?.response?.status === 409 ? 'archive' : '',
            });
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
                management.update({
                    archiveTarget: latest.status === 'archived' ? null : latest,
                    conflict: '',
                    archiveFailure: 'Latest details loaded. Review the resource name and confirm again.',
                });
                if (latest.status === 'archived' && mounted.current) toast.success('This resource is already archived');
            } else management.update({ latestResource: latest, formFailure: '' });
        } catch (requestError) {
            management.update({
                [conflict === 'archive' ? 'archiveFailure' : 'formFailure']:
                    friendlyError(requestError, 'Latest details could not load. Your changes are retained.'),
            });
        } finally { management.finish(); }
    };
    const acceptLatest = (keepChanges) => {
        if (!latestResource || latestResource.status === 'archived' || management.read().operation) return;
        const baseline = trainingResourceForm(latestResource);
        management.update({
            selected: latestResource,
            validatedFile: latestResource,
            initialForm: baseline,
            form: keepChanges ? { ...form, status: latestResource.status === 'published' ? 'published' : form.status } : baseline,
            latestResource: null,
            conflict: '',
            formFailure: '',
            formErrors: {},
        });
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

    const items = (result.data || []).map((row) => {
        const status = statusLabel(row.status);
        return {
            id: row.id,
            title: row.title || 'Untitled resource',
            meta: (
                <>
                    {[typeLabel(row.type), row.topic || 'General'].filter(Boolean).join(' · ')}
                    {' · '}
                    <span className="ax-list-meta" style={statusMetaStyle(row.status)}>{status}</span>
                </>
            ),
            figure: durationText(row) === 'Not applicable' || durationText(row) === 'Not set' ? null : durationText(row),
            facts: [
                { k: 'Type', v: typeLabel(row.type) },
                { k: 'Topic', v: row.topic || 'General' },
                { k: 'Status', v: status },
                { k: 'Duration', v: durationText(row) },
                { k: 'Updated', v: formatDateTime(row.updatedAt || row.createdAt) || 'Not recorded' },
            ],
            actions: row.status !== 'archived' ? (
                <div className="ax-inline-actions">
                    <Button label="Edit" variant="ghost" size="sm" disabled={busy} onClick={() => openEdit(row)} />
                    <Button
                        label="Archive"
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                            if (!management.read().operation) management.update({ archiveTarget: row, archiveFailure: '', conflict: '' });
                        }}
                    />
                </div>
            ) : null,
        };
    });

    return (
        <Surface className="training-manage" themeControl={false}>
            <PageHeader
                title="Manage Training Resources"
                subtitle="Keep staff learning material organised, searchable and up to date."
                primary={<Button label="Add resource" disabled={busy} onClick={openCreate} />}
                secondary={<Button label="Resource library" variant="ghost" onClick={() => navigate('/training')} />}
            />

            <Tools
                ariaLabel="Managed resource filters"
                search={draft.q}
                searchLabel="Search"
                searchPlaceholder="Search title or topic"
                onSearch={(q) => {
                    if (management.read().operation) return;
                    setDraft((current) => ({ ...current, q }));
                    if (!q && filters.q) {
                        const cleared = clearTrainingSearch(filters, draft);
                        clearDraftRef.current = { key: JSON.stringify(cleared.applied), draft: cleared.draft };
                        commit(cleared.applied);
                    }
                }}
                filters={[
                    {
                        type: 'select',
                        key: 'type',
                        label: 'Type',
                        value: draft.type,
                        options: TYPE_OPTIONS,
                        disabled: busy,
                        onChange: (type) => setDraft((current) => ({ ...current, type })),
                    },
                    {
                        type: 'select',
                        key: 'status',
                        label: 'Status',
                        value: draft.status,
                        options: FILTER_STATUS_OPTIONS,
                        disabled: busy,
                        onChange: (status) => setDraft((current) => ({ ...current, status })),
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply filters" disabled={busy} onClick={apply} />
                        <Button label="Refresh" variant="ghost" disabled={busy || loading} onClick={refreshResources} />
                        {activeFilterCount ? <Button label="Clear filters" variant="ghost" disabled={busy} onClick={clearFilters} /> : null}
                    </>
                )}
            />
            {JSON.stringify(draft) !== filterKey ? (
                <p className="ax-focus-help" role="status">Filters have changed. Apply them to update the resources.</p>
            ) : null}
            {query.backgroundError ? (
                <Banner
                    tone="danger"
                    title="Resources could not refresh"
                    body="Previously loaded resources remain visible."
                    action={<Button label="Retry resources" variant="ghost" disabled={busy} onClick={refreshResources} />}
                />
            ) : null}

            <section className="ax-section" aria-labelledby="training-catalogue-title">
                <h2 id="training-catalogue-title" className="ax-section-title">All resources</h2>
                <p className="ax-section-sub">
                    {error ? 'Resource count unavailable' : !query.data
                        ? 'Loading resources…'
                        : `${result.pagination.total.toLocaleString('en-IN')} ${result.pagination.total === 1 ? 'resource' : 'resources'}`}
                </p>

                {error ? (
                    <Banner
                        tone="danger"
                        title="Could not load resources"
                        body={String(error.message || error || 'Could not load training resources. Try again.')}
                        action={<Button label="Try again" variant="ghost" disabled={busy} onClick={refreshResources} />}
                    />
                ) : loading && !query.data ? (
                    <SkeletonRows count={6} />
                ) : !result.data.length ? (
                    <EmptyState
                        title={activeFilterCount ? 'No matching resources' : 'No resources yet'}
                        body={activeFilterCount
                            ? 'Try clearing a filter or searching with a different title or topic.'
                            : 'Add the first Drive video, PDF, Google Doc or Google Slides resource.'}
                        action={!activeFilterCount
                            ? <Button label="Add resource" size="sm" disabled={busy} onClick={openCreate} />
                            : <Button label="Clear filters" variant="ghost" disabled={busy} onClick={clearFilters} />}
                    />
                ) : (
                    <>
                        <RecordList items={items} empty="No resources yet" />
                        <Pager
                            page={result.pagination.page || page}
                            pages={result.pagination.pages || 0}
                            records={result.pagination.total || 0}
                            recordLabel="Records"
                            onGo={setPage}
                        />
                    </>
                )}
            </section>

            <Drawer
                open={Boolean(drawerMode)}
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
                footer={({ requestClose }) => (
                    <>
                        <p className={`ax-muted${submitAttempted && hasVisibleFormErrors ? ' ax-training-foot-error' : ''}`} role="status">
                            {footerHint}
                        </p>
                        <Button label="Cancel" variant="ghost" disabled={busy} onClick={requestClose} />
                        <Button
                            label={saving ? 'Saving…' : saveLabel}
                            disabled={busy || Boolean(conflict) || selected?.status === 'archived' || (drawerMode === 'create' && !validatedFile)}
                            onClick={() => document.getElementById('training-resource-form')?.requestSubmit()}
                        />
                    </>
                )}
            >
                <form id="training-resource-form" className="ax-stack" onSubmit={submitResourceForm} noValidate>
                    {formFailure ? (
                        <div ref={failureRef} tabIndex={-1}>
                            <Banner tone="danger" title="Could not save" body={formFailure} />
                        </div>
                    ) : null}
                    {conflict === 'edit' ? (
                        <section className="ax-stack" aria-label="Review changed resource">
                            <Banner
                                tone="warning"
                                title="Resource changed"
                                body="This resource changed after you opened it. Your draft is retained. Review its latest details before saving."
                            />
                            {!latestResource ? (
                                <Button
                                    label={operation === 'review' ? 'Loading…' : 'Load latest details'}
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={reviewResource}
                                />
                            ) : (
                                <>
                                    <dl className="ax-training-review">
                                        <div><dt>Latest title</dt><dd>{latestResource.title}</dd></div>
                                        <div><dt>Latest topic</dt><dd>{latestResource.topic}</dd></div>
                                        <div><dt>Latest description</dt><dd>{latestResource.description || 'No description'}</dd></div>
                                        <div><dt>Latest availability</dt><dd>{statusLabel(latestResource.status)}</dd></div>
                                    </dl>
                                    {latestResource.status === 'archived' ? (
                                        <p className="ax-muted">This resource is archived and cannot be edited. Your draft remains visible for reference.</p>
                                    ) : (
                                        <div className="ax-inline-actions">
                                            <Button label="Use latest details" variant="ghost" onClick={() => acceptLatest(false)} />
                                            <Button label="Keep my changes" onClick={() => acceptLatest(true)} />
                                        </div>
                                    )}
                                </>
                            )}
                        </section>
                    ) : null}

                    {drawerMode === 'create' ? (
                        <section className="ax-stack" aria-labelledby="training-source-step-title">
                            <h4 id="training-source-step-title" className="ax-section-title">Choose source file</h4>
                            <p className="ax-muted">Videos, PDFs, Google Docs and Google Slides are supported.</p>
                            {validatedFile ? (
                                <SourceFileSummary file={validatedFile} onChange={busy ? undefined : changeDriveLink} />
                            ) : (
                                <FieldGrid>
                                    <TextField
                                        id="training-resource-driveLink"
                                        inputRef={driveLinkInputRef}
                                        maxLength={TRAINING_FORM_LIMITS.driveLink}
                                        label="Drive share link"
                                        value={form.driveLink}
                                        onChange={(value) => updateForm('driveLink', value)}
                                        error={formErrors.driveLink}
                                        placeholder="Paste a Drive, Docs or Slides link"
                                        type="url"
                                        inputMode="url"
                                        autoCapitalize="none"
                                        required
                                        disabled={busy}
                                        help="General access must be Anyone with the link (Viewer)."
                                    />
                                    <div className="ax-inline-actions">
                                        <Button
                                            label={validating ? 'Verifying…' : 'Verify link'}
                                            variant="ghost"
                                            size="sm"
                                            onClick={validateDriveLink}
                                            disabled={!form.driveLink.trim() || busy}
                                        />
                                    </div>
                                </FieldGrid>
                            )}
                        </section>
                    ) : (
                        <section className="ax-stack" aria-labelledby="training-source-step-title">
                            <h4 id="training-source-step-title" className="ax-section-title">Source file</h4>
                            <p className="ax-muted">Source files stay locked so engagement history remains accurate.</p>
                            <SourceFileSummary file={validatedFile || selected} locked />
                        </section>
                    )}

                    {showResourceDetails ? (
                        <section className="ax-stack" aria-labelledby="training-details-step-title">
                            <h4 id="training-details-step-title" className="ax-section-title">Resource details</h4>
                            <p className="ax-muted">Use clear details so staff can find the right material quickly.</p>
                            <FieldGrid>
                                <TextField
                                    id="training-resource-title"
                                    inputRef={titleInputRef}
                                    maxLength={TRAINING_FORM_LIMITS.title}
                                    label="Title"
                                    value={form.title}
                                    onChange={(value) => updateForm('title', value)}
                                    error={formErrors.title}
                                    placeholder="Resource title"
                                    required
                                    disabled={busy}
                                />
                                <TextField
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
                                <TextAreaField
                                    id="training-resource-description"
                                    label="Description"
                                    value={form.description}
                                    onChange={(value) => updateForm('description', value)}
                                    error={formErrors.description}
                                    placeholder="Briefly explain what staff will learn"
                                    rows={4}
                                    disabled={busy}
                                />
                                {availableFormStatusOptions.length > 1 ? (
                                    <SelectField
                                        label="Availability"
                                        value={form.status}
                                        onChange={(value) => updateForm('status', value)}
                                        options={availableFormStatusOptions}
                                        error={formErrors.status}
                                        disabled={busy}
                                        help={form.status === 'published'
                                            ? 'Visible to all internal staff as soon as you save.'
                                            : 'Hidden from staff until you publish it.'}
                                    />
                                ) : (
                                    <div className="ax-stack">
                                        <span className="ax-field-label">Availability</span>
                                        <span className="ax-list-meta" style={{ color: 'var(--success)' }}>Published</span>
                                        <p className="ax-muted">Archive this resource from the list if it should no longer be visible.</p>
                                    </div>
                                )}
                            </FieldGrid>
                        </section>
                    ) : null}
                </form>
            </Drawer>

            <ConfirmDialog
                open={Boolean(archiveTarget)}
                title="Archive Training Resource?"
                message={archiveTarget ? (
                    <>
                        This will remove “{archiveTarget.title}” from the staff library while keeping its engagement history.
                        {archiveFailure ? <span className="ax-training-foot-error" role="alert">{archiveFailure}</span> : null}
                    </>
                ) : ''}
                confirmLabel={conflict === 'archive' ? 'Review latest resource' : 'Archive resource'}
                tone="danger"
                busy={archiving}
                onConfirm={conflict === 'archive' ? reviewResource : archiveResource}
                onCancel={() => { if (!management.read().operation) management.update({ archiveTarget: null, archiveFailure: '', conflict: '' }); }}
            />
        </Surface>
    );
}
