import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { trainingApi } from '../../api/training.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canManageTraining } from '../../utils/permissions.js';
import { AppButton } from '../../components/shared/AppButton.jsx';
import { AppDropdown } from '../../components/shared/AppDropdown.jsx';
import { AppFilterBar } from '../../components/shared/AppFilterBar.jsx';
import { AppInput } from '../../components/shared/AppInput.jsx';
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
    IconSearch,
} from '../../components/ui/Icons.jsx';
import { formatDuration, friendlyError, normalizeResource, typeLabel } from './trainingPageUtils.js';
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
        {Array.from({ length: 12 }, (_, index) => (
            <article className="training-card-skeleton" key={index}>
                <span className="training-skeleton-line training-skeleton-line--short" />
                <span className="training-skeleton-line training-skeleton-line--title" />
                <span className="training-skeleton-line" />
            </article>
        ))}
    </ResponsiveGrid>
);

const ResourceCard = ({ resource }) => (
    <article className="training-resource-card glass">
        <Link
            className="training-resource-card__link"
            to={`/training/${resource.id}`}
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

export default function TrainingLibrary() {
    const navigate = useNavigate();
    const { user } = useAuth();
    const isAdmin = canManageTraining(user);
    const [filters, setFilters] = useState({ q: '', type: '', topic: '' });
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [page, setPage] = useState(1);
    const [result, setResult] = useState({ data: [], pagination: { page: 1, perPage: PAGINATION_PAGE_SIZE, total: 0, pages: 1 } });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [reloadKey, setReloadKey] = useState(0);

    useEffect(() => {
        const timer = window.setTimeout(() => setDebouncedSearch(filters.q.trim()), 250);
        return () => window.clearTimeout(timer);
    }, [filters.q]);

    useEffect(() => { setPage(1); }, [debouncedSearch, filters.type, filters.topic]);

    const loadResources = useCallback(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');
        trainingApi.listResources({
            q: debouncedSearch,
            type: filters.type,
            topic: filters.topic.trim(),
            page,
            perPage: PAGINATION_PAGE_SIZE,
        }, controller.signal)
            .then((response) => setResult({
                ...response,
                data: response.data.map(normalizeResource),
            }))
            .catch((requestError) => {
                if (requestError?.name !== 'CanceledError' && requestError?.code !== 'ERR_CANCELED') {
                    setError(friendlyError(requestError, 'Could not load training resources. Try again.'));
                }
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
    }, [debouncedSearch, filters.topic, filters.type, page, reloadKey]);

    useEffect(loadResources, [loadResources]);

    useEffect(() => {
        if (loading || error) return;
        const responsePage = Math.max(1, Number.parseInt(result.pagination.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(result.pagination.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [error, loading, page, result.pagination.page, result.pagination.pages]);

    const activeFilterCount = useMemo(
        () => [filters.q.trim(), filters.type, filters.topic.trim()].filter(Boolean).length,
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
        filters.topic.trim() ? {
            key: 'topic',
            label: `Topic: ${filters.topic.trim()}`,
            onRemove: () => setFilters((current) => ({ ...current, topic: '' })),
        } : null,
    ].filter(Boolean), [filters]);

    const clearFilters = () => {
        setFilters({ q: '', type: '', topic: '' });
        setDebouncedSearch('');
        setPage(1);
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
                onApply={() => setPage(1)}
                keyboardShortcut="/"
                shortcutFocusSelector=".training-library-search .app-input"
            >
                <AppInput
                    className="training-library-search"
                    label="Search"
                    value={filters.q}
                    onChange={(q) => setFilters((current) => ({ ...current, q }))}
                    placeholder="Search resources"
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
                <AppInput
                    label="Topic"
                    value={filters.topic}
                    onChange={(topic) => setFilters((current) => ({ ...current, topic }))}
                    placeholder="Filter by topic"
                />
            </AppFilterBar>

            <div className="training-library-catalogue">
                <SectionCard
                    id="training-library-content"
                    title="Available Resources"
                    sub={error
                        ? 'Resource count unavailable'
                        : loading && result.data.length === 0
                            ? 'Loading resources…'
                            : `${result.pagination.total.toLocaleString('en-IN')} ${result.pagination.total === 1 ? 'resource' : 'resources'}`}
                    footer={(
                        <AppPagination
                            className="training-library-pagination"
                            page={error ? page : result.pagination.page || page}
                            pageCount={error ? 0 : result.pagination.pages}
                            totalRecords={error ? 0 : result.pagination.total}
                            onChange={setPage}
                            loading={loading}
                            ariaControls="training-library-content"
                            ariaLabel="Training resource pagination"
                        />
                    )}
                >
                <AsyncContentRegion busy={loading} ready={!loading} skeleton={<GridSkeleton />}>
                    {error ? (
                        <section className="training-state glass" role="alert">
                            <IconFile size={24} aria-hidden />
                            <h2>Could Not Load Resources</h2>
                            <p>{error}</p>
                            <AppButton variant="secondary" onClick={() => setReloadKey((value) => value + 1)}>
                                Try again
                            </AppButton>
                        </section>
                    ) : result.data.length === 0 ? (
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
                            {result.data.map((resource) => (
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
