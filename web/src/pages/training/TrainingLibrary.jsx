import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { trainingApi } from '../../api/training.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canManageTraining } from '../../utils/permissions.js';
import { PageHeader, Surface, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { formatDuration, normalizeResource, typeLabel } from './trainingPageUtils.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { trainingLibraryFilters, trainingLibraryPage, trainingLibraryParams, clearTrainingSearch } from './trainingLibraryModel.js';

const TYPE_OPTIONS = [
    { value: '', label: 'All types' },
    { value: 'video', label: 'Video' },
    { value: 'pdf', label: 'PDF' },
    { value: 'document', label: 'Document' },
];

export default function TrainingLibrary() {
    const { user } = useAuth();
    const actorKey = JSON.stringify([user?.account_type, user?.id, user?.role, user?.branch_ids || []]);
    return <TrainingCatalogue key={actorKey} actorKey={actorKey} user={user} />;
}

function TrainingCatalogue({ actorKey, user }) {
    const navigate = useNavigate();
    const location = useLocation();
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
    const setPage = (nextPage) => commit(filters, nextPage);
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

    const clearFilters = () => {
        setDraft({ q: '', type: '', topic: '' });
        commit({ q: '', type: '', topic: '' });
    };

    const openResource = (resource) => {
        navigate(`/training/${resource.id}`, {
            state: { trainingReturnTo: { pathname: location.pathname, search: location.search, hash: location.hash } },
        });
    };

    const items = (result?.data || []).map((resource) => ({
        id: resource.id,
        title: resource.title || 'Untitled resource',
        meta: [typeLabel(resource.type), resource.topic || 'General'].filter(Boolean).join(' · '),
        figure: resource.type === 'video' && resource.durationSeconds > 0
            ? formatDuration(resource.durationSeconds)
            : null,
        facts: [
            { k: 'Type', v: typeLabel(resource.type) },
            { k: 'Topic', v: resource.topic || 'General' },
            ...(resource.description ? [{ k: 'Description', v: resource.description }] : []),
            ...(resource.type === 'video' && resource.durationSeconds > 0
                ? [{ k: 'Duration', v: formatDuration(resource.durationSeconds) }]
                : []),
        ],
        actions: <Button label="Open" size="sm" onClick={() => openResource(resource)} />,
    }));

    return (
        <Surface className="training-library" themeControl={false}>
            <PageHeader
                title="Training & Resources"
                subtitle="Browse approved training videos and documents. Viewing activity is recorded."
                primary={isAdmin ? <Button label="Manage resources" onClick={() => navigate('/training/manage')} /> : null}
                secondary={isAdmin ? <Button label="View reports" variant="ghost" onClick={() => navigate('/training/reports')} /> : null}
            />
            <Tools
                ariaLabel="Training resource filters"
                search={draft.q}
                searchLabel="Search"
                searchPlaceholder="Search resources"
                onSearch={(q) => {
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
                        onChange: (type) => setDraft((current) => ({ ...current, type })),
                    },
                    {
                        type: 'text',
                        key: 'topic',
                        label: 'Topic',
                        value: draft.topic,
                        onChange: (topic) => setDraft((current) => ({ ...current, topic })),
                        maxLength: 100,
                        help: 'Matches the complete topic name.',
                        placeholder: 'Filter by topic',
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply filters" onClick={apply} />
                        <Button label="Refresh" variant="ghost" disabled={loading} onClick={() => query.refetch()} />
                        {activeFilterCount ? <Button label="Clear filters" variant="ghost" onClick={clearFilters} /> : null}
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
                    action={<Button label="Retry resources" variant="ghost" onClick={() => query.refetch()} />}
                />
            ) : null}

            {error ? (
                <Banner
                    tone="danger"
                    title="Could not load resources"
                    body={String(error.message || error || 'Could not load training resources. Try again.')}
                    action={<Button label="Try again" variant="ghost" onClick={() => query.refetch()} />}
                />
            ) : loading && !result ? (
                <SkeletonRows count={6} />
            ) : !result || result.data.length === 0 ? (
                <EmptyState
                    title={activeFilterCount ? 'No matching resources' : 'No resources published yet'}
                    body={activeFilterCount
                        ? 'Try a shorter search or clear the current filters.'
                        : 'Published training videos and documents will appear here.'}
                    action={activeFilterCount
                        ? <Button label="Clear filters" variant="ghost" onClick={clearFilters} />
                        : (isAdmin ? <Button label="Manage resources" onClick={() => navigate('/training/manage')} /> : null)}
                />
            ) : (
                <>
                    <RecordList items={items} empty="No resources published yet" />
                    <Pager
                        page={result.pagination.page || page}
                        pages={result.pagination.pages || 0}
                        records={result.pagination.total || 0}
                        recordLabel="Records"
                        onGo={setPage}
                    />
                </>
            )}
        </Surface>
    );
}
