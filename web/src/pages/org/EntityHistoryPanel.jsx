import { useMemo, useState } from 'react';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    NOT_AVAILABLE, historyAction, historyActorAccount, historyActorName, historyActorRole, historyChanges,
    historyEntityId, historyReason, historyScopeText, historySource, historySummary,
    historyWhen, maySeeEntityHistory,
} from './entityHistoryModel.js';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows } from '../../anvatrix/Data.jsx';
import { Button } from '../../anvatrix/Button.jsx';

export const EntityHistoryPanel = ({ entityType, entityId, ...rest }) => {
    const { user } = useAuth();
    if (!maySeeEntityHistory(user, entityType)) return null;
    const id = historyEntityId(entityId);
    if (id === null) return null;
    return <EntityHistory key={`${entityType}:${id}`} entityType={entityType} entityId={id} {...rest} />;
};

const scopedSummary = (row) => {
    const scope = historyScopeText(row);
    if (!scope) return historySummary(row);
    return (
        <span className="ax-stack">
            <span className="ax-muted">{scope}</span>
            <span>{historySummary(row)}</span>
        </span>
    );
};

/* What changed inside the lists of one event (owner 9-Oct-2026), row by row,
   under the facts and at the card's full width. A fact is one narrow cell of
   a grid: there a row's before and after wrap into a ribbon, so the list's
   fact keeps its one line (the two row counts) and its rows are read here. */
const listChanges = (lists) => (
    <div className="ax-stack ax-list-fact-v" style={{ gap: 'var(--space-4)' }}>
        {lists.map(({ field, list }) => (
            <div key={field} className="ax-stack" style={{ gap: 'var(--space-3)' }} data-history-list={field}>
                <strong>What changed in {field}</strong>
                {list.rows.map((entry, index) => (
                    <div key={index} className="ax-stack">
                        <span className="ax-muted">{entry.label}</span>
                        {entry.lines.map((line, at) => <span key={at}>{line}</span>)}
                    </div>
                ))}
                {list.more ? <span className="ax-muted">{list.more}</span> : null}
            </div>
        ))}
    </div>
);

function EntityHistory({
    entityType,
    entityId,
    id: domId,
    title = 'Change history',
    sub = 'Newest first · India time',
    recordLabel = 'this record',
    defaultOpen = false,
}) {
    const [open, setOpen] = useState(defaultOpen);
    const [page, setPage] = useState(1);
    const historyQ = useApiQuery(
        ['org', 'history', entityType, entityId, page],
        () => orgApi.entityHistory({ entityType, entityId, page }),
        { enabled: open, placeholderData: (previous) => previous, staleTime: 0, refetchOnMount: 'always' },
    );
    const rows = historyQ.data?.data || [];
    const pagination = historyQ.data?.pagination;
    const sectionId = domId || `org-history-${entityType}-${entityId}`;

    /* Kept between renders: reading a page of events row by row is the one
       piece of work here that grows with the size of a month's lists. */
    const items = useMemo(() => rows.map((row) => {
        const changes = historyChanges(row);
        const lists = changes.filter((change) => change.list?.rows.length);
        const scope = historyScopeText(row);
        return {
            id: String(row.id),
            title: historyWhen(row),
            meta: historyAction(row),
            figure: historyActorName(row),
            facts: [
                { k: 'Who', v: `${historyActorName(row)} · ${historyActorRole(row)}` },
                ...(scope ? [{ k: 'Record', v: scope }] : []),
                { k: 'What changed', v: scopedSummary(row) },
                { k: 'Reason', v: historyReason(row) },
                { k: 'Account', v: historyActorAccount(row) },
                { k: 'Source', v: historySource(row) },
                ...(!changes.length
                    ? [{ k: 'Changed fields', v: NOT_AVAILABLE }]
                    : changes.map((change) => ({ k: change.field, v: change.text }))),
            ],
            detail: lists.length ? listChanges(lists) : null,
        };
    }), [historyQ.data]);

    return (
        <div id={sectionId} className="ax-section">
            <div className="ax-inline-actions" style={{ marginTop: 0, justifyContent: 'space-between' }}>
                <div>
                    <h3 className="ax-section-title" style={{ fontSize: 15 }}>{title}</h3>
                    <p className="ax-muted">{sub}</p>
                </div>
                <Button label={open ? 'Hide history' : 'Show history'} variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)} />
            </div>
            {open ? (
                <>
                    {historyQ.loading && !historyQ.error && !historyQ.data ? <SkeletonRows count={3} /> : null}
                    {historyQ.error ? (
                        <Banner tone="danger" title="Could not load change history" body={String(historyQ.error)} action={<Button label="Try again" variant="ghost" onClick={historyQ.refetch} />} />
                    ) : null}
                    {historyQ.data ? (
                        <>
                            {/* The EmptyState below is the one empty message; RecordList's own would repeat it. */}
                            {/* Named for screen readers as the whole record the trail covers
                                (e.g. "this month’s target scheme"), as the table caption did. */}
                            <div role="region" aria-label={`Change history of ${recordLabel}`}>
                                <RecordList items={items} />
                            </div>
                            {!rows.length ? (
                                <EmptyState
                                    title="No recorded changes"
                                    body={`Every create, edit, deactivation and delete of ${recordLabel} is recorded here with who made it and when.`}
                                />
                            ) : null}
                            <Pager
                                page={pagination?.page || page}
                                pages={pagination?.pages ?? 0}
                                records={pagination?.total ?? 0}
                                recordLabel="Records"
                                onGo={(next) => setPage(Number(next) > 0 ? Number(next) : 1)}
                            />
                        </>
                    ) : null}
                </>
            ) : null}
        </div>
    );
}

export default EntityHistoryPanel;
export const ENTITY_HISTORY_PAGE_SIZE = PAGINATION_PAGE_SIZE;
