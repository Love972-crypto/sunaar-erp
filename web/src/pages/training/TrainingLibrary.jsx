import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { trainingApi } from '../../api/training.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canManageTraining } from '../../utils/permissions.js';
import { AppButton } from '../../components/shared/AppButton.jsx';
import { AppDropdown } from '../../components/shared/AppDropdown.jsx';
import { AppFilterBar } from '../../components/shared/AppFilterBar.jsx';
import { AppInput } from '../../components/shared/AppInput.jsx';
import { AppSearchBar } from '../../components/shared/AppSearchBar.jsx';
import { AppPagination } from '../../components/shared/AppPagination.jsx';
import { PageContainer } from '../../components/shared/PageContainer.jsx';
import { ResponsiveGrid } from '../../components/shared/ResponsiveGrid.jsx';
import { SectionCard } from '../../components/shared/SectionCard.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    IconArrowR,
    IconBookOpen,
    IconClock,
    IconEdit,
    IconFile,
    IconPlay,
    IconReports,
    IconRefresh,
} from '../../components/ui/Icons.jsx';
import { formatDuration, normalizeResource, typeLabel } from './trainingPageUtils.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { trainingLibraryFilters, trainingLibraryPage, trainingLibraryParams, clearTrainingSearch } from './trainingLibraryModel.js';
import '../../styles/training-pages.css';

const TYPE_OPTIONS = [
    { value: '', label: 'All types' },
    { value: 'video', label: 'Video' },
    { value: 'pdf', label: 'PDF' },
    { value: 'document', label: 'Document' },
];

const iconForType = (type) => {
    if (type === 'video') return <IconPlay size={18} />;
    if (type === 'pdf') return <IconFile size={18} />;
    return <IconBookOpen size={18} />;
};

const GridSkeleton = () => (
    <ResponsiveGrid
        mobile={1}
        tablet={2}
        desktop={4}
        className="training-card-skeleton-grid training-resource-grid"
        aria-hidden="true"
    >
        {Array.from({ length: 4 }, (_, index) => (
            <article className="training-card-skeleton" key={index}>
                <span className="training-skeleton-line training-skeleton-line--short" />
                <span className="training-skeleton-line training-skeleton-line--title" />
                <span className="training-skeleton-line" />
            </article>
        ))}
    </ResponsiveGrid>
);

const ResourceCard = ({ resource }) => {
    const location = useLocation();
    return (
    <article className="training-resource-card glass">
        <Link
            className="training-resource-card__link"
            to={`/training/${resource.id}`}
            state={{ trainingReturnTo: { pathname: location.pathname, search: location.search, hash: location.hash } }}
            aria-label={`Open ${resource.title}`}
        >
            <div className="training-resource-card__top">
                <span className="training-resource-card__type">
                    <span className={`training-type-mark training-type-mark--${resource.type}`} aria-hidden>
                        {iconForType(resource.type)}
                    </span>
                    <span>{typeLabel(resource.type)}</span>
                </span>
                <span className="training-resource-card__open" aria-hidden>
                    Open <IconArrowR size={14} />
                </span>
            </div>
            <div className="training-resource-card__body">
                <p className="training-resource-card__topic" title={resource.topic || 'General'}>
                    {resource.topic || 'General'}
                </p>
                <h2 title={resource.title}>{resource.title}</h2>
                {resource.description && (
                    <p className="training-resource-card__description">{resource.description}</p>
                )}
            </div>
            {resource.type === 'video' && resource.durationSeconds > 0 && (
                <span className="training-resource-card__meta">
                    <IconClock size={14} aria-hidden />
                    {formatDuration(resource.durationSeconds)}
                </span>
            )}
        </Link>
    </article>
);
};

export default function TrainingLibrary() {
    const { user } = useAuth();
    const actorKey = JSON.stringify([user?.account_type, user?.id, user?.role, user?.branch_ids || []]);
    return <TrainingCatalogue key={actorKey} actorKey={actorKey} user={user} />;
}

function TrainingCatalogue({ actorKey, user }) {
    const navigate = useNavigate();
    const isAdmin = canManageTraining(user);
    const [params, setParams] = useSearchParams();
    const filters = useMemo(() => trainingLibraryFilters(params), [params]);
    const filterKey = JSON.stringify(filters);
    const [draft, setDraft] = useState(filters);
    const clearDraftRef = useRef(null);
    const page = trainingLibraryPage(params.get('page'));
    useEffect(() => {
        setDraft(clearDraftRef.current?.key === filterKey ? clearDraftRef.current.draft : JSON.parse(filterKey));
        clearDraftRef.current = null;
    }, [filterKey]);
    const commit = (next, nextPage = 1, replace = false) => setParams(trainingLibraryParams(params, next, nextPage), { replace });
    const setPage = nextPage => commit(filters, nextPage);
    const apply = () => commit(trainingLibraryFilters(new URLSearchParams(draft)));
    const query = useApiQuery(['training', 'library', actorKey, filters, page], async ({ signal }) => {
        const response = await trainingApi.listResources({ ...filters, page, perPage: PAGINATION_PAGE_SIZE }, signal);
        return { ...response, data: response.data.map(normalizeResource) };
    }, { retry: false, staleTime: 0 });
    const result = query.data;
    const error = query.error;
    const loading = query.isFetching;

    useEffect(() => {
        if (!result || loading || error) return;
        if (page > result.pagination.pages) commit(filters, result.pagination.pages, true);
    }, [error, loading, page, result?.pagination.pages]);

    const activeFilterCount = useMemo(
        () => [filters.q.trim(), filters.type, filters.topic.trim()].filter(Boolean).length,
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
        filters.topic.trim() ? {
            key: 'topic',
            label: `Topic: ${filters.topic.trim()}`,
            onRemove: () => commit({ ...filters, topic: '' }),
        } : null,
    ].filter(Boolean), [filterKey, params]);

    const clearFilters = () => {
        setDraft({ q: '', type: '', topic: '' });
        commit({ q: '', type: '', topic: '' });
    };

    const pageActions = isAdmin ? (
        <>
            <AppButton variant="secondary" icon={<IconReports size={15} />} onClick={() => navigate('/training/reports')}>
                View reports
            </AppButton>
            <AppButton icon={<IconEdit size={15} />} onClick={() => navigate('/training/manage')}>
                Manage resources
            </AppButton>
        </>
    ) : null;

    return (
        <PageContainer
            as="section"
            className="training-page training-library-page"
            title="Training & Resources"
            subtitle="Browse approved training videos and documents. Viewing activity is recorded."
            actions={pageActions}
        >
            <AppFilterBar
                className="training-library-toolbar"
                mobileTitle="Search & filters"
                activeCount={activeFilterCount}
                activeFilters={activeFilters}
                onReset={clearFilters}
                onApply={apply}
                actions={<>
                    <AppButton onClick={apply} className="training-library-apply">Apply filters</AppButton>
                    <AppButton variant="secondary" icon={<IconRefresh size={15} />} loading={loading} onClick={() => query.refetch()}>Refresh</AppButton>
                </>}
                keyboardShortcut="/"
                shortcutFocusSelector=".training-library-search input"
            >
                <AppSearchBar
                    className="training-library-search"
                    label="Search"
                    value={draft.q}
                    onChange={(q) => {
                        setDraft(current => ({ ...current, q }));
                        if (!q && filters.q) {
                            const cleared = clearTrainingSearch(filters, draft);
                            clearDraftRef.current = { key: JSON.stringify(cleared.applied), draft: cleared.draft };
                            commit(cleared.applied);
                        }
                    }}
                    onSubmit={apply}
                    maxLength={160}
                    placeholder="Search resources"
                />
                <AppDropdown
                    label="Type"
                    value={draft.type}
                    onChange={(type) => setDraft((current) => ({ ...current, type }))}
                    options={TYPE_OPTIONS}
                    searchable={false}
                    allowClear={false}
                />
                <AppInput
                    label="Topic"
                    value={draft.topic}
                    onChange={(topic) => setDraft((current) => ({ ...current, topic }))}
                    maxLength={100}
                    helper="Matches the complete topic name."
                    placeholder="Filter by topic"
                />
            </AppFilterBar>
            {JSON.stringify(draft) !== filterKey && <p className="training-library-draft-note" role="status">Filters have changed. Apply them to update the resources.</p>}
            {query.backgroundError && <div className="training-library-refresh-error" role="alert">
                <p>Resources could not refresh. Previously loaded resources remain visible.</p>
                <AppButton variant="secondary" onClick={() => query.refetch()}>Retry resources</AppButton>
            </div>}

            <div className="training-library-catalogue">
                <SectionCard
                    id="training-library-content"
                    title="Available Resources"
                    sub={error
                        ? 'Resource count unavailable'
                        : !result
                            ? 'Loading resources…'
                            : `${result.pagination.total.toLocaleString('en-IN')} ${result.pagination.total === 1 ? 'resource' : 'resources'}`}
                    footer={(
                        <AppPagination
                            className="training-library-pagination"
                            page={result?.pagination.page || page}
                            pageCount={result?.pagination.pages || 0}
                            totalRecords={result?.pagination.total || 0}
                            onChange={setPage}
                            loading={loading}
                            ariaControls="training-library-content"
                            ariaLabel="Training resource pagination"
                        />
                    )}
                >
                <AsyncContentRegion className={!result || result.data.length === 0 ? 'training-library-stage is-unpopulated' : 'training-library-stage'}
                    minHeight="calc(var(--control-h) * 8)" busy={loading} ready={Boolean(result || error)} skeleton={<GridSkeleton />}>
                    {error ? (
                        <section className="training-state glass" role="alert">
                            <IconFile size={24} aria-hidden />
                            <h2>Could Not Load Resources</h2>
                            <p>{error || 'Could not load training resources. Try again.'}</p>
                            <AppButton variant="secondary" onClick={() => query.refetch()}>
                                Try again
                            </AppButton>
                        </section>
                    ) : result && result.data.length === 0 ? (
                        <section className="training-state glass">
                            <IconBookOpen size={24} aria-hidden />
                            <h2>{activeFilterCount ? 'No Matching Resources' : 'No Resources Published Yet'}</h2>
                            <p>
                                {activeFilterCount
                                    ? 'Try a shorter search or clear the current filters.'
                                    : 'Published training videos and documents will appear here.'}
                            </p>
                            {activeFilterCount ? (
                                <AppButton variant="secondary" onClick={clearFilters}>Clear filters</AppButton>
                            ) : isAdmin ? (
                                <AppButton onClick={() => navigate('/training/manage')}>Manage resources</AppButton>
                            ) : null}
                        </section>
                    ) : (
                        <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="training-resource-grid">
                            {result?.data.map((resource) => (
                                <ResourceCard key={resource.id} resource={resource} />
                            ))}
                        </ResponsiveGrid>
                    )}
                </AsyncContentRegion>

                </SectionCard>
            </div>
        </PageContainer>
    );
}
