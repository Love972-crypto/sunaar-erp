import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';

import { schemeCallingApi } from '../../api/schemeCalling.js';
import {
    AppButton,
    AppDataTable,
    AppDropdown,
    AppFilterBar,
    AppInput,
    AppTextarea,
    BrandLoader,
    KpiCard,
    MobileDataCard,
    PageContainer,
    ResponsiveGrid,
} from '../../components/shared/index.js';
import {
    IconCheckCircle,
    IconClock,
    IconList,
    IconPhone,
    IconRefresh,
    IconSearch,
} from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactRs, fullN, fullRs, prettyMonth } from '../../utils/numberFormat.js';

import './SchemeCalling.css';

const STATUS_OPTIONS = [
    { value: 'pending', label: 'Pending', tone: 'neutral' },
    { value: 'payment_promised', label: 'Payment Promised', tone: 'warning' },
    { value: 'paid_resolved', label: 'Paid / Resolved', tone: 'success' },
    { value: 'follow_up', label: 'Follow-up', tone: 'info' },
    { value: 'no_answer', label: 'No Answer', tone: 'neutral' },
    { value: 'busy', label: 'Busy', tone: 'warning' },
    { value: 'wrong_number', label: 'Wrong Number', tone: 'danger' },
    { value: 'refused', label: 'Refused', tone: 'danger' },
];

const DUE_OPTIONS = [
    { value: 'all', label: 'All installment states' },
    { value: 'pending', label: 'Pending installments' },
    { value: 'overdue', label: 'Draw date passed' },
    { value: 'due_soon', label: 'Due soon' },
    { value: 'clear', label: 'No pending installment' },
];

const DATE_FORMATTER = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
});

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
});

const COUNT_COMPACT_FORMATTER = new Intl.NumberFormat('en-IN', {
    notation: 'compact',
    maximumFractionDigits: 2,
});

const hasValue = (value) => value !== undefined && value !== null && value !== '';

const localDatePart = (value) => {
    if (!hasValue(value)) return '';
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value));
    return match?.[1] || '';
};

const parseDate = (value, includeTime = false) => {
    if (!hasValue(value)) return null;
    const raw = String(value);
    const parsed = includeTime
        ? new Date(raw)
        : new Date(`${localDatePart(raw)}T00:00:00`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const formatDate = (value) => {
    const parsed = parseDate(value);
    return parsed ? DATE_FORMATTER.format(parsed) : '—';
};

const formatDateTime = (value) => {
    const parsed = parseDate(value, true);
    return parsed ? DATE_TIME_FORMATTER.format(parsed) : '—';
};

const currentMonth = () => {
    return todayIso().slice(0, 7);
};

const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const statusMeta = (value) => (
    STATUS_OPTIONS.find((item) => item.value === value)
    || { value: value || 'pending', label: value ? String(value).replace(/_/g, ' ') : 'Pending', tone: 'neutral' }
);

const showroomCoverageSuffix = (state) => ({
    missing: ' · No source data',
    not_yet_open: ' · Not yet open',
    not_trading: ' · Registered, not trading',
}[state] || '');

const metricValue = (value) => (hasValue(value) ? fullN(value) : '—');

const compactMetricValue = (value) => {
    if (!hasValue(value)) return '—';
    const number = Number(value);
    return Number.isFinite(number) ? COUNT_COMPACT_FORMATTER.format(number) : '—';
};

const metricTitle = (value) => (hasValue(value) ? fullN(value) : undefined);

const amountValue = (value) => (hasValue(value) ? compactRs(value) : '—');

const amountTitle = (value) => (hasValue(value) ? fullRs(value) : undefined);

const installmentText = (paid, total) => {
    if (!hasValue(paid) && !hasValue(total)) return '—';
    return `${hasValue(paid) ? fullN(paid) : '—'} / ${hasValue(total) ? fullN(total) : '—'}`;
};

const rowKey = (row) => row.task_id;

const customerLabel = (row) => row.customer_name || `Customer ${row.customer_id || ''}`.trim();

const getDueMeta = (row) => {
    if (!hasValue(row.pending_installments)) {
        return { label: 'Pending data unavailable', tone: 'neutral' };
    }
    const pending = Number(row.pending_installments);
    if (!Number.isFinite(pending)) {
        return { label: 'Pending data unavailable', tone: 'neutral' };
    }
    if (pending <= 0) {
        return { label: 'No installment pending', tone: 'success' };
    }

    const drawDate = parseDate(row.draw_date);
    const today = parseDate(todayIso());
    if (drawDate && today && drawDate.getTime() < today.getTime()) {
        return { label: `${fullN(pending)} overdue`, tone: 'danger' };
    }

    if (drawDate && today) {
        const days = Math.ceil((drawDate.getTime() - today.getTime()) / 86_400_000);
        if (days <= 7) return { label: `${fullN(pending)} due soon`, tone: 'warning' };
    }

    return { label: `${fullN(pending)} pending`, tone: 'warning' };
};

const StatusPill = ({ value }) => {
    const meta = statusMeta(value);
    return <span className={`scheme-call-pill is-${meta.tone}`}>{meta.label}</span>;
};

const DuePill = ({ row }) => {
    const meta = getDueMeta(row);
    return <span className={`scheme-call-pill is-${meta.tone}`}>{meta.label}</span>;
};

const CustomerCell = ({ row }) => (
    <span className="scheme-call-stack scheme-call-customer">
        <strong title={customerLabel(row)}>{customerLabel(row)}</strong>
        <span>ID {row.customer_id || '—'} · {row.mobile || 'No mobile'}</span>
    </span>
);

const SchemeCell = ({ row }) => (
    <span className="scheme-call-stack">
        <strong title={`Group ${row.scheme_group_id || '—'}`}>Group {row.scheme_group_id || '—'}</strong>
        <span title={`Account ${row.account_number || '—'}`}>A/C {row.account_number || '—'} · {row.scheme_type || 'Scheme not set'}</span>
    </span>
);

const RsoCell = ({ row }) => (
    <span className="scheme-call-stack">
        <strong title={row.rso_name || 'RSO not set'}>{row.rso_name || 'RSO not set'}</strong>
        <span>{row.rso_emp_code ? `EMP ${row.rso_emp_code}` : 'Employee code not set'}</span>
    </span>
);

const DatePairCell = ({ row }) => (
    <span className="scheme-call-stack">
        <strong title={`Enrolled ${formatDate(row.enrollment_date)}`}>{formatDate(row.enrollment_date)}</strong>
        <span title={`Maturity ${formatDate(row.maturity_date)}`}>Maturity {formatDate(row.maturity_date)}</span>
    </span>
);

const PaymentCell = ({ row }) => (
    <span className="scheme-call-stack is-number-stack">
        <strong>{installmentText(row.paid_installments, row.total_installments)}</strong>
        <span>Last {formatDate(row.last_payment_date)}</span>
    </span>
);

const DrawCell = ({ row }) => (
    <span className="scheme-call-stack">
        <DuePill row={row} />
        <span>Draw {hasValue(row.draw_no) ? fullN(row.draw_no) : '—'} · {formatDate(row.draw_date)}</span>
    </span>
);

const DetailState = ({ error, onRetry }) => (
    <div className="scheme-call-detail-state" role={error ? 'alert' : 'status'}>
        {error ? (
            <>
                <div>
                    <strong>Could not load this profile.</strong>
                    <span>{error}</span>
                </div>
                {onRetry && <AppButton variant="secondary" size="sm" onClick={onRetry}>Try again</AppButton>}
            </>
        ) : (
            <BrandLoader label="Loading scheme and call history…" />
        )}
    </div>
);

const AccountHistoryCard = ({ account, index, currentTask }) => {
    const due = getDueMeta(account);
    const maturityType = String(account.maturity_type || '').toUpperCase();
    const closed = Boolean(account.acc_close_date || account.account_close_date)
        || Boolean(maturityType && maturityType !== 'OPEN');
    const current = account.is_current === true || (
        account.is_actionable === true
        && String(account.scheme_group_id || '') === String(currentTask.scheme_group_id || '')
        && String(account.account_number || '') === String(currentTask.account_number || '')
        && localDatePart(account.enrollment_date) === localDatePart(currentTask.enrollment_date)
    );
    return (
        <MobileDataCard
            className="scheme-call-account-card"
            title={`Group ${account.scheme_group_id || '—'} · A/C ${account.account_number || '—'}`}
            meta={`${account.scheme_type || 'Scheme type not set'} · ${current ? 'Current account' : closed ? 'Closed history' : index === 0 ? 'Latest open account' : 'Open account'}`}
            fields={[
                { key: 'dates', label: 'Enrollment / maturity', value: `${formatDate(account.enrollment_date)} / ${formatDate(account.maturity_date)}` },
                { key: 'installments', label: 'Installments paid', value: installmentText(account.paid_installments, account.total_installments) },
                { key: 'draw', label: 'Draw', value: `${hasValue(account.draw_no) ? fullN(account.draw_no) : '—'} · ${formatDate(account.draw_date)}` },
                { key: 'pending', label: 'Pending', value: due.label },
                { key: 'amount', label: 'Maturity amount', value: amountValue(account.maturity_amount) },
                { key: 'lastPayment', label: 'Last payment', value: formatDate(account.last_payment_date) },
                { key: 'rso', label: 'Scheme RSO', value: `${account.rso_name || 'Not set'}${account.rso_emp_code ? ` · EMP ${account.rso_emp_code}` : ''}` },
            ]}
        />
    );
};

const CallHistory = ({ events }) => {
    if (!events.length) {
        return <div className="scheme-call-inline-empty">No call attempt has been recorded for this account yet.</div>;
    }

    return (
        <ol className="scheme-call-history" aria-label="Call attempts">
            {events.map((event, index) => {
                const eventId = event.event_id || event.id || `${event.created_at || 'event'}-${index}`;
                const actor = event.called_by_name || event.actor_name || event.created_by_name || event.called_by || 'Team member';
                return (
                    <li key={eventId}>
                        <div className="scheme-call-history__head">
                            <StatusPill value={event.call_status || event.status} />
                            <span>{formatDateTime(event.called_at || event.created_at)}</span>
                        </div>
                        <strong>{actor}</strong>
                        {event.remark && <p>{event.remark}</p>}
                        {event.follow_up_date && <small>Follow-up: {formatDate(event.follow_up_date)}</small>}
                    </li>
                );
            })}
        </ol>
    );
};

/* One key per save attempt. Renewed only after a save succeeds, so a retry
   after a timeout replays the first event rather than writing a second. */
const newCallKey = () => (
    globalThis.crypto?.randomUUID?.()
    ?? `scheme-call-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
);

const SchemeCallingProfile = ({ row, onSaved, onDraftStateChange, onNavigate }) => {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const detailQ = useApiQuery(
        ['crm', 'scheme-calling', 'detail', { taskId: row.task_id }],
        () => schemeCallingApi.detail(row.task_id),
        { staleTime: 30_000 },
    );
    const [status, setStatus] = useState(row.call_status || 'pending');
    const [remark, setRemark] = useState('');
    const [followUpDate, setFollowUpDate] = useState(row.follow_up_date || '');
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState('');
    const [dirty, setDirty] = useState(false);
    const dirtyRef = useRef(false);
    const savingRef = useRef(false);
    const idempotencyRef = useRef(newCallKey());

    const data = detailQ.data;
    const task = data?.task || row;
    const accounts = data?.accounts || [];
    const events = data?.call_history || [];
    const customerProfile = data?.customer_profile || null;
    const lifetime = customerProfile?.lifetime || {};
    const editable = data?.editable ?? false;

    useEffect(() => {
        // A background refresh must not replace an unfinished call remark.
        if (dirtyRef.current || savingRef.current) return;
        setStatus(task.call_status || 'pending');
        setRemark('');
        setFollowUpDate(localDatePart(task.follow_up_date));
        setFormError('');
    }, [task.task_id, task.call_status, task.follow_up_date]);

    useEffect(() => { onDraftStateChange?.({ dirty, saving }); }, [dirty, saving, onDraftStateChange]);
    useEffect(() => {
        if (!dirty && !saving) return undefined;
        const warnBeforeUnload = (event) => {
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener('beforeunload', warnBeforeUnload);
        return () => window.removeEventListener('beforeunload', warnBeforeUnload);
    }, [dirty, saving]);

    const markDirty = () => { dirtyRef.current = true; setDirty(true); };

    const dial = () => {
        const phone = String(task.mobile || '').replace(/[^\d+]/g, '');
        if (!phone) {
            toast.error('This customer does not have a callable mobile number.');
            return;
        }
        window.location.assign(`tel:${phone}`);
    };

    const changeStatus = (nextStatus) => {
        markDirty();
        setStatus(nextStatus);
        if (!['follow_up', 'payment_promised'].includes(nextStatus)) setFollowUpDate('');
        setFormError('');
    };

    const saveCall = async (event) => {
        event.preventDefault();
        if (savingRef.current || !editable) return;
        if (!status) {
            setFormError('Select a call status.');
            return;
        }
        if (status === 'follow_up' && !followUpDate) {
            setFormError('Choose a follow-up date for Follow-up status.');
            return;
        }

        savingRef.current = true;
        setSaving(true);
        setFormError('');
        try {
            const saved = await schemeCallingApi.recordCall(row.task_id, {
                status,
                remark: remark.trim() || undefined,
                followUpDate: ['follow_up', 'payment_promised'].includes(status)
                    ? followUpDate || undefined
                    : undefined,
                /* Stable for this attempt, renewed only after a save succeeds,
                   so a resend replays the first event instead of appending a
                   second one for the same conversation. */
                idempotencyKey: idempotencyRef.current,
            });
            idempotencyRef.current = newCallKey();
            dirtyRef.current = false;
            setDirty(false);
            setRemark('');
            setStatus(saved.task?.call_status || status);
            setFollowUpDate(localDatePart(saved.task?.follow_up_date));
            toast.success('Call status and remark saved.');
            await Promise.all([
                detailQ.refetch(), onSaved?.(),
                queryClient.invalidateQueries({
                    queryKey: ['crm', 'customer360', { id: `${task.branch_id}/${task.customer_id}` }],
                    refetchType: 'all',
                }),
            ]);
        } catch (error) {
            const message = getApiErrorMessage(error, 'Could not save this call update.');
            setFormError(message);
            toast.error(message);
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    if (detailQ.loading) return <DetailState />;
    if (detailQ.error) return <DetailState error={detailQ.error} onRetry={detailQ.refetch} />;
    if (!data) return <DetailState error="Profile data is unavailable." onRetry={detailQ.refetch} />;

    return (
        <div className="scheme-call-profile">
            <section className="scheme-call-profile__identity" aria-label="Customer and scheme summary">
                <div>
                    <span className="scheme-call-eyebrow">CUSTOMER PROFILE</span>
                    <h3>{customerLabel(task)}</h3>
                    <p>
                        ID {task.customer_id || '—'} · {task.showroom_code || 'Showroom not set'} · {task.mobile || 'Mobile not set'}
                    </p>
                </div>
                <div className="scheme-call-profile__actions">
                    <StatusPill value={task.call_status} />
                    <AppButton variant="secondary" size="sm" icon={<IconPhone size={14} />} onClick={dial}>
                        Call customer
                    </AppButton>
                </div>
            </section>

            {detailQ.backgroundError && <div className="scheme-call-notice is-warning" role="status">
                The latest call record could not be refreshed. Your draft has been kept.
                <AppButton variant="secondary" size="sm" onClick={detailQ.refetch} disabled={saving}>Refresh record</AppButton>
            </div>}

            <div className="scheme-call-profile__summary">
                <dl>
                    <div><dt>Current account</dt><dd>{task.account_number || '—'}</dd></div>
                    <div><dt>Group</dt><dd>{task.scheme_group_id || '—'}</dd></div>
                    <div><dt>Scheme RSO</dt><dd>{task.rso_name || 'Not set'}{task.rso_emp_code ? ` · EMP ${task.rso_emp_code}` : ''}</dd></div>
                    <div><dt>Installment amount</dt><dd title={amountTitle(task.installment_amount)}>{amountValue(task.installment_amount)}</dd></div>
                    <div><dt>Maturity amount</dt><dd title={amountTitle(task.maturity_amount)}>{amountValue(task.maturity_amount)}</dd></div>
                    <div><dt>Pending installments</dt><dd>{hasValue(task.pending_installments) ? fullN(task.pending_installments) : '—'}</dd></div>
                </dl>
            </div>

            {customerProfile && (
                <section className="scheme-call-customer360" aria-label="Customer 360 summary">
                    <header>
                        <div>
                            <span className="scheme-call-eyebrow">CUSTOMER 360</span>
                            <h4>Purchase and return profile</h4>
                        </div>
                        <AppButton
                            variant="secondary"
                            size="sm"
                            disabled={saving}
                            onClick={() => (onNavigate || navigate)(`/crm/customer/${task.branch_id}/${task.customer_id}`)}
                        >
                            Open full Customer 360
                        </AppButton>
                    </header>
                    <dl>
                        <div><dt>Total bills</dt><dd>{metricValue(lifetime.total_bills)}</dd></div>
                        <div><dt>Lifetime gross</dt><dd title={amountTitle(lifetime.lifetime_gross)}>{amountValue(lifetime.lifetime_gross)}</dd></div>
                        <div><dt>Lifetime returns</dt><dd title={amountTitle(lifetime.lifetime_return)}>{amountValue(lifetime.lifetime_return)}</dd></div>
                        <div><dt>Lifetime net</dt><dd title={amountTitle(lifetime.lifetime_net)}>{amountValue(lifetime.lifetime_net)}</dd></div>
                        <div><dt>First purchase</dt><dd>{formatDate(lifetime.first_purchase)}</dd></div>
                        <div><dt>Last purchase</dt><dd>{formatDate(lifetime.last_purchase)}</dd></div>
                    </dl>
                </section>
            )}

            <div className="scheme-call-profile__columns">
                <section className="scheme-call-profile__section" aria-labelledby={`scheme-accounts-${row.task_id}`}>
                    <header>
                        <div>
                            <h4 id={`scheme-accounts-${row.task_id}`}>Scheme account history</h4>
                            <p>Current and previous scheme lifecycles for this customer.</p>
                        </div>
                        <span>{fullN(accounts.length)} account{accounts.length === 1 ? '' : 's'}</span>
                    </header>
                    {accounts.length ? (
                        <div className="scheme-call-account-grid">
                            {accounts.map((account, index) => (
                                <AccountHistoryCard
                                    key={account.source_record_key || account.scheme_account_id || account.task_id || `${account.scheme_group_id}-${account.account_number}-${account.enrollment_date}-${index}`}
                                    account={account}
                                    index={index}
                                    currentTask={task}
                                />
                            ))}
                        </div>
                    ) : (
                        <div className="scheme-call-inline-empty">No account history is available.</div>
                    )}
                </section>

                <section className="scheme-call-profile__section" aria-labelledby={`scheme-calls-${row.task_id}`}>
                    <header>
                        <div>
                            <h4 id={`scheme-calls-${row.task_id}`}>Monthly call history</h4>
                            <p>Append-only activity; previous remarks stay preserved.</p>
                        </div>
                        <span>{fullN(events.length)} attempt{events.length === 1 ? '' : 's'}</span>
                    </header>
                    <CallHistory events={events} />

                    {editable ? (
                        <form className="scheme-call-form" onSubmit={saveCall}>
                            <h4>Update current month</h4>
                            <div className="scheme-call-form__fields">
                                <AppDropdown
                                    label="Call Status"
                                    value={status}
                                    onChange={changeStatus}
                                    options={STATUS_OPTIONS}
                                    allowClear={false}
                                    searchable={false}
                                    required
                                    disabled={saving}
                                />
                                <AppInput
                                    label="Follow-up Date"
                                    type="date"
                                    min={todayIso()}
                                    value={followUpDate}
                                    onChange={(value) => { markDirty(); setFollowUpDate(value); }}
                                    disabled={saving || (status !== 'follow_up' && status !== 'payment_promised')}
                                />
                                <AppTextarea
                                    className="scheme-call-form__remark"
                                    label="Remark"
                                    value={remark}
                                    onChange={(value) => { markDirty(); setRemark(value); }}
                                    maxLength={2000}
                                    rows={3}
                                    disabled={saving}
                                    hint="Call notes are added to history and are not overwritten."
                                    placeholder="Payment promise, reason, or next action"
                                />
                            </div>
                            {formError && <p className="scheme-call-form__error" role="alert">{formError}</p>}
                            <div className="scheme-call-form__actions">
                                <AppButton type="submit" variant="primary" size="md" loading={saving}>
                                    Save call update
                                </AppButton>
                            </div>
                        </form>
                    ) : (
                        <div className="scheme-call-readonly" role="note">
                            This call record is read-only. Only active scheme accounts in the current month can be updated.
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
};

const profileReturnPath = (value) => {
    if (typeof value !== 'string' || !value.startsWith('/crm/customer/')) return null;
    try {
        const url = new URL(value, window.location.origin);
        return url.origin === window.location.origin && url.pathname.startsWith('/crm/customer/')
            && !url.search && !url.hash ? url.pathname : null;
    } catch { return null; }
};

function FocusedSchemeCall({ requestedTaskId }) {
    const navigate = useNavigate();
    const location = useLocation();
    const [draft, setDraft] = useState({ dirty: false, saving: false });
    const [discardIntent, setDiscardIntent] = useState(null);
    const validTask = /^[1-9]\d*$/.test(requestedTaskId)
        && Number.isSafeInteger(Number(requestedTaskId));
    const returnPath = profileReturnPath(location.state?.from);
    const requestedView = location.state?.customerView;
    const returnView = ['overview', 'kitty', 'activity', 'purchases'].includes(requestedView) ? requestedView : 'overview';
    const returnOptions = returnPath ? {
        state: { ...(location.state?.customerReturnState || {}), customerView: returnView },
    } : undefined;
    usePageHeaderSet({
        label: 'CRM', title: 'Scheme Call',
        tag: 'Review this account and record its call update.',
    });
    const requestNavigation = (to, options) => {
        if (draft.saving) return;
        if (draft.dirty) setDiscardIntent({ to, options });
        else navigate(to, options);
    };
    const returnToCustomer = () => requestNavigation(returnPath || '/crm/scheme-calling', returnOptions);
    return <PageContainer className="scheme-call-page">
        <div className="scheme-call-profile__actions">
            <AppButton variant="secondary" onClick={returnToCustomer} disabled={draft.saving}>
                {returnPath ? 'Back to Customer 360' : 'Back to Scheme Calling'}
            </AppButton>
        </div>
        {validTask ? <SchemeCallingProfile key={requestedTaskId} row={{ task_id: Number(requestedTaskId) }}
            onDraftStateChange={setDraft}
            onNavigate={(to) => requestNavigation(to, profileReturnPath(to) === returnPath ? returnOptions : undefined)} />
            : <DetailState error="This scheme call link is invalid. Open the calling queue and select an account." />}
        <ConfirmDialog open={Boolean(discardIntent)} title="Discard call changes?"
            message="Your unsaved call status, remark and follow-up date will be lost."
            confirmLabel="Discard changes" cancelLabel="Keep editing" busy={draft.saving}
            onCancel={() => setDiscardIntent(null)}
            onConfirm={() => {
                const intent = discardIntent;
                setDiscardIntent(null);
                if (intent) navigate(intent.to, intent.options);
            }} />
    </PageContainer>;
}

export default function SchemeCalling() {
    const [searchParams] = useSearchParams();
    const requestedTaskId = searchParams.get('taskId');
    return requestedTaskId === null ? <SchemeCallingQueue />
        : <FocusedSchemeCall key={requestedTaskId} requestedTaskId={requestedTaskId} />;
}

function SchemeCallingQueue() {
    usePageHeaderSet({
        label: 'CRM',
        title: 'Scheme Calling',
        tag: 'Collect pending scheme installments before the draw date and preserve every monthly call attempt.',
    });

    const defaultMonth = useMemo(currentMonth, []);
    const searchRef = useRef(null);
    const [cycleMonth, setCycleMonth] = useState(defaultMonth);
    const [branchId, setBranchId] = useState('');
    const [rso, setRso] = useState('');
    const [callStatus, setCallStatus] = useState('');
    const [dueStatus, setDueStatus] = useState('pending');
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [page, setPage] = useState(1);
    const [expanded, setExpanded] = useState(new Set());
    /* The deep-link view guards unsaved call edits, but the queue's expanded
       row mounted the same editor with no guard at all — collapsing the row or
       paging away silently threw the draft out. Track it per task id. */
    const [drafts, setDrafts] = useState({});
    const [discardIntent, setDiscardIntent] = useState(null);
    const noteDraft = (taskId, state) => setDrafts((previous) => (
        previous[taskId]?.dirty === state.dirty && previous[taskId]?.saving === state.saving
            ? previous : { ...previous, [taskId]: state }
    ));
    const isDirty = (taskId) => drafts[taskId]?.dirty === true;
    const isSaving = (taskId) => drafts[taskId]?.saving === true;
    const anyDirty = () => Object.values(drafts).some((draft) => draft?.dirty);
    const forgetDraft = (taskId) => setDrafts((previous) => {
        if (!(taskId in previous)) return previous;
        const next = { ...previous };
        delete next[taskId];
        return next;
    });

    useEffect(() => {
        const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 300);
        return () => window.clearTimeout(timer);
    }, [search]);

    useEffect(() => {
        setPage(1);
        setExpanded(new Set());
    }, [cycleMonth, branchId, rso, callStatus, dueStatus, debouncedSearch]);

    const listParams = useMemo(() => ({
        cycleMonth,
        branchId,
        rso,
        callStatus,
        dueStatus,
        q: debouncedSearch,
        page,
    }), [cycleMonth, branchId, rso, callStatus, dueStatus, debouncedSearch, page]);

    const listQ = useApiQuery(
        ['crm', 'scheme-calling', 'list', listParams],
        () => schemeCallingApi.list(listParams),
        {
            staleTime: 0,
            refetchInterval: 60_000,
            refetchIntervalInBackground: false,
            placeholderData: (previous) => previous,
        },
    );

    const optionsQ = useApiQuery(
        ['crm', 'scheme-calling', 'filter-options', { cycleMonth }],
        () => schemeCallingApi.filterOptions({ cycleMonth }),
        {
            staleTime: 60_000,
            placeholderData: (previous) => previous,
        },
    );

    const refresh = () => {
        listQ.refetch();
        optionsQ.refetch();
    };
    useAutoRefresh(refresh);

    const data = listQ.data;
    const rows = data?.rows || [];
    const options = optionsQ.data || {};
    const kpis = data?.kpis || {};
    const coverage = data?.coverage || null;
    const sync = data?.sync || null;

    const showroomOptions = useMemo(() => [
        { value: '', label: 'All showrooms' },
        ...(options.showrooms || []).map((item) => ({
            value: String(item.branch_id),
            label: `${item.showroom_code || item.code || '—'}${item.name ? ` · ${item.name}` : ''}${showroomCoverageSuffix(item.coverage_state)}`,
        })),
    ], [options.showrooms]);

    const rsoOptions = useMemo(() => {
        const seen = new Set();
        const filtered = (options.rsos || []).filter((item) => {
            if (branchId && String(item.branch_id) !== String(branchId)) return false;
            const key = String(item.rso_emp_code || item.rso_name || '');
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        return [
            { value: '', label: 'All RSOs' },
            ...filtered.map((item) => ({
                value: String(item.rso_emp_code || item.rso_name),
                label: `${item.rso_name || 'RSO'}${item.rso_emp_code ? ` · EMP ${item.rso_emp_code}` : ''}`,
            })),
        ];
    }, [options.rsos, branchId]);

    const cycleOptions = useMemo(() => {
        const cycles = [...new Set([cycleMonth, defaultMonth, ...(options.cycles || [])].filter(Boolean))]
            .sort()
            .reverse();
        return cycles.map((value) => ({ value, label: prettyMonth(value) }));
    }, [cycleMonth, defaultMonth, options.cycles]);

    const callStatusOptions = useMemo(() => [
        { value: '', label: 'All call statuses' },
        ...STATUS_OPTIONS,
    ], []);

    const resetFilters = () => {
        setCycleMonth(defaultMonth);
        setBranchId('');
        setRso('');
        setCallStatus('');
        setDueStatus('pending');
        setSearch('');
        setDebouncedSearch('');
        setPage(1);
        setExpanded(new Set());
    };

    const activeFilters = [
        search ? { key: 'search', label: `Search: ${search}`, onRemove: () => setSearch('') } : null,
        branchId ? {
            key: 'branch',
            label: `Showroom: ${showroomOptions.find((item) => item.value === branchId)?.label || branchId}`,
            onRemove: () => { setBranchId(''); setRso(''); },
        } : null,
        rso ? {
            key: 'rso',
            label: `RSO: ${rsoOptions.find((item) => item.value === rso)?.label || rso}`,
            onRemove: () => setRso(''),
        } : null,
        callStatus ? {
            key: 'callStatus',
            label: `Call: ${statusMeta(callStatus).label}`,
            onRemove: () => setCallStatus(''),
        } : null,
        dueStatus !== 'pending' ? {
            key: 'dueStatus',
            label: `Installments: ${DUE_OPTIONS.find((item) => item.value === dueStatus)?.label || dueStatus}`,
            onRemove: () => setDueStatus('pending'),
        } : null,
        cycleMonth !== defaultMonth ? {
            key: 'cycleMonth',
            label: `Month: ${prettyMonth(cycleMonth)}`,
            onRemove: () => setCycleMonth(defaultMonth),
        } : null,
    ].filter(Boolean);

    const columns = useMemo(() => [
        { key: 'customer', header: 'CUSTOMER', render: (row) => <CustomerCell row={row} /> },
        {
            key: 'showroom',
            header: 'SHOWROOM',
            render: (row) => <strong className="scheme-call-showroom">{row.showroom_code || 'No data'}</strong>,
        },
        { key: 'scheme', header: 'GROUP / ACCOUNT', render: (row) => <SchemeCell row={row} /> },
        { key: 'dates', header: 'ENROLMENT / MATURITY', render: (row) => <DatePairCell row={row} /> },
        { key: 'rso', header: 'SCHEME RSO', render: (row) => <RsoCell row={row} /> },
        { key: 'payments', header: 'PAID / TOTAL', align: 'right', render: (row) => <PaymentCell row={row} /> },
        { key: 'draw', header: 'DRAW / PENDING', render: (row) => <DrawCell row={row} /> },
        {
            key: 'amount',
            header: 'PAID TILL DATE',
            align: 'right',
            render: (row) => <strong title={amountTitle(row.maturity_amount)}>{amountValue(row.maturity_amount)}</strong>,
        },
        { key: 'callStatus', header: 'CALL STATUS', render: (row) => <StatusPill value={row.call_status} /> },
    ], []);

    const mobileCard = (row) => ({
        title: <CustomerCell row={row} />,
        meta: `${row.showroom_code || 'No showroom'} · Group ${row.scheme_group_id || '—'} · A/C ${row.account_number || '—'}`,
        fields: [
            { key: 'pending', label: 'Installment status', value: <DuePill row={row} /> },
            { key: 'draw', label: 'Draw date', value: formatDate(row.draw_date) },
            { key: 'paid', label: 'Paid / total', value: installmentText(row.paid_installments, row.total_installments) },
            { key: 'rso', label: 'Scheme RSO', value: row.rso_name || 'Not set' },
            { key: 'status', label: 'Call status', value: <StatusPill value={row.call_status} /> },
        ],
    });

    const missingShowrooms = coverage?.missingShowrooms || [];
    const lastUpdated = sync?.finished_at ? formatDateTime(sync.finished_at) : 'Not available';
    const coverageLabel = coverage && hasValue(coverage.coveredShowrooms) && hasValue(coverage.eligibleShowrooms)
        ? `${fullN(coverage.coveredShowrooms)} of ${fullN(coverage.eligibleShowrooms)} eligible showrooms`
        : coverage?.complete ? 'Complete' : 'Not available';
    const cycleEditable = data?.editable ?? cycleMonth === defaultMonth;
    const resultsLabel = data
        ? `${fullN(data.total)} account${data.total === 1 ? '' : 's'} · ${prettyMonth(data.cycleMonth || cycleMonth)}`
        : 'Loading calling queue';

    return (
        <PageContainer as="div" className="scheme-call-page">
            <ResponsiveGrid mobile={1} tablet={2} desktop={4} className="scheme-call-kpis" aria-label="Scheme calling summary">
                <KpiCard
                    accent="indigo"
                    icon={<IconList size={16} />}
                    label="Accounts"
                    value={compactMetricValue(kpis.total)}
                    title={metricTitle(kpis.total)}
                    sub="in the filtered calling queue"
                />
                <KpiCard
                    accent="amber"
                    icon={<IconClock size={16} />}
                    label="Pending Accounts"
                    value={compactMetricValue(kpis.accounts_with_pending)}
                    title={metricTitle(kpis.accounts_with_pending)}
                    sub={<span title={metricTitle(kpis.pending_installments)}>{compactMetricValue(kpis.pending_installments)} installments pending</span>}
                />
                <KpiCard
                    accent="rose"
                    icon={<IconClock size={16} />}
                    label="Overdue"
                    value={compactMetricValue(kpis.overdue)}
                    title={metricTitle(kpis.overdue)}
                    sub={<span title={metricTitle(kpis.due_soon)}>{compactMetricValue(kpis.due_soon)} due soon</span>}
                />
                <KpiCard
                    accent="emerald"
                    icon={<IconCheckCircle size={16} />}
                    label="Contacted"
                    value={compactMetricValue(kpis.contacted)}
                    title={metricTitle(kpis.contacted)}
                    sub={<span title={metricTitle(kpis.untouched)}>{compactMetricValue(kpis.untouched)} untouched</span>}
                />
            </ResponsiveGrid>

            <AppFilterBar
                className="scheme-call-filter-bar"
                activeFilters={activeFilters}
                activeCount={activeFilters.length}
                onReset={resetFilters}
                onApply={() => setPage(1)}
                mobileTitle="Scheme calling filters"
                keyboardShortcut="/"
                shortcutFocusRef={searchRef}
                actions={(
                    <AppButton
                        variant="secondary"
                        size="md"
                        icon={<IconRefresh size={14} />}
                        loading={listQ.isFetching || optionsQ.isFetching}
                        onClick={refresh}
                    >
                        Refresh
                    </AppButton>
                )}
            >
                <AppInput
                    ref={searchRef}
                    className="scheme-call-filter-search"
                    label="Search"
                    value={search}
                    onChange={setSearch}
                    placeholder="Customer, mobile, group or account"
                    prefix={<IconSearch size={14} />}
                    type="search"
                    aria-keyshortcuts="/"
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Calling Month"
                    value={cycleMonth}
                    onChange={setCycleMonth}
                    options={cycleOptions}
                    allowClear={false}
                    searchable
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Showroom"
                    value={branchId}
                    onChange={(value) => { setBranchId(value); setRso(''); }}
                    options={showroomOptions}
                    allowClear={false}
                    searchable
                    loading={optionsQ.loading}
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Scheme RSO"
                    value={rso}
                    onChange={setRso}
                    options={rsoOptions}
                    allowClear={false}
                    searchable
                    loading={optionsQ.loading}
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Installment Status"
                    value={dueStatus}
                    onChange={setDueStatus}
                    options={DUE_OPTIONS}
                    allowClear={false}
                    searchable={false}
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Call Status"
                    value={callStatus}
                    onChange={setCallStatus}
                    options={callStatusOptions}
                    allowClear={false}
                    searchable={false}
                />
            </AppFilterBar>

            <section className="scheme-call-results" aria-labelledby="scheme-call-results-title">
                <header className="scheme-call-results__head">
                    <div>
                        <h2 id="scheme-call-results-title">Monthly calling queue</h2>
                        <p>{resultsLabel}</p>
                    </div>
                    <div className="scheme-call-freshness" aria-live="polite">
                        {listQ.isFetching && data && <span className="is-refreshing">Refreshing saved data</span>}
                        <span>Last source refresh: {lastUpdated}</span>
                        <span>Coverage: {coverageLabel}</span>
                        <span>Auto-refresh: every 60 seconds and on focus</span>
                    </div>
                </header>

                {!cycleEditable && (
                    <div className="scheme-call-notice is-info" role="note">
                        {prettyMonth(cycleMonth)} is read-only. Expand an account to review its preserved call history.
                    </div>
                )}
                {listQ.backgroundError && (
                    <div className="scheme-call-notice is-warning" role="status">
                        Latest refresh failed. The last successfully loaded queue remains visible.
                    </div>
                )}
                {(optionsQ.error || optionsQ.backgroundError) && (
                    <div className="scheme-call-notice is-warning" role="status">
                        Showroom and RSO filters are temporarily unavailable. The calling queue can still be used.
                    </div>
                )}
                {sync?.status === 'running' && (
                    <div className="scheme-call-notice is-info" role="status">
                        A source refresh is in progress. The latest complete saved snapshot remains visible.
                    </div>
                )}
                {(sync?.error || ['failed', 'error'].includes(sync?.status)) && (
                    <div className="scheme-call-notice is-warning" role="status">
                        Source refresh needs attention. Saved data remains visible while automatic healing retries it.
                    </div>
                )}
                {coverage && !coverage.complete && (
                    <div className="scheme-call-notice is-warning" role="status">
                        Coverage is incomplete: {missingShowrooms.length
                            ? `${missingShowrooms.map((item) => item.code || item.id).join(', ')} ${missingShowrooms.length === 1 ? 'has' : 'have'} no source data.`
                            : 'one or more eligible showrooms have no source data.'}
                        {' '}Missing showrooms are not counted as zero and are queued for healing.
                    </div>
                )}

                <AppDataTable
                    className="scheme-call-table"
                    caption="Monthly scheme installment calling queue"
                    columns={columns}
                    rows={rows}
                    loading={listQ.loading}
                    refreshing={listQ.isFetching && Boolean(data)}
                    error={listQ.error}
                    onRetry={listQ.refetch}
                    getRowId={rowKey}
                    emptyTitle="No scheme accounts match this queue"
                    emptyMessage={activeFilters.length
                        ? 'Clear one or more filters to widen the calling list.'
                        : 'Accounts will appear after the next successful source refresh.'}
                    emptyAction={activeFilters.length ? (
                        <AppButton variant="secondary" size="sm" onClick={resetFilters}>Clear filters</AppButton>
                    ) : null}
                    mobileCard={mobileCard}
                    expanded={expanded}
                    onExpandedChange={(next, meta) => {
                        // A save in flight must finish; a dirty draft asks first.
                        if (meta?.expanded === false && isSaving(meta.id)) return;
                        if (meta?.expanded === false && isDirty(meta.id)) {
                            setDiscardIntent({ kind: 'collapse', taskId: meta.id, next });
                            return;
                        }
                        if (meta?.expanded === false) forgetDraft(meta.id);
                        setExpanded(next);
                    }}
                    isRowExpandable={(row) => hasValue(row.task_id)}
                    expandLabel={(row) => `${customerLabel(row)} scheme profile`}
                    renderExpandedRow={(row) => (
                        <SchemeCallingProfile row={row} onSaved={listQ.refetch}
                            onDraftStateChange={(state) => noteDraft(row.task_id, state)} />
                    )}
                    minRows={PAGINATION_PAGE_SIZE}
                    pagination={data ? {
                        page: data.page,
                        pageCount: data.pages,
                        totalRecords: data.total,
                        onChange: (nextPage) => {
                            // Paging unmounts every expanded editor at once.
                            if (anyDirty()) { setDiscardIntent({ kind: 'page', page: nextPage }); return; }
                            setDrafts({});
                            setPage(nextPage);
                            setExpanded(new Set());
                        },
                        loading: listQ.isFetching,
                        ariaLabel: 'Scheme calling queue pagination',
                    } : null}
                />
            </section>

            <ConfirmDialog open={Boolean(discardIntent)} title="Discard call changes?"
                message="Your unsaved call status, remark and follow-up date will be lost."
                confirmLabel="Discard changes" cancelLabel="Keep editing"
                onCancel={() => setDiscardIntent(null)}
                onConfirm={() => {
                    const intent = discardIntent;
                    setDiscardIntent(null);
                    if (!intent) return;
                    if (intent.kind === 'collapse') {
                        forgetDraft(intent.taskId);
                        setExpanded(intent.next);
                        return;
                    }
                    setDrafts({});
                    setPage(intent.page);
                    setExpanded(new Set());
                }} />
        </PageContainer>
    );
}
