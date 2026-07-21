import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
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
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { IconBookOpen, IconClock, IconEdit, IconFile, IconPlay, IconReports } from '../../components/ui/Icons.jsx';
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
    <div className="training-card-skeleton-grid" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
            <article className="training-card-skeleton" key={index}>
                <span className="training-skeleton-line training-skeleton-line--short" />
                <span className="training-skeleton-line training-skeleton-line--title" />
                <span className="training-skeleton-line" />
                <span className="training-skeleton-line" />
            </article>
        ))}
    </div>
);

const ResourceCard = ({ resource, onOpen }) => (
    <article className="training-resource-card glass">
        <div className="training-resource-card__top">
            <span className={`training-type-mark training-type-mark--${resource.type}`} aria-hidden>
                {iconForType(resource.type)}
            </span>
            <span className="training-badge">{typeLabel(resource.type)}</span>
        </div>
        <div className="training-resource-card__body">
            <p className="training-resource-card__topic">{resource.topic || 'General'}</p>
            <h2 title={resource.title}>{resource.title}</h2>
            <p className="training-resource-card__description">
                {resource.description || 'Open this resource to view the training material.'}
            </p>
        </div>
        <div className="training-resource-card__foot">
            <span className="training-resource-card__meta">
                <IconClock size={14} />
                {resource.type === 'video' && resource.durationSeconds
                    ? formatDuration(resource.durationSeconds)
                    : 'Active view time tracked'}
            </span>
            <AppButton variant="secondary" size="sm" onClick={() => onOpen(resource.id)}>
                Open resource
            </AppButton>
        </div>
    </article>
);

export default function TrainingLibrary() {
    const navigate = useNavigate();
    const { user } = useAuth();
    const isAdmin = canManageTraining(user);
    const [filters, setFilters] = useState({ q: '', type: '', topic: '' });
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [page, setPage] = useState(1);
    const [result, setResult] = useState({ data: [], pagination: { page: 1, perPage: 12, total: 0, pages: 1 } });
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
            perPage: 12,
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

    const activeFilterCount = useMemo(
        () => [filters.q.trim(), filters.type, filters.topic.trim()].filter(Boolean).length,
        [filters],
    );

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
            subtitle="Open approved videos, PDFs, Google Docs and Google Slides. Viewing activity is recorded for training reports."
            actions={pageActions}
        >
            <AppFilterBar
                mobileTitle={activeFilterCount ? `Filters (${activeFilterCount})` : 'Filters'}
                onReset={clearFilters}
                onApply={() => setPage(1)}
                actions={activeFilterCount ? (
                    <AppButton variant="text" size="sm" onClick={clearFilters}>Clear filters</AppButton>
                ) : null}
            >
                <AppInput
                    label="SEARCH"
                    value={filters.q}
                    onChange={(q) => setFilters((current) => ({ ...current, q }))}
                    placeholder="Search title or topic"
                />
                <AppDropdown
                    label="TYPE"
                    value={filters.type}
                    onChange={(type) => setFilters((current) => ({ ...current, type }))}
                    options={TYPE_OPTIONS}
                    searchable={false}
                    allowClear={false}
                />
                <AppInput
                    label="TOPIC"
                    value={filters.topic}
                    onChange={(topic) => setFilters((current) => ({ ...current, topic }))}
                    placeholder="Filter by topic"
                />
            </AppFilterBar>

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
                    <ResponsiveGrid mobile={1} tablet={2} desktop={3} className="training-resource-grid">
                        {result.data.map((resource) => (
                            <ResourceCard
                                key={resource.id}
                                resource={resource}
                                onOpen={(resourceId) => navigate(`/training/${resourceId}`)}
                            />
                        ))}
                    </ResponsiveGrid>
                )}
            </AsyncContentRegion>

            {!error && result.pagination.total > 0 && (
                <AppPagination
                    currentPage={result.pagination.page || page}
                    totalPages={result.pagination.pages}
                    totalItems={result.pagination.total}
                    pageSize={result.pagination.perPage}
                    onPageChange={setPage}
                    showRowsPerPage={false}
                />
            )}
        </PageContainer>
    );
}
