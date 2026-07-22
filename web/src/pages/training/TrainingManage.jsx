import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { trainingApi } from '../../api/training.js';
import { AppButton } from '../../components/shared/AppButton.jsx';
import { AppDataTable } from '../../components/shared/AppDataTable.jsx';
import { AppDropdown } from '../../components/shared/AppDropdown.jsx';
import { AppFilterBar } from '../../components/shared/AppFilterBar.jsx';
import { AppInput } from '../../components/shared/AppInput.jsx';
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
    IconSearch,
} from '../../components/ui/Icons.jsx';
import {
    formatDateTime,
    formatDuration,
    friendlyError,
    normalizeResource,
    statusLabel,
    typeLabel,
} from './trainingPageUtils.js';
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
const EMPTY_FORM = { driveLink: '', title: '', topic: '', description: '', status: 'draft' };

const comparableForm = (form) => JSON.stringify({
    driveLink: form.driveLink.trim(),
    title: form.title.trim(),
    topic: form.topic.trim(),
    description: form.description.trim(),
    status: form.status,
});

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
    const navigate = useNavigate();
    const addResourceButtonRef = useRef(null);
    const driveLinkInputRef = useRef(null);
    const titleInputRef = useRef(null);
    const [filters, setFilters] = useState({ q: '', type: '', status: '' });
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [page, setPage] = useState(1);
    const [result, setResult] = useState({ data: [], pagination: { page: 1, perPage: PAGINATION_PAGE_SIZE, total: 0, pages: 1 } });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [reloadKey, setReloadKey] = useState(0);

    const [drawerMode, setDrawerMode] = useState('');
    const [selected, setSelected] = useState(null);
    const [form, setForm] = useState(EMPTY_FORM);
    const [initialForm, setInitialForm] = useState(EMPTY_FORM);
    const [formErrors, setFormErrors] = useState({});
    const [validatedFile, setValidatedFile] = useState(null);
    const [validating, setValidating] = useState(false);
    const [saving, setSaving] = useState(false);
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [archiveTarget, setArchiveTarget] = useState(null);
    const [archiving, setArchiving] = useState(false);
    const [confirmDiscard, setConfirmDiscard] = useState(false);

    useEffect(() => {
        const timer = window.setTimeout(() => setDebouncedSearch(filters.q.trim()), 250);
        return () => window.clearTimeout(timer);
    }, [filters.q]);

    useEffect(() => { setPage(1); }, [debouncedSearch, filters.type, filters.status]);

    const loadResources = useCallback(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');
        trainingApi.listResources({
            q: debouncedSearch,
            type: filters.type,
            status: filters.status || 'all',
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }, controller.signal)
            .then((response) => setResult({ ...response, data: response.data.map(normalizeResource) }))
            .catch((requestError) => {
                if (requestError?.name !== 'CanceledError' && requestError?.code !== 'ERR_CANCELED') {
                    setError(friendlyError(requestError, 'Could not load training resources. Try again.'));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
    }, [debouncedSearch, filters.status, filters.type, page, reloadKey]);

    useEffect(loadResources, [loadResources]);

    useEffect(() => {
        if (loading || error) return;
        const responsePage = Math.max(1, Number.parseInt(result.pagination.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(result.pagination.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [error, loading, page, result.pagination.page, result.pagination.pages]);

    useEffect(() => {
        if (drawerMode !== 'create' || !validatedFile) return undefined;
        const frame = window.requestAnimationFrame(() => titleInputRef.current?.focus({ preventScroll: true }));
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
            onRemove: () => setFilters((current) => ({ ...current, q: '' })),
        } : null,
        filters.type ? {
            key: 'type',
            label: `Type: ${typeLabel(filters.type)}`,
            onRemove: () => setFilters((current) => ({ ...current, type: '' })),
        } : null,
        filters.status ? {
            key: 'status',
            label: `Status: ${statusLabel(filters.status)}`,
            onRemove: () => setFilters((current) => ({ ...current, status: '' })),
        } : null,
    ].filter(Boolean), [filters]);

    const clearFilters = () => {
        setFilters({ q: '', type: '', status: '' });
        setDebouncedSearch('');
        setPage(1);
    };

    const openCreate = () => {
        setDrawerMode('create');
        setSelected(null);
        setForm(EMPTY_FORM);
        setInitialForm(EMPTY_FORM);
        setValidatedFile(null);
        setFormErrors({});
        setSubmitAttempted(false);
    };

    const openEdit = (resource) => {
        const nextForm = {
            driveLink: '',
            title: resource.title,
            topic: resource.topic === 'General' ? '' : resource.topic,
            description: resource.description || '',
            status: resource.status,
        };
        setDrawerMode('edit');
        setSelected(resource);
        setForm(nextForm);
        setInitialForm(nextForm);
        setValidatedFile(resource);
        setFormErrors({});
        setSubmitAttempted(false);
    };

    const closeDrawer = () => {
        setDrawerMode('');
        setSelected(null);
        setValidatedFile(null);
        setFormErrors({});
        setSubmitAttempted(false);
        setConfirmDiscard(false);
    };

    const requestCloseDrawer = () => {
        if (saving || validating) return;
        if (comparableForm(form) !== comparableForm(initialForm)) setConfirmDiscard(true);
        else closeDrawer();
    };

    const updateForm = (key, value) => {
        setForm((current) => ({ ...current, [key]: value }));
        setFormErrors((current) => ({ ...current, [key]: '' }));
        if (key === 'driveLink') setValidatedFile(null);
    };

    const validateForm = () => {
        const nextErrors = {};
        if (drawerMode === 'create' && !form.driveLink.trim()) nextErrors.driveLink = 'Google Drive link is required';
        if (!form.title.trim()) nextErrors.title = 'Resource title is required';
        if (!form.topic.trim()) nextErrors.topic = 'Topic is required';
        setFormErrors(nextErrors);
        return Object.keys(nextErrors).length === 0;
    };

    const validateDriveLink = async () => {
        if (!form.driveLink.trim()) {
            setFormErrors((current) => ({ ...current, driveLink: 'Google Drive link is required' }));
            return;
        }
        setValidating(true);
        setFormErrors((current) => ({ ...current, driveLink: '' }));
        try {
            const response = await trainingApi.validateDrive(form.driveLink.trim());
            const file = normalizeResource(response.data);
            setValidatedFile(file);
            setForm((current) => ({
                ...current,
                title: current.title.trim() ? current.title : file.title,
            }));
            setSubmitAttempted(false);
            toast.success('Drive link verified');
        } catch (requestError) {
            const message = friendlyError(
                requestError,
                'Could not access this Drive file. Set General access to Anyone with the link (Viewer), then try again.',
            );
            setFormErrors((current) => ({ ...current, driveLink: message }));
        } finally {
            setValidating(false);
        }
    };

    const changeDriveLink = () => {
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
        setSubmitAttempted(true);
        if (!validateForm()) return;
        if (drawerMode === 'create' && !validatedFile) {
            setFormErrors((current) => ({ ...current, driveLink: 'Verify the Drive link before creating the resource' }));
            return;
        }
        setSaving(true);
        const payload = {
            title: form.title.trim(),
            topic: form.topic.trim(),
            description: form.description.trim(),
            status: form.status,
        };
        if (drawerMode === 'create') payload.driveUrl = form.driveLink.trim();

        try {
            if (drawerMode === 'create') {
                await trainingApi.createResource(payload);
                toast.success('Training resource created');
            } else {
                await trainingApi.updateResource(selected.id, payload);
                toast.success('Training resource updated');
            }
            closeDrawer();
            setReloadKey((value) => value + 1);
        } catch (requestError) {
            toast.error(friendlyError(requestError, 'Could not save the resource. Try again.'));
        } finally {
            setSaving(false);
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
        if (!archiveTarget) return;
        setArchiving(true);
        try {
            await trainingApi.updateResource(archiveTarget.id, { status: 'archived' });
            toast.success('Training resource archived');
            setArchiveTarget(null);
            setReloadKey((value) => value + 1);
        } catch (requestError) {
            toast.error(friendlyError(requestError, 'Could not archive the resource. Try again.'));
        } finally {
            setArchiving(false);
        }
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
                    <AppButton ref={addResourceButtonRef} icon={<IconPlus size={15} />} onClick={openCreate}>Add resource</AppButton>
                </>
            )}
        >
            <AppFilterBar
                className="training-manage-toolbar"
                mobileTitle="Search & filters"
                activeCount={activeFilterCount}
                activeFilters={activeFilters}
                onApply={() => setPage(1)}
                onReset={clearFilters}
                keyboardShortcut="/"
                shortcutFocusSelector=".training-manage-search .app-input"
            >
                <AppInput
                    className="training-manage-search"
                    label="Search"
                    value={filters.q}
                    onChange={(q) => setFilters((current) => ({ ...current, q }))}
                    placeholder="Search title or topic"
                    prefix={<IconSearch size={15} />}
                    type="search"
                />
                <AppDropdown
                    label="Type"
                    value={filters.type}
                    onChange={(type) => setFilters((current) => ({ ...current, type }))}
                    options={TYPE_OPTIONS}
                    searchable={false}
                    allowClear={false}
                />
                <AppDropdown
                    label="Status"
                    value={filters.status}
                    onChange={(status) => setFilters((current) => ({ ...current, status }))}
                    options={FILTER_STATUS_OPTIONS}
                    searchable={false}
                    allowClear={false}
                />
            </AppFilterBar>

            <section className="training-catalogue" aria-labelledby="training-catalogue-title">
                <header className="training-catalogue__head">
                    <div>
                        <h2 id="training-catalogue-title">All resources</h2>
                        <p>
                            {loading && result.data.length === 0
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
                    loading={loading}
                    error={error}
                    onRetry={() => setReloadKey((value) => value + 1)}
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
                            <AppButton variant="ghost" size="sm" icon={<IconEdit size={13} />} onClick={() => openEdit(row)}>
                                Edit
                            </AppButton>
                            <AppButton variant="ghost" size="sm" icon={<IconArchive size={13} />} onClick={() => setArchiveTarget(row)}>
                                Archive
                            </AppButton>
                        </>
                    ) : null}
                />
            </section>

            <FormDrawer
                open={Boolean(drawerMode) && !confirmDiscard}
                className="training-resource-drawer"
                title={drawerMode === 'create' ? 'Add Resource' : 'Edit Resource'}
                sub={drawerMode === 'create'
                    ? 'Paste a shared Drive link, verify it, then add the staff-facing details.'
                    : 'Update how this resource appears in the staff library.'}
                onClose={requestCloseDrawer}
                initialFocusRef={drawerMode === 'create' ? driveLinkInputRef : titleInputRef}
                fallbackFocusRef={addResourceButtonRef}
                footer={(
                    <div className="entity-form-foot training-resource-foot">
                        <span
                            className={`training-resource-foot__hint ${submitAttempted && hasVisibleFormErrors ? 'is-error' : ''}`}
                            role="status"
                        >
                            {footerHint}
                        </span>
                        <div className="entity-form-foot__actions">
                            <AppButton variant="ghost" onClick={requestCloseDrawer} disabled={saving || validating}>Cancel</AppButton>
                            <AppButton
                                type="submit"
                                form="training-resource-form"
                                loading={saving}
                                disabled={validating || (drawerMode === 'create' && !validatedFile)}
                                icon={<IconCheck size={14} />}
                            >
                                {saveLabel}
                            </AppButton>
                        </div>
                    </div>
                )}
            >
                <form id="training-resource-form" className="training-drawer-form" onSubmit={submitResourceForm} noValidate>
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
                                <SourceFileSummary file={validatedFile} onChange={changeDriveLink} />
                            ) : (
                                <div className="training-link-entry">
                                    <AppInput
                                        ref={driveLinkInputRef}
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
                                        disabled={saving || validating}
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
                                            disabled={!form.driveLink.trim() || saving}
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
                                    label="Title"
                                    value={form.title}
                                    onChange={(value) => updateForm('title', value)}
                                    error={formErrors.title}
                                    placeholder="Resource title"
                                    required
                                    disabled={saving}
                                />
                                <AppInput
                                    label="Topic"
                                    value={form.topic}
                                    onChange={(value) => updateForm('topic', value)}
                                    error={formErrors.topic}
                                    placeholder="For example: CRM follow-up"
                                    required
                                    disabled={saving}
                                />
                            </div>
                            <AppTextarea
                                label="Description"
                                value={form.description}
                                onChange={(value) => updateForm('description', value)}
                                placeholder="Briefly explain what staff will learn"
                                rows={4}
                                disabled={saving}
                            />
                            {availableFormStatusOptions.length > 1 ? (
                                <AppDropdown
                                    label="Availability"
                                    hint={form.status === 'published'
                                        ? 'Visible to all internal staff as soon as you save.'
                                        : 'Hidden from staff until you publish it.'}
                                    value={form.status}
                                    onChange={(value) => updateForm('status', value)}
                                    options={availableFormStatusOptions}
                                    searchable={false}
                                    allowClear={false}
                                    disabled={saving}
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
                message={archiveTarget
                    ? `This will remove “${archiveTarget.title}” from the staff library while keeping its engagement history.`
                    : ''}
                confirmLabel="Archive resource"
                tone="danger"
                busy={archiving}
                onConfirm={archiveResource}
                onCancel={() => !archiving && setArchiveTarget(null)}
            />

            <ConfirmDialog
                open={confirmDiscard}
                title="Discard Changes?"
                message="Your unsaved resource details will be lost."
                confirmLabel="Discard changes"
                tone="danger"
                fallbackFocusRef={addResourceButtonRef}
                onConfirm={closeDrawer}
                onCancel={() => setConfirmDiscard(false)}
            />
        </PageContainer>
    );
}
