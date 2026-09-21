import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useLeaveGuard } from '../../hooks/useLeaveGuard.js';

import { schemeCallingApi } from '../../api/schemeCalling.js';
import {
    AppButton,
    AppDataTable,
    AppDatePicker,
    AppDropdown,
    AppFilterBar,
    AppInput,
    AppTextarea,
    EntitySkeletonList,
    KpiCard,
    MobileDataCard,
    PageContainer,
    ResponsiveGrid,
} from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import {
    IconCheckCircle,
    IconClock,
    IconDownload,
    IconList,
    IconPhone,
    IconRefresh,
    IconSearch,
} from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import { downloadCsv, fetchAllPages, istTimestamp, toReportCsv } from '../../utils/csv.js';
import { cleanUiText, getApiErrorMessage } from '../../utils/errorText.js';
import { compactRs, fullN, fullRs, prettyDate, prettyMonth } from '../../utils/numberFormat.js';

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

/* Same list as the service's FOLLOW_UP_DATE_STATUSES. */
const FOLLOW_UP_STATUSES = new Set(['follow_up', 'payment_promised']);

/* W11-02 (owner decision OQ-15): a call is recorded in two steps, the call
   result and then, for a connected call, what the customer decided. Each
   pair has one code (the service's STATUS_SPLIT), which is what the form
   keeps and sends as `status`; the register status is derived from it on
   the server. 'none' records no call: a counter payment or a reset. */
const STATUS_SPLIT = {
    pending: ['none', ''], paid_resolved: ['none', 'paid_resolved'],
    payment_promised: ['connected', 'payment_promised'], follow_up: ['connected', 'follow_up'],
    refused: ['connected', 'refused'], do_not_contact: ['connected', 'do_not_contact'],
    no_answer: ['no_answer', ''], busy: ['busy', ''], switched_off: ['switched_off', ''], wrong_number: ['wrong_number', ''],
};
const CALL_RESULT_OPTIONS = [
    { value: 'connected', label: 'Connected' },
    { value: 'no_answer', label: 'No answer' },
    { value: 'busy', label: 'Busy' },
    { value: 'switched_off', label: 'Switched off' },
    { value: 'wrong_number', label: 'Wrong number' },
    { value: 'none', label: 'No call · record a payment or reset' },
];
const CONNECTED_OUTCOME_OPTIONS = [
    { value: 'payment_promised', label: 'Kitty payment promised' },
    { value: 'follow_up', label: 'Callback requested' },
    { value: 'refused', label: 'Not interested' },
    { value: 'do_not_contact', label: 'Do not contact' },
];
const NO_CALL_OUTCOME_OPTIONS = [
    { value: 'paid_resolved', label: 'Paid / resolved' },
    { value: 'pending', label: 'Reset to pending' },
];
const RESULT_LABELS = Object.fromEntries(CALL_RESULT_OPTIONS.map((item) => [item.value, item.label]));
const OUTCOME_LABELS = Object.fromEntries([...CONNECTED_OUTCOME_OPTIONS, ...NO_CALL_OUTCOME_OPTIONS].map((item) => [item.value, item.label]));
const resultOfStatus = (status) => STATUS_SPLIT[status]?.[0] || '';
/* The form code of a stored call: its split when the server sends one,
   else its register status. A connected Paid / resolved reads as Paid. */
const statusKeyOf = (task) => {
    const result = task?.call_result || null;
    const outcome = task?.customer_outcome || null;
    if (outcome) return outcome;
    if (result) return result;
    return task?.call_status || 'pending';
};
/* "Switched off", "Connected · Kitty payment promised", or the status label. */
const callText = (event) => {
    const result = event?.call_result;
    const outcome = event?.customer_outcome;
    if (result === 'connected' && outcome) return `Connected · ${OUTCOME_LABELS[outcome] || outcome}`;
    if (!result && outcome === 'paid_resolved') return 'Paid / resolved · no call';
    if (result) return RESULT_LABELS[result] || result;
    return null;
};
/* Do not contact (W9-02, OQ-06): the server sends each row's state. A call
   result for a restricted customer is refused (409); a counter payment or a
   reset records no call and still saves. */
const RESTRICTION_LABELS = { do_not_call: 'Do not call', do_not_contact: 'Do not contact' };
const isRestricted = (row) => row?.contact_restriction?.restricted === true;
const restrictionLabel = (row) => RESTRICTION_LABELS[row?.contact_restriction?.restriction] || 'Do not contact';
const RestrictionBadge = ({ row }) => (isRestricted(row)
    ? <span className="scheme-call-pill is-danger" title={row.contact_restriction?.reason || undefined}>{restrictionLabel(row)}</span>
    : null);

const DUE_OPTIONS = [
    { value: 'all', label: 'All installment states' },
    { value: 'pending', label: 'Pending installments' },
    { value: 'overdue', label: 'Draw date passed' },
    { value: 'due_soon', label: 'Due soon' },
    { value: 'clear', label: 'No pending installment' },
];

/* Promised callbacks: the latest call is Follow-up or Payment Promised with a
   follow-up date of today, or of an earlier day. Current month only. */
const CALLBACK_OPTIONS = [
    { value: '', label: 'All accounts' },
    { value: 'due_today', label: 'Callback due today' },
    { value: 'overdue', label: 'Callback overdue' },
];

/* Every "today", default month and timestamp on this page uses India time, so
   a device set to another zone still records against the business day. */
const BUSINESS_TIME_ZONE = 'Asia/Kolkata';

/* Enrolment, draw and follow-up values are zone-less calendar dates. They are
   read at UTC midnight and formatted in UTC, so no viewer offset shifts the day. */
const DATE_FORMATTER = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
});

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: BUSINESS_TIME_ZONE,
});

const BUSINESS_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: BUSINESS_TIME_ZONE,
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
        : new Date(`${localDatePart(raw)}T00:00:00Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const formatDate = (value) => {
    const parsed = parseDate(value);
    return parsed ? DATE_FORMATTER.format(parsed) : '—';
};

const formatDateTime = (value) => {
    const parsed = parseDate(value, true);
    return parsed ? `${DATE_TIME_FORMATTER.format(parsed)} IST` : '—';
};

/** Today in India as YYYY-MM-DD. */
const todayIso = () => {
    const parts = Object.fromEntries(
        BUSINESS_DAY_FORMATTER.formatToParts(new Date()).map(({ type, value }) => [type, value]),
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
};

const currentMonth = () => todayIso().slice(0, 7);

/* crypto.randomUUID needs a secure context; getRandomValues does not. */
const newRequestKey = () => {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

/* Same contract as CustomerFollowUps: one request key per unchanged payload. A
   double submit or a retry after a lost response replays the stored call
   instead of appending twice; any change to the payload gets a fresh key. */
const requestBody = (ref, body) => {
    const signature = JSON.stringify(body);
    if (ref.current?.signature !== signature) ref.current = { signature, key: newRequestKey() };
    return { ...body, requestKey: ref.current.key };
};

/* The controller keeps its generic `message` and puts the actionable 4xx text
   in `detail`. */
const apiErrorDetail = (error, fallback) => {
    const response = error?.response;
    const detail = response?.data?.detail;
    if (response?.status >= 400 && response.status < 500 && typeof detail === 'string' && detail.trim()) {
        return cleanUiText(detail, fallback);
    }
    return getApiErrorMessage(error, fallback);
};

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

/* Kitty amount fields are shown under their JewelDB source names until the
   owner confirms what they mean (OQ-14, still open). maturity_amount was
   labelled "Paid till date", a meaning nobody has confirmed. */
const MATURITY_AMOUNT_LABEL = 'Maturity amount (JewelDB)';
const MATURITY_AMOUNT_NOTE = 'maturity_amount as recorded in JewelDB. Its meaning (paid to date, promised maturity or plan value) is not confirmed, so read it as the source value only.';
const maturityAmountTitle = (value) => [amountTitle(value), MATURITY_AMOUNT_NOTE].filter(Boolean).join(' · ');

const installmentText = (paid, total) => {
    if (!hasValue(paid) && !hasValue(total)) return '—';
    return `${hasValue(paid) ? fullN(paid) : '—'} / ${hasValue(total) ? fullN(total) : '—'}`;
};

const rowKey = (row) => row.task_id;

const customerLabel = (row) => row.customer_name || `Customer ${row.customer_id || ''}`.trim();

/* The saved state a call form starts from. latestEventId is sent back as
   expectedLatestEventId so the server can refuse a stale save. */
const taskBasis = (task) => ({
    status: statusKeyOf(task),
    followUpDate: localDatePart(task?.follow_up_date),
    latestEventId: hasValue(task?.latest_event_id) ? Number(task.latest_event_id) : null,
});

/* True when `candidate` is an older saved state than `current`. Appends to one
   task are serialised by its row lock and stamped with clock_timestamp(), so a
   later call always carries a higher event id; "no call yet" is older than any
   call. Equal ids are the same state. */
const isOlderBasis = (candidate, current) => {
    if (current.latestEventId === null) return false;
    return candidate.latestEventId === null || candidate.latestEventId < current.latestEventId;
};

const draftSubject = (names = []) => {
    if (names.length <= 1) return `The call note for ${names[0] || 'this account'} has not been saved.`;
    const others = names.length - 1;
    return `Call notes for ${names[0]} and ${fullN(others)} more account${others === 1 ? '' : 's'} have not been saved.`;
};

const DISCARD_CONSEQUENCE = {
    filters: (many) => `Changing the filters closes ${many ? 'these accounts' : 'the account'} and discards ${many ? 'the notes' : 'the note'}.`,
    page: (many) => `Changing the page closes ${many ? 'these accounts' : 'the account'} and discards ${many ? 'the notes' : 'the note'}.`,
    refresh: (many) => `Refreshing the queue closes ${many ? 'these accounts' : 'the account'} and discards ${many ? 'the notes' : 'the note'}.`,
    collapse: () => 'Hiding the account discards the note.',
    leave: (many) => `Leaving this page discards ${many ? 'the notes' : 'the note'}.`,
};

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

/* A missing figure stays blank in a CSV, never 0. */
const csvNumber = (value) => (hasValue(value) && Number.isFinite(Number(value)) ? Number(value) : '');

/* Full filtered queue export (CRM-25). Identifiers stay text; the mobile
   column is kept as the screen shows it for the viewer's role until the
   contact policy (W9-02) masks it on the server. */
const EXPORT_COLUMNS = [
    { key: 'cycle_month', label: 'Calling Month', text: true },
    { key: 'showroom_code', label: 'Showroom', text: true },
    { key: 'customer_id', label: 'Customer ID', text: true },
    { key: 'customer_name', label: 'Customer' },
    { key: 'mobile', label: 'Mobile', text: true },
    { key: 'scheme_group_id', label: 'Group', text: true },
    { key: 'account_number', label: 'Account Number', text: true },
    { key: 'scheme_type', label: 'Scheme Type' },
    { key: 'enrollment_date', label: 'Enrolment Date' },
    { key: 'maturity_date', label: 'Maturity Date' },
    { key: 'rso_name', label: 'Scheme RSO' },
    { key: 'rso_emp_code', label: 'RSO Emp Code', text: true },
    { key: 'installment_amount', label: 'Installment Amount (INR)', format: csvNumber },
    { key: 'paid_installments', label: 'Paid Installments', format: csvNumber },
    { key: 'total_installments', label: 'Total Installments', format: csvNumber },
    { key: 'pending_installments', label: 'Pending Installments', format: csvNumber },
    { key: 'last_payment_date', label: 'Last Payment Date' },
    { key: 'draw_no', label: 'Draw No', format: csvNumber },
    { key: 'draw_date', label: 'Draw Date' },
    { key: 'installment_state', label: 'Installment Status', format: (_, row) => getDueMeta(row).label },
    { key: 'maturity_amount', label: 'Maturity Amount as recorded in JewelDB (INR)', format: csvNumber },
    { key: 'call_status', label: 'Call Status', format: (value) => statusMeta(value).label },
    { key: 'call_result', label: 'Call Result', format: (value) => (value ? RESULT_LABELS[value] || value : '') },
    { key: 'customer_outcome', label: 'Customer Outcome', format: (value) => (value ? OUTCOME_LABELS[value] || value : '') },
    { key: 'carried_follow_up_date', label: 'Callback Carried From Last Month', format: (value, row) => (value ? `${value} (${row.carried_from_cycle || 'last month'})` : '') },
    { key: 'follow_up_date', label: 'Follow-up Date' },
    { key: 'remark', label: 'Latest Remark' },
    { key: 'last_called_by', label: 'Last Called By' },
    { key: 'last_called_at', label: 'Last Called · IST', format: (value) => istTimestamp(value, { seconds: false }) },
];

const coverageText = (coverage) => {
    if (!coverage) return 'Not available';
    const counts = hasValue(coverage.coveredShowrooms) && hasValue(coverage.eligibleShowrooms)
        ? `${coverage.coveredShowrooms} of ${coverage.eligibleShowrooms} eligible showrooms` : '';
    if (coverage.complete) return counts ? `Complete · ${counts}` : 'Complete';
    const missing = (coverage.missingShowrooms || []).map((item) => item.code || item.id).join(' ');
    return [counts || 'Incomplete', missing ? `no source data: ${missing}` : '', 'missing showrooms are not counted as zero']
        .filter(Boolean).join(' · ');
};

const StatusPill = ({ value, event }) => {
    const meta = statusMeta(value);
    return <span className={`scheme-call-pill is-${meta.tone}`}>{callText(event) || meta.label}</span>;
};

const DuePill = ({ row }) => {
    const meta = getDueMeta(row);
    return <span className={`scheme-call-pill is-${meta.tone}`}>{meta.label}</span>;
};

const CustomerCell = ({ row }) => (
    <span className="scheme-call-stack scheme-call-customer">
        <strong title={customerLabel(row)}>{customerLabel(row)}</strong>
        <span>ID {row.customer_id || '—'} · {row.mobile || 'No mobile'}</span>
        <RestrictionBadge row={row} />
    </span>
);

/* The register status, plus a callback promised last month for a day of
   this month while this month has no call yet (the service carries it). */
const CallStatusCell = ({ row }) => (
    <span className="scheme-call-stack">
        <StatusPill value={row.call_status} event={row} />
        {row.carried_follow_up_date && (
            <span title={row.carried_remark || undefined}>
                Callback {formatDate(row.carried_follow_up_date)} · promised in {row.carried_from_cycle ? prettyMonth(row.carried_from_cycle) : 'last month'}
            </span>
        )}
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
                <AppButton variant="secondary" size="sm" onClick={onRetry}>Try again</AppButton>
            </>
        ) : (
            <>
                <span className="scheme-call-eyebrow">Loading scheme and call history…</span>
                <EntitySkeletonList count={3} />
            </>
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
                { key: 'amount', label: MATURITY_AMOUNT_LABEL, value: <span title={maturityAmountTitle(account.maturity_amount)}>{amountValue(account.maturity_amount)}</span> },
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
                            <StatusPill value={event.call_status || event.status} event={event} />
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

const conflictSummary = (event) => {
    if (!event?.call_status) return '';
    const who = event.actor_name ? ` by ${event.actor_name}` : '';
    const when = event.created_at ? ` · ${formatDateTime(event.created_at)}` : '';
    return `Latest call: ${callText(event) || statusMeta(event.call_status).label}${who}${when}.`;
};

const SchemeCallingProfile = ({ row, onSaved, onDraftChange, getDraft }) => {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const detailKey = ['crm', 'scheme-calling', 'detail', { taskId: row.task_id }];
    const detailQ = useApiQuery(
        detailKey,
        () => schemeCallingApi.detail(row.task_id),
        { staleTime: 30_000 },
    );
    /* A remount — the table switching between desktop rows and phone cards
       when a phone rotates, or reopening the account — resumes the unsaved
       draft the page kept for this task, including the event it was based on. */
    const [initialDraft] = useState(() => getDraft?.(row.task_id) || null);
    const [basis, setBasis] = useState(() => initialDraft?.basis || taskBasis(row));
    const [status, setStatus] = useState(() => initialDraft?.status ?? taskBasis(row).status);
    /* The call result picked before its customer outcome (status '' until
       then). Otherwise the result follows the status. */
    const [resultChoice, setResultChoice] = useState(() => initialDraft?.resultChoice ?? resultOfStatus(initialDraft?.status ?? taskBasis(row).status));
    const [remark, setRemark] = useState(() => initialDraft?.remark ?? '');
    const [followUpDate, setFollowUpDate] = useState(() => initialDraft?.followUpDate ?? taskBasis(row).followUpDate);
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState('');
    const [fieldErrors, setFieldErrors] = useState({});
    /* A remount also resumes the draft's unresolved 409 conflict and the
       request key of its last save attempt: saving the note again still shows
       what the other agent saved, and a retry after a lost response replays
       the stored call instead of being refused as stale. */
    const [conflict, setConflict] = useState(() => initialDraft?.conflict ?? null);
    const [notice, setNotice] = useState('');
    const [focusRequest, setFocusRequest] = useState(0);
    const savingRef = useRef(false);
    const requestRef = useRef(initialDraft?.request ?? null);
    /* Mirrors requestRef so the page's draft registry keeps the key. */
    const [pendingRequest, setPendingRequest] = useState(() => initialDraft?.request ?? null);
    const dateFieldId = `scheme-follow-up-${row.task_id}`;

    const data = detailQ.data;
    const task = data?.task || row;
    const accounts = data?.accounts || [];
    const events = data?.call_history || [];
    const customerContext = data?.customer_profile || null;
    const lifetime = customerContext?.lifetime || null;
    /* Eligible sale bills (owner decision OQ-14). A failed part is
       "Unavailable right now", never zero. */
    const purchase = customerContext?.purchase_history || null;
    const eligibleCount = Number(purchase?.eligible_bill_count) || 0;
    let eligibleText = '—';
    if (purchase?.status && purchase.status !== 'ok') eligibleText = 'Unavailable right now';
    else if (purchase?.status === 'ok') {
        eligibleText = eligibleCount === 0 ? 'No eligible sale bill'
            : `${metricValue(purchase.eligible_bill_count)} ${eligibleCount === 1 ? 'bill' : 'bills'} · ${amountValue(purchase.eligible_net)}`
                + `${purchase.last_bill?.purchase_date ? ` · last ${formatDate(purchase.last_bill.purchase_date)}` : ''}`;
    }
    /* OB-30 (owner decision 20-Sep-2026, batch 13): the richer meta line under
       the customer name. Both figures come from the calling-context payload
       this profile already read — the eligible-bill count is the very field
       rendered as "Eligible purchases" below, and "Customer since" is the
       creation date of that showroom's customer ID, with the OLDEST linked
       showroom's date leading (OWNER_DECISIONS batch 10, OB-18 (2)). Neither
       adds a query. An absent figure reads "Not available": never a zero and
       never a blank. Nothing here is outside the viewer's Customer 360 scope —
       the whole calling context is already scoped, and the line carries no
       contact detail, so masking is untouched. */
    const eligibleBillsMeta = purchase?.status === 'ok' && hasValue(purchase.eligible_bill_count)
        ? `${metricValue(purchase.eligible_bill_count)} eligible ${Number(purchase.eligible_bill_count) === 1 ? 'bill' : 'bills'}`
        : 'Eligible bills not available';
    const customerSince = customerContext?.customer_since || null;
    /* OB-30 asks for DD-Mon-YYYY "like the rest of the app": that is the shared
       prettyDate ("15-Jun-2021"). This page's own DATE_FORMATTER prints
       "15 Jun 2021" everywhere else and is deliberately left alone — changing
       every date on the Calling workspace is not this item's scope. */
    const customerSinceMeta = customerSince?.date
        ? `Customer since ${prettyDate(customerSince.date)}${customerSince.branch_code ? ` · ${customerSince.branch_code}` : ''}`
        : 'Customer since not available';
    /* Totals are restricted to the viewer's access unless the server says the
       scope is the whole business — never label them as full lifetime. */
    const withinAccess = Boolean(customerContext) && customerContext.access_scope !== 'full_business';
    const editable = data?.editable ?? false;
    const restricted = isRestricted(task);
    const selectedResult = status ? resultOfStatus(status) : resultChoice;

    const liveBasis = taskBasis(task);
    const dirty = remark.trim() !== ''
        || status !== basis.status
        || followUpDate !== basis.followUpDate;
    const label = customerLabel(row);

    /* A detail refetch (own save, Review latest, a remount after staleTime)
       must never wipe a note being typed. A clean form follows the server. A
       dirty form keeps both the draft and the event it was based on, so saving
       it after someone else's update returns 409 instead of silently landing
       on top of their outcome. A clean form never steps back either: a save
       sets the basis to its own event before the detail refetch returns, and
       a slow, failed or already in-flight refetch (or a cached detail older
       than the queue row) must not revert the status or the basis. */
    useEffect(() => {
        if (dirty) return;
        if (isOlderBasis(liveBasis, basis)) return;
        const changed = basis.status !== liveBasis.status
            || basis.followUpDate !== liveBasis.followUpDate
            || basis.latestEventId !== liveBasis.latestEventId;
        setStatus(liveBasis.status);
        setResultChoice(resultOfStatus(liveBasis.status));
        setFollowUpDate(liveBasis.followUpDate);
        setRemark('');
        if (changed) {
            setBasis(liveBasis);
            setFormError('');
            setFieldErrors({});
        }
        setConflict((current) => (
            current && hasValue(current.event_id) && Number(current.event_id) === liveBasis.latestEventId
                ? null
                : current
        ));
    }, [row.task_id, liveBasis.status, liveBasis.followUpDate, liveBasis.latestEventId, dirty]);

    /* The page keeps the whole draft, not just a flag. Unmounting does not
       clear it: only a clean form, a successful save or Discard does. */
    useEffect(() => {
        onDraftChange?.(row.task_id, dirty ? { label, remark, status, resultChoice, followUpDate, basis, conflict, request: pendingRequest } : null);
    }, [row.task_id, dirty, label, remark, status, resultChoice, followUpDate, basis, conflict, pendingRequest, onDraftChange]);

    /* Move focus to the invalid date control after its error has rendered. */
    useEffect(() => {
        if (!focusRequest) return;
        const input = document.getElementById(dateFieldId);
        const control = input?.closest('.date-display-input-wrap') || input;
        control?.focus();
    }, [focusRequest, dateFieldId]);

    const dial = () => {
        if (restricted) return;
        const phone = String(task.mobile || '').replace(/[^\d+]/g, '');
        if (!phone) {
            toast.error('This customer does not have a callable mobile number.');
            return;
        }
        window.location.assign(`tel:${phone}`);
    };

    const changeStatus = (nextStatus) => {
        setStatus(nextStatus);
        if (!FOLLOW_UP_STATUSES.has(nextStatus)) setFollowUpDate('');
        setFormError('');
        setNotice('');
        setFieldErrors({});
    };
    /* Step 1. An unreached result is the whole call; Connected and No call
       wait for step 2 unless the current outcome already fits. */
    const changeResult = (nextResult) => {
        setResultChoice(nextResult || '');
        if (!nextResult) { changeStatus(''); return; }
        if (!['connected', 'none'].includes(nextResult)) { changeStatus(nextResult); return; }
        changeStatus(resultOfStatus(status) === nextResult ? status : '');
    };

    const changeFollowUpDate = (value) => {
        setFollowUpDate(value);
        setFieldErrors({});
        setNotice('');
    };

    const changeRemark = (value) => {
        setRemark(value);
        setNotice('');
    };

    const showDateError = (message) => {
        setFieldErrors({ followUpDate: message });
        setFocusRequest((count) => count + 1);
    };

    const reviewLatest = async () => {
        setFormError('');
        const refreshed = await detailQ.refetch();
        const latestTask = refreshed?.data?.task;
        if (refreshed?.isError || !latestTask) {
            setFormError('Could not load the latest call. Try again.');
            return;
        }
        /* The other agent's call is now the basis. This agent's draft stays,
           and the next save gets a fresh request key. */
        setBasis(taskBasis(latestTask));
        setConflict(null);
        setNotice('Latest call loaded. Your note is kept; save again when ready.');
        requestRef.current = null;
        setPendingRequest(null);
    };

    const saveCall = async (event) => {
        event.preventDefault();
        if (savingRef.current) return;
        if (!status) {
            setFormError(selectedResult === 'connected' ? 'Choose what the customer decided on the call.'
                : selectedResult === 'none' ? 'Choose Paid / resolved or Reset to pending.' : 'Choose the call result.');
            return;
        }
        if (restricted && resultOfStatus(status) !== 'none') {
            setFormError('This customer asked not to be contacted, so no call can be logged. Record a payment or a reset instead.');
            return;
        }
        if (status === 'do_not_contact' && !remark.trim()) {
            setFormError('Enter why the customer asked not to be contacted.');
            return;
        }
        const takesDate = FOLLOW_UP_STATUSES.has(status);
        if (status === 'follow_up' && !followUpDate) {
            setFormError('');
            showDateError('Choose a follow-up date for Follow-up status.');
            return;
        }
        if (takesDate && followUpDate && followUpDate < todayIso()) {
            setFormError('');
            showDateError('Choose today or a later follow-up date.');
            return;
        }

        savingRef.current = true;
        setSaving(true);
        setFormError('');
        setFieldErrors({});
        setNotice('');
        try {
            const [callResult, customerOutcome] = STATUS_SPLIT[status] || ['', ''];
            const body = requestBody(requestRef, {
                status,
                callResult: callResult === 'none' ? null : callResult,
                customerOutcome: customerOutcome || null,
                remark: remark.trim() || undefined,
                followUpDate: takesDate ? followUpDate || undefined : undefined,
                expectedLatestEventId: basis.latestEventId,
            });
            /* The page's draft registry keeps this key until the save settles. */
            setPendingRequest(requestRef.current);
            const result = await schemeCallingApi.recordCall(row.task_id, body);
            requestRef.current = null;
            setPendingRequest(null);
            const saved = taskBasis({
                call_status: result?.task?.call_status || status,
                call_result: result?.task?.call_result,
                customer_outcome: result?.task?.customer_outcome,
                follow_up_date: result?.task?.follow_up_date,
                latest_event_id: result?.task?.latest_event_id ?? result?.event?.event_id,
            });
            /* The saved call goes into the detail cache at once, so the form,
               the header pill and a slow or failed refetch all agree with it.
               A replay can return an event older than one already cached;
               the newer cached state is kept. */
            queryClient.setQueryData(detailKey, (current) => (
                current?.task && !isOlderBasis(saved, taskBasis(current.task))
                    ? {
                        ...current,
                        task: {
                            ...current.task,
                            call_status: result?.task?.call_status || current.task.call_status,
                            call_result: result?.task?.call_result ?? null,
                            customer_outcome: result?.task?.customer_outcome ?? null,
                            follow_up_date: saved.followUpDate || null,
                            latest_event_id: saved.latestEventId,
                        },
                    }
                    : current
            ));
            setBasis(saved);
            setStatus(saved.status);
            setResultChoice(resultOfStatus(saved.status));
            setFollowUpDate(saved.followUpDate);
            setRemark('');
            setConflict(null);
            onDraftChange?.(row.task_id, null);
            toast.success(result?.replayed ? 'This call update was already saved.'
                : result?.contact_restriction_changed ? 'Call saved · customer marked do not contact.' : 'Call result and remark saved.');
            await Promise.all([detailQ.refetch(), onSaved?.(row.task_id)]);
        } catch (error) {
            const response = error?.response;
            if (response?.status === 409 && response.data?.code === 'stale_call_state') {
                setConflict(response.data.latest_event || {});
                toast.error('Another agent updated this account.');
            } else if (response?.status === 409 && response.data?.code === 'contact_restricted') {
                requestRef.current = null;
                setPendingRequest(null);
                const message = 'This customer asked not to be contacted, so the call was not saved. A payment or a reset can still be recorded.';
                setFormError(message);
                toast.error(message);
                detailQ.refetch();
            } else {
                if (response?.status === 409) {
                    requestRef.current = null;
                    setPendingRequest(null);
                }
                const message = apiErrorDetail(error, 'Could not save this call update.');
                if (response?.data?.field === 'followUpDate') showDateError(message);
                else setFormError(message);
                toast.error(message);
            }
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    if (detailQ.loading) return <DetailState />;
    if (detailQ.error) return <DetailState error={detailQ.error} onRetry={detailQ.refetch} />;
    if (!data) return <DetailState error="Profile data is unavailable." onRetry={detailQ.refetch} />;

    const dateHint = status === 'follow_up'
        ? 'Required. Today or later, India time.'
        : status === 'payment_promised'
            ? 'Optional. Today or later, India time.'
            : 'Used for Callback requested or Kitty payment promised.';
    const resultOptions = restricted ? CALL_RESULT_OPTIONS.filter((item) => item.value === 'none') : CALL_RESULT_OPTIONS;
    const outcomeOptions = selectedResult === 'connected' ? CONNECTED_OUTCOME_OPTIONS
        : selectedResult === 'none' ? NO_CALL_OUTCOME_OPTIONS : [];

    return (
        <div className="scheme-call-profile">
            <section className="scheme-call-profile__identity" aria-label="Customer and scheme summary">
                <div>
                    <span className="scheme-call-eyebrow">CUSTOMER PROFILE</span>
                    <h3>{customerLabel(task)}</h3>
                    <p>
                        ID {task.customer_id || '—'} · {task.showroom_code || 'Showroom not set'} · {task.mobile || 'Mobile not set'}
                    </p>
                    {/* OB-30: the richer meta line. It wraps rather than pushing the
                        row into a horizontal scroll at 390px. */}
                    {customerContext && (
                        <p className="scheme-call-profile__meta">
                            <span>{eligibleBillsMeta}</span>
                            <span>{customerSinceMeta}</span>
                        </p>
                    )}
                </div>
                <div className="scheme-call-profile__actions">
                    <StatusPill value={task.call_status} event={task} />
                    <RestrictionBadge row={task} />
                    <AppButton variant="secondary" size="sm" icon={<IconPhone size={14} />} onClick={dial} disabled={restricted}>
                        Call customer
                    </AppButton>
                </div>
            </section>
            {restricted && (
                <div className="scheme-call-notice is-warning" role="status">
                    {restrictionLabel(task)}{task.contact_restriction?.reason ? `: ${task.contact_restriction.reason}` : ''}.
                    {' '}The customer asked not to be contacted, so calling is off. A counter payment (Paid / resolved) or a reset can still be recorded.
                </div>
            )}

            <div className="scheme-call-profile__summary">
                <dl>
                    <div><dt>Current account</dt><dd>{task.account_number || '—'}</dd></div>
                    <div><dt>Group</dt><dd>{task.scheme_group_id || '—'}</dd></div>
                    <div><dt>Scheme RSO</dt><dd>{task.rso_name || 'Not set'}{task.rso_emp_code ? ` · EMP ${task.rso_emp_code}` : ''}</dd></div>
                    <div><dt>Installment amount</dt><dd title={amountTitle(task.installment_amount)}>{amountValue(task.installment_amount)}</dd></div>
                    <div><dt>{MATURITY_AMOUNT_LABEL}</dt><dd title={maturityAmountTitle(task.maturity_amount)}>{amountValue(task.maturity_amount)}</dd></div>
                    <div><dt>Pending installments</dt><dd>{hasValue(task.pending_installments) ? fullN(task.pending_installments) : '—'}</dd></div>
                </dl>
            </div>

            {customerContext && (
                <section className="scheme-call-customer360" aria-label="Purchases and linked records">
                    <header>
                        <div>
                            <span className="scheme-call-eyebrow">CUSTOMER 360</span>
                            {/* OB-03 (owner, 20-Sep-2026): the block heading is
                                "Purchases and linked records" — it carries both the
                                eligible purchases and the linked payment-document
                                records, so the old "Linked invoice records" title
                                described only half of it. The accessible name follows
                                the visible heading; the "Linked invoice records"
                                metric below keeps its own, narrower label. */}
                            <h4>Purchases and linked records</h4>
                        </div>
                        <div className="scheme-call-profile__actions">
                            {withinAccess && (
                                <span
                                    className="scheme-call-pill is-info"
                                    title="Totals cover only the linked bills within your access, not full-business lifetime totals."
                                >
                                    Within your access
                                </span>
                            )}
                            {/* The calling context loads only for a customer inside the
                                viewer's Customer 360 scope (the same policy, OQ-05),
                                so every viewer who sees this block may open the profile. */}
                            <AppButton
                                variant="secondary"
                                size="sm"
                                onClick={() => navigate(`/crm/customer/${task.branch_id}/${task.customer_id}`)}
                            >
                                Open full Customer 360
                            </AppButton>
                        </div>
                    </header>
                    {/* Owner decision OQ-14: only sale bills are bills. Eligible
                        purchases count sale bills only; the linked totals come from
                        payment documents, so an advance or booking payment with an
                        invoice number is one of those records. */}
                    {customerContext.stale === true && (
                        <p className="scheme-call-notice" role="status">
                            {customerContext.bills_as_of
                                ? `Bill figures last refreshed ${formatDateTime(customerContext.bills_as_of)} and may be out of date.`
                                : 'The last bill refresh is not recorded, so bill figures may be out of date.'}
                        </p>
                    )}
                    <dl>
                        <div><dt>Eligible purchases</dt><dd title={purchase?.status === 'ok' ? amountTitle(purchase.eligible_net) : undefined}>{eligibleText}</dd></div>
                        {lifetime && (
                            <>
                                <div><dt>Linked invoice records</dt><dd>{metricValue(lifetime.total_bills)}</dd></div>
                                <div><dt>Linked gross</dt><dd title={amountTitle(lifetime.lifetime_gross)}>{amountValue(lifetime.lifetime_gross)}</dd></div>
                                <div><dt>Linked returns</dt><dd title={amountTitle(lifetime.lifetime_return)}>{amountValue(lifetime.lifetime_return)}</dd></div>
                                <div><dt>Linked net</dt><dd title={amountTitle(lifetime.lifetime_net)}>{amountValue(lifetime.lifetime_net)}</dd></div>
                                <div><dt>First linked record</dt><dd>{formatDate(lifetime.first_purchase)}</dd></div>
                                <div><dt>Latest linked record</dt><dd>{formatDate(lifetime.last_purchase)}</dd></div>
                            </>
                        )}
                    </dl>
                    {!lifetime && <div className="scheme-call-inline-empty">Linked invoice totals are unavailable right now.</div>}
                    <p className="scheme-call-notice">
                        Eligible purchases count sale bills only. Linked invoice records come from payment documents, so advance or booking payments with an invoice number are included.
                    </p>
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
                        <form className="scheme-call-form" onSubmit={saveCall} noValidate aria-busy={saving || undefined}>
                            <h4>Update current month</h4>
                            <div className="scheme-call-form__fields">
                                <AppDropdown
                                    label="1 · Call result"
                                    value={selectedResult}
                                    onChange={changeResult}
                                    options={resultOptions}
                                    allowClear={false}
                                    searchable={false}
                                    placeholder="Choose the call result"
                                    hint={restricted ? 'Calls are off for this customer.' : 'What happened on the line.'}
                                    required
                                />
                                <AppDropdown
                                    label={selectedResult === 'none' ? '2 · Record' : '2 · Customer outcome'}
                                    value={outcomeOptions.length ? status : ''}
                                    onChange={changeStatus}
                                    options={outcomeOptions}
                                    allowClear={false}
                                    searchable={false}
                                    disabled={!outcomeOptions.length}
                                    placeholder={outcomeOptions.length ? 'Choose the outcome' : 'Not needed: the call did not reach the customer'}
                                    hint={status === 'do_not_contact' ? 'Saving marks the customer do not contact for every call. Say why in the remark.' : undefined}
                                    required={outcomeOptions.length > 0}
                                />
                                <AppDatePicker
                                    id={dateFieldId}
                                    label="Follow-up Date"
                                    value={followUpDate}
                                    onChange={changeFollowUpDate}
                                    min={todayIso()}
                                    disabled={!FOLLOW_UP_STATUSES.has(status)}
                                    error={fieldErrors.followUpDate}
                                    hint={dateHint}
                                />
                                <AppTextarea
                                    className="scheme-call-form__remark"
                                    label={status === 'do_not_contact' ? 'Remark · why the customer asked not to be contacted' : 'Remark'}
                                    value={remark}
                                    onChange={changeRemark}
                                    maxLength={2000}
                                    rows={3}
                                    required={status === 'do_not_contact'}
                                    hint="Call notes are added to history and are not overwritten."
                                    placeholder="Payment promise, reason, or next action"
                                />
                            </div>
                            {conflict && (
                                <div className="scheme-call-notice is-warning" role="alert">
                                    <strong>Another agent updated this account.</strong>
                                    {' '}{conflictSummary(conflict)}
                                    {' '}Your note is kept. Review the latest call, then save again.
                                    {' '}
                                    <AppButton
                                        variant="secondary"
                                        size="sm"
                                        onClick={reviewLatest}
                                        loading={detailQ.isFetching}
                                    >
                                        Review latest
                                    </AppButton>
                                </div>
                            )}
                            {notice && <p className="scheme-call-notice is-info" role="status">{notice}</p>}
                            {formError && <p className="scheme-call-form__error" role="alert">{formError}</p>}
                            <div className="scheme-call-form__actions">
                                <AppButton
                                    type="submit"
                                    variant={status === 'do_not_contact' ? 'danger' : 'primary'}
                                    size="md"
                                    loading={saving}
                                    disabled={Boolean(conflict) || saving}
                                >
                                    Save call update
                                </AppButton>
                            </div>
                        </form>
                    ) : (
                        <div className="scheme-call-readonly" role="note">
                            Previous months are read-only. Their complete call history remains available here.
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
};

export default function SchemeCalling() {
    const location = useLocation();
    const navigate = useNavigate();
    const customerFocus = location.state?.customerFocus;
    /* Links may preselect the installment and callback filters in the URL
       (the Customer MIS "Kitty with pending installments" link sets
       ?dueStatus=pending). Only listed values apply; a customer focus hand-off
       keeps its own defaults. */
    const [searchParams] = useSearchParams();
    const linkedDueStatus = DUE_OPTIONS.some((item) => item.value === searchParams.get('dueStatus')) ? searchParams.get('dueStatus') : null;
    const linkedCallbackStatus = CALLBACK_OPTIONS.some((item) => item.value && item.value === searchParams.get('callbackStatus'))
        ? searchParams.get('callbackStatus') : null;
    usePageHeaderSet({
        label: 'CRM',
        title: 'Scheme Calling',
        tag: 'Collect pending scheme installments before the draw date and preserve every monthly call attempt.',
    });

    const defaultMonth = useMemo(currentMonth, []);
    const searchRef = useRef(null);
    const [cycleMonth, setCycleMonth] = useState(defaultMonth);
    const [branchId, setBranchId] = useState(customerFocus?.branchId ? String(customerFocus.branchId) : '');
    const [customerId, setCustomerId] = useState(customerFocus?.customerId || '');
    const [rso, setRso] = useState('');
    const [callStatus, setCallStatus] = useState('');
    const [dueStatus, setDueStatus] = useState(customerFocus ? 'all' : (linkedDueStatus || 'pending'));
    /* Promised callbacks: '' (all accounts), 'due_today' or 'overdue'. Current month only. */
    const [callbackStatus, setCallbackStatus] = useState(customerFocus?.callbackStatus || linkedCallbackStatus || '');
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [page, setPage] = useState(1);
    const [expanded, setExpanded] = useState(new Set());
    const [exporting, setExporting] = useState(false);
    const exportingRef = useRef(false);

    /* Unsaved call drafts by task id: { label, remark, status, followUpDate,
       basis }. The registry outlives a mounted profile, so a remount resumes
       the note; an entry goes only when its form is clean again, saved, or
       discarded here. A ref so guards read it synchronously; draftCount
       re-renders the freshness copy and pauses background list refreshes. */
    const draftsRef = useRef(new Map());
    const [draftCount, setDraftCount] = useState(0);
    const [pendingDiscard, setPendingDiscard] = useState(null);
    const hasDrafts = draftCount > 0;

    const handleDraftChange = useCallback((taskId, draft) => {
        const drafts = draftsRef.current;
        const before = drafts.size;
        if (draft) drafts.set(taskId, draft);
        else drafts.delete(taskId);
        if (drafts.size !== before) setDraftCount(drafts.size);
    }, []);

    const getDraft = useCallback((taskId) => draftsRef.current.get(taskId) || null, []);

    /* Run `apply` now, or ask first when it would discard an unsaved note.
       `cancel` restores whatever the blocked action had already changed. */
    const guardDrafts = (apply, consequence, taskIds = null, cancel = null) => {
        const drafts = draftsRef.current;
        const affected = (taskIds || [...drafts.keys()]).filter((id) => drafts.has(id));
        if (!affected.length) {
            apply();
            return;
        }
        setPendingDiscard({
            apply,
            cancel,
            taskIds: affected,
            names: affected.map((id) => drafts.get(id)?.label || 'this account'),
            consequence: consequence(affected.length > 1),
        });
    };

    const confirmDiscard = () => {
        const pending = pendingDiscard;
        setPendingDiscard(null);
        if (!pending) return;
        pending.taskIds.forEach((id) => draftsRef.current.delete(id));
        setDraftCount(draftsRef.current.size);
        pending.apply();
    };

    const cancelDiscard = () => {
        const pending = pendingDiscard;
        setPendingDiscard(null);
        pending?.cancel?.();
    };

    const collapseAll = () => setExpanded(new Set());

    /* A filter change clears the expanded profiles, so it is guarded before
       the value changes; Cancel leaves both the filter and the note as they were. */
    const changeFilter = (current, apply) => (value) => {
        if (String(value ?? '') === String(current ?? '')) return;
        guardDrafts(() => {
            collapseAll();
            apply(value);
        }, DISCARD_CONSEQUENCE.filters);
    };

    const guardedFilterAction = (apply) => () => guardDrafts(() => {
        collapseAll();
        apply();
    }, DISCARD_CONSEQUENCE.filters);

    /* Typing in Search is never interrupted. Only the debounced commit changes
       the queue, so the commit is what asks before discarding a note; Cancel
       puts the text back to the applied search. While another discard question
       is open the commit waits, then runs again when it closes. */
    useEffect(() => {
        const next = search.trim();
        if (next === debouncedSearch || pendingDiscard) return undefined;
        const timer = window.setTimeout(() => {
            guardDrafts(() => {
                collapseAll();
                setDebouncedSearch(next);
            }, DISCARD_CONSEQUENCE.filters, null, () => setSearch(debouncedSearch));
        }, 300);
        return () => window.clearTimeout(timer);
    }, [search, debouncedSearch, pendingDiscard]);

    useEffect(() => {
        setPage(1);
        setExpanded(new Set());
    }, [cycleMonth, branchId, rso, callStatus, dueStatus, callbackStatus, debouncedSearch, customerId]);

    /* An unsaved call note guards every way out: reload or close (the
       browser's own prompt) and in-app links, sidebar included, which ask in
       the same dialog as a filter change (never window.confirm). */
    useLeaveGuard({
        active: hasDrafts,
        onNavigate: (to) => guardDrafts(() => navigate(to), DISCARD_CONSEQUENCE.leave),
    });

    /* Callback filters compare with today, so they apply to the current month only. */
    const activeCallbackStatus = cycleMonth === defaultMonth ? callbackStatus : '';
    const listParams = useMemo(() => ({
        cycleMonth,
        branchId,
        rso,
        callStatus,
        dueStatus,
        callbackStatus: activeCallbackStatus,
        q: debouncedSearch,
        customerId: branchId ? customerId : '',
        page,
    }), [cycleMonth, branchId, rso, callStatus, dueStatus, activeCallbackStatus, debouncedSearch, page, customerId]);

    const listQ = useApiQuery(
        ['crm', 'scheme-calling', 'list', listParams],
        /* One register route; callbackStatus, when set, narrows it to promised callbacks. */
        () => schemeCallingApi.list(listParams),
        {
            staleTime: 0,
            /* A background refetch can drop the row being edited from the
               filtered queue, so it pauses while any note is unsaved. */
            refetchInterval: hasDrafts ? false : 60_000,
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

    const refreshAll = () => {
        listQ.refetch();
        optionsQ.refetch();
    };
    useAutoRefresh(() => {
        if (draftsRef.current.size) {
            optionsQ.refetch();
            return;
        }
        refreshAll();
    });

    const manualRefresh = () => {
        if (!draftsRef.current.size) {
            refreshAll();
            return;
        }
        guardDrafts(() => {
            collapseAll();
            refreshAll();
        }, DISCARD_CONSEQUENCE.refresh);
    };

    const afterSave = (taskId) => {
        /* Another expanded account may still hold an unsaved note, and a list
           refetch could remove its row; the queue refreshes once none remain. */
        const othersDirty = [...draftsRef.current.keys()].some((id) => id !== taskId);
        return othersDirty ? undefined : listQ.refetch();
    };

    const changeExpanded = (next, meta) => {
        if (meta && meta.expanded === false && draftsRef.current.has(meta.id)) {
            guardDrafts(() => setExpanded(next), DISCARD_CONSEQUENCE.collapse, [meta.id]);
            return;
        }
        setExpanded(next);
    };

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

    const activeFilters = [
        customerId && branchId ? { key: 'customer', label: `Customer ID: ${customerId}`, onRemove: guardedFilterAction(() => setCustomerId('')) } : null,
        search ? {
            key: 'search',
            label: `Search: ${search}`,
            onRemove: guardedFilterAction(() => { setSearch(''); setDebouncedSearch(''); }),
        } : null,
        branchId ? {
            key: 'branch',
            label: `Showroom: ${showroomOptions.find((item) => item.value === branchId)?.label || branchId}`,
            onRemove: guardedFilterAction(() => { setBranchId(''); setRso(''); }),
        } : null,
        rso ? {
            key: 'rso',
            label: `RSO: ${rsoOptions.find((item) => item.value === rso)?.label || rso}`,
            onRemove: guardedFilterAction(() => setRso('')),
        } : null,
        callStatus ? {
            key: 'callStatus',
            label: `Call: ${statusMeta(callStatus).label}`,
            onRemove: guardedFilterAction(() => setCallStatus('')),
        } : null,
        activeCallbackStatus ? {
            key: 'callbackStatus',
            label: `Callbacks: ${CALLBACK_OPTIONS.find((item) => item.value === activeCallbackStatus)?.label || activeCallbackStatus}`,
            onRemove: guardedFilterAction(() => setCallbackStatus('')),
        } : null,
        dueStatus !== 'pending' ? {
            key: 'dueStatus',
            label: `Installments: ${DUE_OPTIONS.find((item) => item.value === dueStatus)?.label || dueStatus}`,
            onRemove: guardedFilterAction(() => setDueStatus('pending')),
        } : null,
        cycleMonth !== defaultMonth ? {
            key: 'cycleMonth',
            label: `Month: ${prettyMonth(cycleMonth)}`,
            onRemove: guardedFilterAction(() => setCycleMonth(defaultMonth)),
        } : null,
    ].filter(Boolean);

    const resetFilters = () => {
        if (!activeFilters.length) return;
        guardDrafts(() => {
            setCustomerId('');
            setCycleMonth(defaultMonth);
            setBranchId('');
            setRso('');
            setCallStatus('');
            setDueStatus('pending');
            setCallbackStatus('');
            setSearch('');
            setDebouncedSearch('');
            setPage(1);
            collapseAll();
        }, DISCARD_CONSEQUENCE.filters);
    };

    /* Every page of the applied queue — the same register, filters and
       callback sub-route as the table — in the server's fixed 15-row pages.
       fetchAllPages fails the export if the total moves between pages, so a
       queue that changes mid-export never downloads as complete. The file's
       coverage and source refresh come from the export's own first page.
       Exporting changes no filter, so open call notes are untouched. */
    const exportTotal = Number(data?.total) || 0;
    const exportQueue = async () => {
        if (exportingRef.current || !exportTotal) return;
        exportingRef.current = true;
        setExporting(true);
        const applied = { ...listParams };
        delete applied.page;
        const optionLabel = (list, value, fallback) => (value ? list.find((item) => item.value === value)?.label || value : fallback);
        const filters = [
            ['Calling month', `${prettyMonth(applied.cycleMonth)} (${applied.cycleMonth})`],
            ['Showroom', optionLabel(showroomOptions, applied.branchId, 'All showrooms')],
            ['Scheme RSO', optionLabel(rsoOptions, applied.rso, 'All RSOs')],
            ['Installment status', optionLabel(DUE_OPTIONS, applied.dueStatus, 'All installment states')],
            ['Call status', optionLabel(STATUS_OPTIONS, applied.callStatus, 'All call statuses')],
            ['Callbacks', applied.cycleMonth === defaultMonth
                ? optionLabel(CALLBACK_OPTIONS, applied.callbackStatus, 'All accounts') : 'Current month only; not applied'],
            ['Search', applied.q || 'None'],
            ['Customer ID', applied.customerId || null],
        ];
        const tid = toast.loading(`Preparing ${fullN(exportTotal)} accounts…`);
        let firstPage = null;
        try {
            const all = await fetchAllPages(async ({ page: exportPage }) => {
                const params = { ...applied, page: exportPage };
                const response = await schemeCallingApi.list(params);
                firstPage ??= response;
                return response;
            });
            const meta = {
                report: 'Scheme calling queue',
                scope: 'Scheme accounts within your access',
                filters,
                dateBasis: 'Calling month register; enrolment, maturity, payment, draw and follow-up dates are calendar dates; installment status and callbacks compare with today in India time',
                timezone: BUSINESS_TIME_ZONE,
                asOf: firstPage?.sync?.finished_at || 'Last source refresh not available',
                coverage: coverageText(firstPage?.coverage),
                notes: [['Contact details', 'Mobile numbers as shown on screen for your role']],
            };
            const callbackPart = applied.callbackStatus ? `-callbacks-${applied.callbackStatus}` : '';
            downloadCsv(`scheme-calling-${applied.cycleMonth}${callbackPart}-${todayIso()}.csv`, toReportCsv(meta, all.rows, EXPORT_COLUMNS));
            toast.success(`${fullN(all.rows.length)} accounts downloaded.`, { id: tid });
        } catch (error) {
            toast.error(apiErrorDetail(error, 'Could not prepare the download.'), { id: tid });
        } finally {
            exportingRef.current = false;
            setExporting(false);
        }
    };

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
            header: 'MATURITY AMT · JEWELDB',
            align: 'right',
            render: (row) => <strong title={maturityAmountTitle(row.maturity_amount)}>{amountValue(row.maturity_amount)}</strong>,
        },
        { key: 'callStatus', header: 'CALL STATUS', render: (row) => <CallStatusCell row={row} /> },
    ], []);

    const mobileCard = (row) => ({
        title: <CustomerCell row={row} />,
        meta: `${row.showroom_code || 'No showroom'} · Group ${row.scheme_group_id || '—'} · A/C ${row.account_number || '—'}`,
        fields: [
            { key: 'pending', label: 'Installment status', value: <DuePill row={row} /> },
            { key: 'draw', label: 'Draw date', value: formatDate(row.draw_date) },
            { key: 'paid', label: 'Paid / total', value: installmentText(row.paid_installments, row.total_installments) },
            { key: 'rso', label: 'Scheme RSO', value: row.rso_name || 'Not set' },
            { key: 'status', label: 'Call status', value: <CallStatusCell row={row} /> },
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
                onApply={() => {
                    if (page === 1) return;
                    guardDrafts(() => {
                        collapseAll();
                        setPage(1);
                    }, DISCARD_CONSEQUENCE.page);
                }}
                mobileTitle="Scheme calling filters"
                keyboardShortcut="/"
                shortcutFocusRef={searchRef}
                actions={(
                    <>
                        <AppButton
                            variant="secondary"
                            size="md"
                            icon={<IconDownload size={14} />}
                            loading={exporting}
                            disabled={exporting || !exportTotal}
                            onClick={exportQueue}
                        >
                            Export CSV
                        </AppButton>
                        <AppButton
                            variant="secondary"
                            size="md"
                            icon={<IconRefresh size={14} />}
                            loading={listQ.isFetching || optionsQ.isFetching}
                            onClick={manualRefresh}
                        >
                            Refresh
                        </AppButton>
                    </>
                )}
            >
                <AppInput
                    ref={searchRef}
                    className="scheme-call-filter-search"
                    label="Search"
                    value={search}
                    onChange={(value) => setSearch(value)}
                    placeholder="Customer, mobile, group or account"
                    prefix={<IconSearch size={14} />}
                    type="search"
                    aria-keyshortcuts="/"
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Calling Month"
                    value={cycleMonth}
                    onChange={changeFilter(cycleMonth, (value) => {
                        setCycleMonth(value);
                        if (value !== defaultMonth) setCallbackStatus('');
                    })}
                    options={cycleOptions}
                    allowClear={false}
                    searchable
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Showroom"
                    value={branchId}
                    onChange={changeFilter(branchId, (value) => { setBranchId(value); setRso(''); })}
                    options={showroomOptions}
                    allowClear={false}
                    searchable
                    loading={optionsQ.loading}
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Scheme RSO"
                    value={rso}
                    onChange={changeFilter(rso, setRso)}
                    options={rsoOptions}
                    allowClear={false}
                    searchable
                    loading={optionsQ.loading}
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Installment Status"
                    value={dueStatus}
                    onChange={changeFilter(dueStatus, setDueStatus)}
                    options={DUE_OPTIONS}
                    allowClear={false}
                    searchable={false}
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Call Status"
                    value={callStatus}
                    onChange={changeFilter(callStatus, setCallStatus)}
                    options={callStatusOptions}
                    allowClear={false}
                    searchable={false}
                />
                <AppDropdown
                    className="scheme-call-filter-control"
                    label="Callbacks"
                    value={activeCallbackStatus}
                    onChange={changeFilter(activeCallbackStatus, setCallbackStatus)}
                    options={CALLBACK_OPTIONS}
                    allowClear={false}
                    searchable={false}
                    disabled={cycleMonth !== defaultMonth}
                    hint={cycleMonth !== defaultMonth ? 'Current month only' : "This month's register only"}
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
                        {hasValue(kpis.callbacks_due_today) && (
                            <span title="Includes a callback promised last month for a day of this month while this month has no call yet.">
                                Callbacks: {fullN(kpis.callbacks_due_today)} due today · {fullN(kpis.callbacks_overdue)} overdue
                            </span>
                        )}
                        <span>
                            Auto-refresh: {hasDrafts ? 'paused while a call note is unsaved' : 'every 60 seconds and on focus'}
                        </span>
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
                    onExpandedChange={changeExpanded}
                    isRowExpandable={(row) => hasValue(row.task_id)}
                    expandLabel={(row) => `${customerLabel(row)} scheme profile`}
                    renderExpandedRow={(row) => (
                        <SchemeCallingProfile
                            row={row}
                            onSaved={afterSave}
                            onDraftChange={handleDraftChange}
                            getDraft={getDraft}
                        />
                    )}
                    minRows={PAGINATION_PAGE_SIZE}
                    pagination={data ? {
                        page: data.page,
                        pageCount: data.pages,
                        totalRecords: data.total,
                        onChange: (nextPage) => guardDrafts(() => {
                            collapseAll();
                            setPage(nextPage);
                        }, DISCARD_CONSEQUENCE.page),
                        loading: listQ.isFetching,
                        ariaLabel: 'Scheme calling queue pagination',
                    } : null}
                />
            </section>

            <ConfirmDialog
                open={Boolean(pendingDiscard)}
                title="Discard unsaved call note?"
                message={pendingDiscard ? `${draftSubject(pendingDiscard.names)} ${pendingDiscard.consequence}` : ''}
                confirmLabel="Discard"
                cancelLabel="Cancel"
                tone="danger"
                onConfirm={confirmDiscard}
                onCancel={cancelDiscard}
                fallbackFocusRef={searchRef}
            />
        </PageContainer>
    );
}
