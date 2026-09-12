/* Customer 360 ↔ general calling bridge.
 *
 * A derived suggestion is not a task. Logging one turns it into a real,
 * versioned crm.call_tasks row first, then opens the shared editor — so what
 * the operator saves is always attached to a persisted record.
 *
 * Reasons that already own a register (occasion, kitty collection, scheduled
 * scheme callback) are never materialised here; those rows keep linking into
 * Celebrations and Scheme Calling.
 */

import { useCallback, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { crmCallingApi, callingError } from '../../../api/crmCalling.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { AppButton, AppDataTable, SectionCard } from '../../../components/shared/index.js';
import { useClientPager } from '../../../components/shared/useClientPager.js';
import { prettyDate } from '../../../utils/numberFormat.js';
import { CallEditor, REASON_LABELS } from './CallEditor.jsx';

const date = (value) => (value ? prettyDate(value) : 'Not set');
const OUTCOME_LABELS = {
    connected: 'Connected', no_answer: 'No answer', busy: 'Busy',
    wrong_number: 'Wrong number', declined: 'Declined', contact_stopped: 'Contact stopped',
};
const STATUS_LABELS = {
    open: 'Open', follow_up_scheduled: 'Follow-up scheduled',
    completed: 'Completed', suppressed: 'Suppressed',
};

/**
 * Owns the calling side of one customer profile.
 * Returns the editor element so the page renders it exactly once.
 */
export function useCustomerCallLog(customerKey) {
    const [editing, setEditing] = useState(null);
    const [preparing, setPreparing] = useState(null);

    const query = useApiQuery(
        ['crm', 'calling', 'customer', customerKey],
        () => crmCallingApi.customerRecords(customerKey),
        { enabled: Boolean(customerKey) },
    );

    const tasks = useMemo(() => query.data?.tasks || [], [query.data]);
    const openTasks = useMemo(
        () => tasks.filter((task) => ['open', 'follow_up_scheduled'].includes(task.status)),
        [tasks],
    );

    /* Suppression is enforced server-side; this only avoids a pointless round
       trip and tells the operator why the button is not offered. */
    const suppressed = Boolean(query.data?.preferences?.contact_stopped
        || query.data?.preferences?.do_not_call || query.data?.preferences?.wrong_number);

    const openEditorFor = useCallback((task) => setEditing(task), []);

    const logSuggestion = useCallback(async (suggestion) => {
        if (!customerKey || preparing) return;
        setPreparing(suggestion.key);
        try {
            const result = await crmCallingApi.materialise(customerKey, { suggestions: [suggestion] });
            const created = result.created?.[0];
            if (created) {
                await query.refetch();
                setEditing(created);
                return;
            }
            const skip = result.skipped?.[0];
            if (skip?.code === 'already_tracked' && skip.task_id) {
                const refreshed = await query.refetch();
                const existing = (refreshed.data?.tasks || []).find((task) => String(task.id) === String(skip.task_id));
                if (existing) { setEditing(existing); return; }
            }
            toast.error(skip?.code === 'contact_suppressed'
                ? 'This customer has asked not to be called.'
                : skip?.code === 'owned_by_source_register'
                    ? 'This reason is recorded in its own calling register.'
                    : 'This suggestion could not be turned into a call task.');
        } catch (error) {
            toast.error(callingError(error).message);
        } finally {
            setPreparing(null);
        }
    }, [customerKey, preparing, query]);

    const onSaved = useCallback((result, { reload } = {}) => {
        if (reload) { query.refetch(); setEditing(null); return; }
        toast.success(result?.replayed ? 'This call was already saved.' : 'Call recorded.');
        query.refetch();
    }, [query]);

    const editor = (
        <CallEditor
            open={Boolean(editing)}
            task={editing}
            reasons={openTasks}
            customerLabel={customerKey}
            onClose={() => setEditing(null)}
            onSaved={onSaved}
            hasNext={false}
        />
    );

    return { query, tasks, openTasks, suppressed, logSuggestion, preparing, openEditorFor, editor };
}

/** Persisted general-calling tasks and the conversations against them. */
export function CustomerCallRecords({ log }) {
    const { query, tasks, openEditorFor, suppressed } = log;
    const events = query.data?.events || [];
    const taskPager = useClientPager(tasks);
    const eventPager = useClientPager(events);
    const unavailable = Boolean(query.error);

    return (
        <SectionCard
            id="customer360-call-records"
            title="Recorded Calls"
            sub={unavailable ? 'Call records unavailable'
                : `${tasks.length} task(s) · ${events.length} conversation(s)`}
            defaultOpen={tasks.length > 0 || events.length > 0}
        >
            {suppressed && (
                <p className="customer360-note">
                    Contact is stopped for this customer. Remaining follow-ups stay suppressed until a manager reopens them.
                </p>
            )}
            <p className="customer360-note">
                A payment promise is what the customer said on the call. It is never a receipt or a collected amount.
            </p>

            <AppDataTable
                caption="General calling tasks"
                rows={taskPager.pageRows}
                getRowId={(row) => row.id}
                loading={query.loading}
                refreshing={query.isFetching && !query.loading}
                error={query.error}
                onRetry={query.refetch}
                columns={[
                    {
                        key: 'reason',
                        header: 'Reason',
                        render: (row) => <strong>{row.reason_label || REASON_LABELS[row.reason_code] || row.reason_code}</strong>,
                    },
                    { key: 'due_date', header: 'Due', render: (row) => date(row.due_date) },
                    { key: 'status', header: 'Status', render: (row) => STATUS_LABELS[row.status] || row.status },
                    { key: 'owner', header: 'Owner', render: (row) => row.assigned_rso_name || 'Not assigned' },
                    {
                        key: 'action',
                        header: 'Action',
                        render: (row) => (['completed', 'suppressed'].includes(row.status)
                            ? <span className="customer360-call-pending">Closed · read-only</span>
                            : <AppButton variant="secondary" size="sm" onClick={() => openEditorFor(row)}>Record call</AppButton>),
                    },
                ]}
                mobileCard={(row) => ({
                    title: row.reason_label || REASON_LABELS[row.reason_code] || row.reason_code,
                    meta: `${STATUS_LABELS[row.status] || row.status} · due ${date(row.due_date)}`,
                    fields: [{ key: 'owner', label: 'Owner', value: row.assigned_rso_name || 'Not assigned' }],
                    actions: ['completed', 'suppressed'].includes(row.status)
                        ? null
                        : <AppButton variant="secondary" size="sm" onClick={() => openEditorFor(row)}>Record call</AppButton>,
                })}
                emptyTitle="No general call tasks yet"
                emptyMessage="Logging a suggested call creates a task here. Kitty and occasion calls stay in their own registers."
                pagination={{
                    page: taskPager.page,
                    pageCount: tasks.length ? taskPager.pages : 0,
                    totalRecords: tasks.length,
                    onChange: taskPager.setPage,
                    ariaLabel: 'Calling tasks pagination',
                }}
            />

            <AppDataTable
                caption="General calling conversations"
                rows={eventPager.pageRows}
                getRowId={(row) => row.id}
                loading={query.loading}
                refreshing={query.isFetching && !query.loading}
                error={query.error}
                onRetry={query.refetch}
                columns={[
                    {
                        key: 'occurred_at',
                        header: 'When',
                        render: (row) => (row.occurred_at
                            ? new Date(row.occurred_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                            : 'Not recorded'),
                    },
                    {
                        key: 'reason',
                        header: 'Reason',
                        render: (row) => row.reason_label || REASON_LABELS[row.reason_code] || row.reason_code,
                    },
                    {
                        key: 'outcome',
                        header: 'Outcome',
                        render: (row) => (
                            <span>
                                {OUTCOME_LABELS[row.outcome] || row.outcome}
                                {!row.successful_contact && <small> · not a contact</small>}
                            </span>
                        ),
                    },
                    { key: 'remark', header: 'Remark', render: (row) => row.remark || 'No remark' },
                    { key: 'actor_name', header: 'Updated by', render: (row) => row.actor_name || 'Not recorded' },
                ]}
                renderExpandedRow={(row) => (
                    <dl className="customer360-call-event">
                        <div><dt>Status set</dt><dd>{STATUS_LABELS[row.target_status] || row.target_status}</dd></div>
                        <div>
                            <dt>Callback</dt>
                            <dd>{row.callback_at
                                ? new Date(row.callback_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                                : 'None'}</dd>
                        </div>
                        <div>
                            <dt>Payment promise</dt>
                            <dd>{row.promise_amount
                                ? `₹${row.promise_amount} by ${date(row.promise_date)} (promise, not a receipt)`
                                : 'None'}</dd>
                        </div>
                        <div><dt>Visit intent</dt><dd>{row.visit_intent || 'None'}</dd></div>
                        <div><dt>Service note</dt><dd>{row.service_note || 'None'}</dd></div>
                        <div><dt>Reasons covered</dt><dd>{(row.covered_task_ids || []).length}</dd></div>
                    </dl>
                )}
                expandLabel="call details"
                mobileCard={(row) => ({
                    title: OUTCOME_LABELS[row.outcome] || row.outcome,
                    meta: row.occurred_at
                        ? new Date(row.occurred_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                        : 'Not recorded',
                    fields: [
                        { key: 'reason', label: 'Reason', value: row.reason_label || REASON_LABELS[row.reason_code] || row.reason_code },
                        { key: 'remark', label: 'Remark', value: row.remark || 'No remark' },
                        { key: 'by', label: 'Updated by', value: row.actor_name || 'Not recorded' },
                    ],
                })}
                emptyTitle="No conversations recorded yet"
                emptyMessage="Saved calls appear here with their outcome, remark and follow-up."
                pagination={{
                    page: eventPager.page,
                    pageCount: events.length ? eventPager.pages : 0,
                    totalRecords: events.length,
                    onChange: eventPager.setPage,
                    ariaLabel: 'Call conversations pagination',
                }}
            />
        </SectionCard>
    );
}

export default CustomerCallRecords;
