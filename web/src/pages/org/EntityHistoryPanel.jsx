import { useState } from 'react';
import { orgApi } from '../../api/org.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { AppDataTable, MobileDataCard, SectionCard } from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    NOT_AVAILABLE, historyActorAccount, historyActorName, historyActorRole, historyChangedFields,
    historyEntityId, historyReason, historyScopeText, historySource, historySummary, historyValueText,
    historyWhen, maySeeEntityHistory,
} from './entityHistoryModel.js';
import '../../styles/org-pages.css';

/* "Change history" — one master-data record's trail (owner decision OB-28,
 * OWNER_DECISIONS_2026-09-14.md thirteenth batch, ref CLEANUP-R3-G3-FU3).
 *
 * Reads GET /api/org/history (backend/src/services/entityChange.service.js
 * over audit.entity_change_events), newest first, fixed 15 per page. It is a
 * read-only panel: it never writes, and it is mounted on the Organisation
 * screens (inside each record's drawer, where the record it describes is) and
 * on the Target editor screens (under the editor, on that month's scheme).
 *
 * Role scope. The endpoint is admin-only because a stored state can hold
 * customer dates, and the 'admin' entity type is super-admin only. The panel
 * repeats BOTH checks itself, so mounting it can only ever NARROW a screen's
 * audience, never widen it — every screen it sits on is already
 * super_admin/admin (PRIV_ROLES, TARGET_SET_ROLES) or super_admin
 * (SUPER_ADMIN_ONLY, the Admins directory).
 *
 * Nothing is prettified: the action, the stored field keys and the actor's
 * ROLE STRING are printed exactly as the audit table holds them (role strings
 * feed incentive payout maths and must never be renamed). An actor the event
 * did not record reads "Not available" — never blank, never a zero.
 *
 * One audited id can hold several editable records: a month's scheme id
 * carries the RSO incentive AND each staff class, and its target_scheme trail
 * carries showroom targets, RSO targets, lock, copy and delete. That is how
 * the writer stores them, so the trail legitimately mixes them and every row
 * NAMES its record from the identity keys the writer stored (historyScopeText)
 * — on the row, on the phone card and in the expanded detail. A Target screen
 * therefore labels the trail as the month's scheme, not as the one tab that
 * happens to be open.
 *
 * With no record yet (an unsaved form, or a month with no scheme) the panel
 * renders nothing: an empty trail would read as "nobody ever changed this",
 * which is not the same thing.
 *
 * The section starts CLOSED and does not load until it is opened. A record
 * drawer is opened to edit a record, not to read its past, and this endpoint
 * is the one place customer dates can surface — so the trail is fetched when
 * an admin asks for it, never on every drawer open.
 */
export const EntityHistoryPanel = ({ entityType, entityId, ...rest }) => {
    const { user } = useAuth();
    if (!maySeeEntityHistory(user, entityType)) return null;
    const id = historyEntityId(entityId);
    if (id === null) return null;
    /* The key restarts paging when the panel is pointed at another record. */
    return <EntityHistory key={`${entityType}:${id}`} entityType={entityType} entityId={id} {...rest} />;
};

/* "What changed", with the record it was changed on named above it whenever
   the writer stored identity keys (period_month / part / staff_class /
   branch_ids / rso_keys). Without it, a store_manager incentive edit, a
   floor_manager one and an RSO one are three identical "slabs" rows in the
   same trail — the panel would be attributing another record's change to the
   record on screen. */
const scopedSummary = (row) => {
    const scope = historyScopeText(row);
    if (!scope) return historySummary(row);
    return (
        <span className="org-history-change">
            <span className="org-history-scope">{scope}</span>
            <span>{historySummary(row)}</span>
        </span>
    );
};

function EntityHistory({ entityType, entityId, id: domId, title = 'Change history', sub = 'Newest first · India time', recordLabel = 'this record', defaultOpen = false }) {
    const [open, setOpen] = useState(defaultOpen);
    const [page, setPage] = useState(1);
    const [expanded, setExpanded] = useState(new Set());
    /* `enabled: open` is the whole point of the closed default: a shut section
       issues no request at all, so opening a record drawer never reads an
       audit trail nobody asked for.

       staleTime 0 / refetchOnMount 'always' override the app-wide 60-second
       cache (api/queryClient.js) for this one query. Every other screen may
       serve a minute-old copy; a change trail may not. Nothing invalidates
       ['org','history'] when a record is saved — the save mutations invalidate
       their own lists — so without this, saving a showroom and reopening its
       history inside a minute would show the trail WITHOUT the change just
       made, and a trail missing its newest row looks exactly like a complete
       one. Opening or re-opening the panel therefore always re-reads it. */
    const historyQ = useApiQuery(
        ['org', 'history', entityType, entityId, page],
        () => orgApi.entityHistory({ entityType, entityId, page }),
        { enabled: open, placeholderData: (previous) => previous, staleTime: 0, refetchOnMount: 'always' },
    );
    const rows = historyQ.data?.data || [];
    const pagination = historyQ.data?.pagination;
    const sectionId = domId || `org-history-${entityType}-${entityId}`;
    const who = (row) => (
        <span className="org-history-actor">
            <strong>{historyActorName(row)}</strong>
            {/* The role EXACTLY as stored — never renamed, never re-cased. */}
            <span>{historyActorRole(row)}</span>
        </span>
    );
    return (
        <SectionCard id={sectionId} title={title} sub={sub} open={open} onOpenChange={setOpen}>
            {open ? <AppDataTable
                className="org-history-table"
                caption={`Change history of ${recordLabel}`}
                rows={rows}
                loading={historyQ.loading && !historyQ.error}
                refreshing={historyQ.isFetching && Boolean(historyQ.data)}
                error={historyQ.error}
                onRetry={historyQ.refetch}
                getRowId={(row) => row.id}
                columns={[
                    { key: 'created_at', label: 'When', render: (row) => historyWhen(row) },
                    /* The stored action word: create, update, delete, deactivate, lock, unlock, copy, finalize. */
                    { key: 'action', label: 'Change', render: (row) => row.action || NOT_AVAILABLE },
                    { key: 'actor', label: 'Who', render: who },
                    /* The change, and — where one audited id holds several
                       records (a month's scheme holds the RSO scheme and each
                       staff class) — WHICH of them this row is. */
                    { key: 'fields', label: 'What changed', render: (row) => scopedSummary(row) },
                    { key: 'reason', label: 'Reason', render: (row) => historyReason(row) },
                ]}
                mobileCard={(row) => (
                    <MobileDataCard
                        title={historyWhen(row)}
                        meta={row.action || NOT_AVAILABLE}
                        fields={[
                            { label: 'Who', value: historyActorName(row) },
                            { label: 'Role', value: historyActorRole(row) },
                            ...(historyScopeText(row) ? [{ label: 'Record', value: historyScopeText(row) }] : []),
                            { label: 'What changed', value: historySummary(row) },
                            { label: 'Reason', value: historyReason(row) },
                        ]}
                    />
                )}
                expanded={expanded}
                onExpandedChange={setExpanded}
                expandLabel={(row) => `change of ${historyWhen(row)}`}
                renderExpandedRow={(row) => {
                    const changes = historyChangedFields(row);
                    const scope = historyScopeText(row);
                    return (
                        <dl className="org-history-details">
                            {/* Which record inside this entity the change was
                                made to, under the keys the writer stored. */}
                            {scope && <div><dt>Record</dt><dd>{scope}</dd></div>}
                            {changes.map((change) => (
                                <div key={change.field}>
                                    {/* The stored field key, not a re-worded label. */}
                                    <dt>{change.field}</dt>
                                    <dd>
                                        <span className="org-history-before">{historyValueText(change.before)}</span>
                                        <span aria-hidden>→</span>
                                        <span className="sr-only">changed to</span>
                                        <span className="org-history-after">{historyValueText(change.after)}</span>
                                    </dd>
                                </div>
                            ))}
                            {!changes.length && (
                                <div><dt>Changed fields</dt><dd>{NOT_AVAILABLE}</dd></div>
                            )}
                            <div><dt>Account</dt><dd>{historyActorAccount(row)}</dd></div>
                            <div><dt>Source</dt><dd>{historySource(row)}</dd></div>
                        </dl>
                    );
                }}
                emptyTitle="No recorded changes"
                emptyMessage={`Every create, edit, deactivation and delete of ${recordLabel} is recorded here with who made it and when.`}
                pagination={{
                    page: pagination?.page || page,
                    pageCount: pagination?.pages ?? 0,
                    totalRecords: pagination?.total ?? 0,
                    onChange: (next) => setPage(Number(next) > 0 ? Number(next) : 1),
                    loading: historyQ.isFetching,
                }}
            /> : null}
        </SectionCard>
    );
}

export default EntityHistoryPanel;

/* The fixed page size this panel and the endpoint agree on (U166). Exported
   so a caller never restates 15. */
export const ENTITY_HISTORY_PAGE_SIZE = PAGINATION_PAGE_SIZE;
