/* General CRM calling queue.
 *
 * One list for every calling reason that does not already own a register.
 * Kitty/scheme lifecycle calls stay in Scheme Calling and occasion wishes stay
 * in Celebrations — those rows link out instead of being duplicated here.
 *
 * Scope is server-side: a showroom user sees their showroom, an RSO sees the
 * tasks assigned to them. Nothing on this page widens that.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { crmCallingApi } from '../../api/crmCalling.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import {
    AppButton, AppDataTable, AppDropdown, AppFilterBar, AppInput,
    KpiCard, PageContainer, ResponsiveGrid,
} from '../../components/shared/index.js';
import { CallEditor, REASON_LABELS } from './components/CallEditor.jsx';
import '../../styles/crm-pages.css';
import './CrmCalling.css';

const STATE_OPTIONS = [
    { value: 'all', label: 'All open work' },
    { value: 'overdue', label: 'Overdue' },
    { value: 'due', label: 'Due today' },
    { value: 'upcoming', label: 'Upcoming' },
];
const STATUS_OPTIONS = [
    { value: 'open', label: 'Open' },
    { value: 'follow_up_scheduled', label: 'Follow-up scheduled' },
    { value: 'completed', label: 'Completed' },
    { value: 'suppressed', label: 'Suppressed' },
];
const STATE_LABEL = { overdue: 'Overdue', due: 'Due today', upcoming: 'Upcoming', closed: 'Closed' };
const EMPTY_FILTERS = {
    state: 'all', branchIds: [], reasons: [], statuses: [], from: '', to: '', q: '',
};

const prettyDate = (value) => {
    if (!value) return 'Not set';
    const parsed = new Date(`${value}T12:00:00`);
    return Number.isFinite(parsed.getTime())
        ? parsed.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
        : value;
};

export default function CrmCalling() {
    const [searchParams, setSearchParams] = useSearchParams();
    const [draft, setDraft] = useState(EMPTY_FILTERS);
    const [applied, setApplied] = useState(EMPTY_FILTERS);
    const [page, setPage] = useState(1);
    const [editing, setEditing] = useState(null);
    const searchRef = useRef(null);

    usePageHeaderSet({
        label: 'CRM',
        title: 'Calling Queue',
        tag: 'Thank-you, follow-up, maturity and callback work across showrooms.',
    });

    /* A deep link from Customer 360 lands straight on that customer's work. */
    const customerKey = searchParams.get('customerKey') || '';

    const queryFilters = useMemo(() => ({
        page,
        state: applied.state === 'all' ? '' : applied.state,
        branchIds: applied.branchIds,
        reasons: applied.reasons,
        statuses: applied.statuses,
        from: applied.from,
        to: applied.to,
        q: applied.q,
        customerKey,
    }), [applied, page, customerKey]);

    const optionsQ = useApiQuery(['crm', 'calling', 'options'], () => crmCallingApi.filterOptions());
    const queueQ = useApiQuery(['crm', 'calling', 'queue', queryFilters], () => crmCallingApi.queue(queryFilters));
    const summaryQ = useApiQuery(
        ['crm', 'calling', 'summary', { branchIds: applied.branchIds }],
        () => crmCallingApi.summary({ branchIds: applied.branchIds }),
    );

    const rows = queueQ.data?.rows || [];
    const pagination = queueQ.data?.pagination;
    const forbidden = queueQ.error && /access|permission/i.test(queueQ.error);

    const branchOptions = useMemo(() => (optionsQ.data?.branches || []).map((branch) => ({
        value: String(branch.id),
        label: `${branch.code} · ${branch.name}${branch.active_since ? '' : ' (not trading yet)'}`,
    })), [optionsQ.data]);
    const reasonOptions = useMemo(() => (optionsQ.data?.reasons || [])
        .filter((reason) => !reason.source_owned)
        .map((reason) => ({ value: reason.code, label: REASON_LABELS[reason.code] || reason.code })),
    [optionsQ.data]);

    const apply = useCallback(() => { setApplied(draft); setPage(1); }, [draft]);
    const reset = useCallback(() => {
        setDraft(EMPTY_FILTERS);
        setApplied(EMPTY_FILTERS);
        setPage(1);
        if (customerKey) { searchParams.delete('customerKey'); setSearchParams(searchParams, { replace: true }); }
    }, [customerKey, searchParams, setSearchParams]);

    const activeFilters = useMemo(() => {
        const chips = [];
        if (applied.state !== 'all') chips.push({ key: 'state', label: STATE_OPTIONS.find((o) => o.value === applied.state)?.label });
        if (applied.branchIds.length) chips.push({ key: 'branch', label: `${applied.branchIds.length} showroom(s)` });
        if (applied.reasons.length) chips.push({ key: 'reason', label: `${applied.reasons.length} reason(s)` });
        if (applied.statuses.length) chips.push({ key: 'status', label: `${applied.statuses.length} status(es)` });
        if (applied.from || applied.to) chips.push({ key: 'dates', label: `${applied.from || 'Any'} → ${applied.to || 'Any'}` });
        if (applied.q) chips.push({ key: 'q', label: `Search: ${applied.q}` });
        if (customerKey) chips.push({ key: 'customer', label: `Customer ${customerKey}` });
        return chips;
    }, [applied, customerKey]);

    /* A reload after a save must not leave the drawer showing a stale row. */
    const refreshAll = useCallback(() => {
        queueQ.refetch();
        summaryQ.refetch();
    }, [queueQ, summaryQ]);

    useEffect(() => {
        if (!editing) return;
        const fresh = rows.find((row) => String(row.id) === String(editing.id));
        if (fresh && fresh.version !== editing.version) setEditing(fresh);
    }, [rows, editing]);

    const onSaved = useCallback((result, { reload } = {}) => {
        if (reload) { refreshAll(); setEditing(null); return; }
        if (result?.replayed) toast.success('This call was already saved.');
        else toast.success('Call recorded.');
        if (result?.suppressed_task_ids?.length > 1) {
            toast('Remaining follow-ups for this customer were suppressed.', { icon: '🔕' });
        }
        refreshAll();
    }, [refreshAll]);

    const openNext = useCallback(() => {
        const index = rows.findIndex((row) => String(row.id) === String(editing?.id));
        const next = rows.slice(index + 1).find((row) => ['open', 'follow_up_scheduled'].includes(row.status));
        setEditing(next || null);
    }, [rows, editing]);

    const customerReasons = useMemo(
        () => (editing ? rows.filter((row) => row.customer_key === editing.customer_key) : []),
        [rows, editing],
    );

    const columns = [
        {
            key: 'customer',
            header: 'Customer',
            render: (row) => (
                <div className="crm-calling__cell">
                    <strong>{row.customer_name || 'Name not recorded'}</strong>
                    <small>
                        ID {row.customer_id} · {row.branch_code || 'Showroom not recorded'}
                    </small>
                </div>
            ),
        },
        {
            key: 'reason',
            header: 'Reason',
            render: (row) => (
                <div className="crm-calling__cell">
                    <strong>{row.reason_label || REASON_LABELS[row.reason_code] || row.reason_code}</strong>
                    {row.context?.summary && <small>{row.context.summary}</small>}
                </div>
            ),
        },
        {
            key: 'due_date',
            header: 'Due',
            render: (row) => (
                <div className="crm-calling__cell">
                    <strong>{prettyDate(row.due_date)}</strong>
                    <small className={`crm-calling__state is-${row.state}`}>{STATE_LABEL[row.state] || row.state}</small>
                </div>
            ),
        },
        {
            key: 'status',
            header: 'Status',
            render: (row) => (
                <span className={`crm-calling__status is-${row.status}`}>
                    {STATUS_OPTIONS.find((option) => option.value === row.status)?.label || row.status}
                </span>
            ),
        },
        {
            key: 'assigned',
            header: 'Owner',
            render: (row) => row.assigned_rso_name || row.customer_rso_name || 'Not assigned',
        },
        {
            key: 'contact',
            header: 'Contact',
            render: (row) => {
                if (row.contact_stopped || row.do_not_call) return <span className="crm-calling__flag">Contact stopped</span>;
                if (row.wrong_number) return <span className="crm-calling__flag">Wrong number</span>;
                if (row.cooldown_until) return <span className="crm-calling__flag is-soft">Cooldown to {prettyDate(row.cooldown_until)}</span>;
                return row.customer_mobile || 'Not recorded';
            },
        },
    ];

    const rowActions = (row) => {
        const closed = ['completed', 'suppressed'].includes(row.status);
        const blocked = row.contact_stopped || row.do_not_call || row.wrong_number;
        if (closed) return <span className="crm-calling__readonly">Closed · read-only</span>;
        if (blocked) return <span className="crm-calling__readonly">Contact suppressed</span>;
        return (
            <AppButton variant="secondary" size="sm" onClick={() => setEditing(row)}>
                Record call
            </AppButton>
        );
    };

    return (
        <PageContainer className="crx crm-calling">
            <ResponsiveGrid mobile={2} tablet={4} desktop={4}>
                {/* An unavailable summary shows an em dash, never a zero. */}
                <KpiCard accent="neutral" label="Overdue" value={summaryQ.data ? summaryQ.data.overdue : '—'}
                    sub={summaryQ.error ? 'Summary unavailable' : 'Past their due date'} />
                <KpiCard accent="neutral" label="Due today" value={summaryQ.data ? summaryQ.data.due_today : '—'}
                    sub={summaryQ.data ? `As of ${prettyDate(summaryQ.data.as_of)}` : 'Loading'} />
                <KpiCard accent="neutral" label="Upcoming" value={summaryQ.data ? summaryQ.data.upcoming : '—'}
                    sub="Scheduled ahead" />
                <KpiCard accent="neutral" label="Follow-ups booked" value={summaryQ.data ? summaryQ.data.follow_ups : '—'}
                    sub="Customer agreed a callback" />
            </ResponsiveGrid>

            <AppFilterBar
                onApply={apply}
                onReset={reset}
                activeFilters={activeFilters}
                mobileTitle="Calling filters"
                shortcutFocusRef={searchRef}
                actions={<AppButton variant="ghost" size="sm" onClick={refreshAll} disabled={queueQ.isFetching}>Refresh</AppButton>}
            >
                <AppInput
                    ref={searchRef}
                    label="Search"
                    value={draft.q}
                    onChange={(value) => setDraft((previous) => ({ ...previous, q: value }))}
                    placeholder="Customer ID or name"
                    suffix={draft.q ? (
                        <AppButton variant="ghost" size="sm" aria-label="Clear search"
                            onClick={() => setDraft((previous) => ({ ...previous, q: '' }))}>Clear</AppButton>
                    ) : undefined}
                />
                <AppDropdown label="Queue" searchable={false} value={draft.state} allowClear={false}
                    options={STATE_OPTIONS}
                    onChange={(value) => setDraft((previous) => ({ ...previous, state: value }))} />
                <AppDropdown label="Showrooms" multiple value={draft.branchIds} options={branchOptions}
                    loading={optionsQ.loading} placeholder="All showrooms in your access"
                    onChange={(value) => setDraft((previous) => ({ ...previous, branchIds: value }))} />
                <AppDropdown label="Reasons" multiple value={draft.reasons} options={reasonOptions}
                    loading={optionsQ.loading} placeholder="All reasons"
                    onChange={(value) => setDraft((previous) => ({ ...previous, reasons: value }))} />
                <AppDropdown label="Status" multiple value={draft.statuses} options={STATUS_OPTIONS}
                    placeholder="Open work only"
                    onChange={(value) => setDraft((previous) => ({ ...previous, statuses: value }))} />
                <AppInput label="Due from" type="date" value={draft.from}
                    onChange={(value) => setDraft((previous) => ({ ...previous, from: value }))} />
                <AppInput label="Due to" type="date" value={draft.to}
                    onChange={(value) => setDraft((previous) => ({ ...previous, to: value }))} />
            </AppFilterBar>

            {optionsQ.error && (
                <p className="crm-calling__notice" role="status">
                    Showroom and reason filters could not be loaded. The queue below is still scoped to your access.
                </p>
            )}
            {queueQ.backgroundError && (
                <p className="crm-calling__notice is-stale" role="status">
                    Refresh failed. Showing the last loaded queue. {queueQ.backgroundError}
                </p>
            )}

            <AppDataTable
                caption="CRM calling queue"
                className="crm-calling__table"
                columns={columns}
                rows={rows}
                getRowId={(row) => row.id}
                loading={queueQ.loading}
                refreshing={queueQ.isFetching && !queueQ.loading}
                error={forbidden
                    ? 'You do not have access to this calling queue. Ask the owner if you need it.'
                    : queueQ.error}
                onRetry={forbidden ? undefined : queueQ.refetch}
                actions={rowActions}
                emptyTitle={activeFilters.length ? 'No calls match these filters' : 'No calls are due'}
                emptyMessage={activeFilters.length
                    ? 'Change or reset the filters to see other calling work.'
                    : 'Calling work appears here as source records qualify. An empty queue is not a claim that no customer needs a call — it reflects the records available.'}
                emptyAction={activeFilters.length
                    ? <AppButton variant="secondary" size="sm" onClick={reset}>Reset filters</AppButton>
                    : undefined}
                mobileCard={(row) => ({
                    title: row.customer_name || `Customer ${row.customer_id}`,
                    meta: `${row.reason_label || REASON_LABELS[row.reason_code] || row.reason_code} · ${STATE_LABEL[row.state] || row.state}`,
                    fields: [
                        { key: 'id', label: 'Customer', value: `${row.customer_id} · ${row.branch_code || '—'}` },
                        { key: 'due', label: 'Due', value: prettyDate(row.due_date) },
                        { key: 'owner', label: 'Owner', value: row.assigned_rso_name || 'Not assigned' },
                        { key: 'contact', label: 'Contact', value: row.customer_mobile || 'Not recorded' },
                    ],
                })}
                pagination={pagination ? {
                    page: pagination.page,
                    pageCount: pagination.total ? pagination.pages : 0,
                    totalRecords: pagination.total,
                    onChange: setPage,
                    ariaLabel: 'Calling queue pagination',
                } : undefined}
            />

            <CallEditor
                open={Boolean(editing)}
                task={editing}
                reasons={customerReasons}
                customerLabel={editing ? `${editing.customer_name || 'Customer'} · ${editing.customer_id}` : ''}
                onClose={() => setEditing(null)}
                onSaved={onSaved}
                onNext={openNext}
                hasNext={rows.some((row) => String(row.id) !== String(editing?.id)
                    && ['open', 'follow_up_scheduled'].includes(row.status))}
            />
        </PageContainer>
    );
}
