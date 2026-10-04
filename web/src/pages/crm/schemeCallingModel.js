/* Scheme Calling: everything that turns the calling list, an opened account
 * and the summary into words (owner request 2-Oct-2026: only open accounts
 * with a pending installment, pending amount per showroom and per RSO, and
 * the collection of each month, on one page).
 *
 * Pure functions only: no React, no CSS, no request. SchemeCalling.jsx,
 * components/SchemeCallPanel.jsx and components/SchemeSummaryTable.jsx render
 * what these return, and web/test/scheme-calling-model.test.mjs imports this
 * file directly, so it may import .js modules only.
 *
 * Three rules hold in every function:
 *   - a figure that does not exist is never 0: it reads "No data", "—" (the
 *     showroom was not open in that month) or "Not available" (it cannot be
 *     calculated or identified);
 *   - a calendar date (draw, payment, callback) is printed as it is stored;
 *     an instant (a call, a refresh) is printed in India time with " IST";
 *   - "Pending" is a word for money. An account with no call this month
 *     reads "Not called yet".
 */

import { istTimestamp } from '../../utils/csv.js';
import { compactRs, fullN, fullRs, prettyMonth } from '../../utils/numberFormat.js';
import { customerCalendarDate, customerDate, customerDayMonth } from './components/customerDisplay.js';

/* ---------- Missing values ---------- */

/** The figure does not exist (no rows, not loaded, not sent). */
export const NO_DATA = 'No data';
/** The showroom was not open in that month. Pair it with NOT_OPEN_SR for a screen reader. */
export const NOT_OPEN = '—';
/** What "—" means, as .ax-sr text beside it. */
export const NOT_OPEN_SR = 'Not open in this month';
/** The figure cannot be calculated or the account cannot be identified. */
export const NOT_AVAILABLE = 'Not available';

/** Every "today" and every timestamp on this page is India time. */
export const BUSINESS_TIME_ZONE = 'Asia/Kolkata';

/** True unless the value is undefined, null or ''. */
export const hasValue = (value) => value !== undefined && value !== null && value !== '';

/** True for a real number (0 included); false for null, '', a boolean or text. */
export const known = (value) => hasValue(value) && typeof value !== 'boolean' && Number.isFinite(Number(value));

const plural = (count, word) => `${word}${Number(count) === 1 ? '' : 's'}`;

/** "1,234", or the missing word. fullN alone prints 0 for null. */
export const countText = (value, missing = NO_DATA) => (known(value) ? fullN(value) : missing);

/* Full rupees. A negative amount (a month's collection less new enrolment can
   be one) leads with a minus sign; zero is "₹0". */
const rupees = (value) => {
    const amount = Math.round(Number(value));
    return amount < 0 ? `−${fullRs(-amount)}` : fullRs(amount);
};

/** "₹25,79,332", or the missing word. fullRs alone prints ₹0 for null. */
export const rupeesText = (value, missing = NO_DATA) => (known(value) ? rupees(value) : missing);

/** "₹25.79 L", or the missing word. compactRs alone prints ₹0 for null. */
export const compactRupeesText = (value, missing = NO_DATA) => (known(value) ? compactRs(value) : missing);

/* ---------- Dates ---------- */

const INDIA_DAY = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: BUSINESS_TIME_ZONE,
});

/** Today in India as YYYY-MM-DD. */
export const todayIso = (now = new Date()) => {
    const part = Object.fromEntries(INDIA_DAY.formatToParts(now).map(({ type, value }) => [type, value]));
    return `${part.year}-${part.month}-${part.day}`;
};

/** The YYYY-MM-DD at the start of a value, or ''. */
export const dayPart = (value) => (hasValue(value) ? /^\d{4}-\d{2}-\d{2}/.exec(String(value))?.[0] || '' : '');

/* The service's isRealYmd: a YYYY-MM-DD string and nothing more, whose month
   and day exist. "2026-02-30" and "2026-10-10T00:00:00Z" are not one. */
const YMD = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const isRealYmd = (value) => {
    if (typeof value !== 'string' || !YMD.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
};

/** A calendar date as "10-Oct-2026" with no time-zone shift, or null. For
 *  draw_date, last_payment_date, follow_up_date and carried_follow_up_date. */
export const calendarDate = (value) => {
    const text = customerCalendarDate(dayPart(value));
    return text === '—' ? null : text;
};

/** A calendar date as "10-Oct" (a badge has no room for the year), or null. */
export const dayMonth = (value) => {
    const text = customerDayMonth(dayPart(value));
    return text === '—' ? null : text;
};

/** An instant as "02-Oct-2026 · 10:50 IST", or null. For sync.last_good_at,
 *  call_history[].created_at, last_called_at and collection.synced_at. */
export const instantText = (value) => {
    const text = customerDate(value, true);
    return text === '—' ? null : `${text} IST`;
};

/** "2026-10" as "Oct 2026", or null. */
export const monthLabel = (value) => (/^\d{4}-\d{2}$/.test(String(value ?? '')) ? prettyMonth(String(value)) : null);

/* ---------- The call vocabulary (owner decision OQ-15) ---------- */

/** The call result that records no call: a payment at the showroom or a reset. */
export const NO_CALL = 'none';

/** Step 1: what happened on the line. */
export const CALL_RESULT_OPTIONS = Object.freeze([
    { value: 'connected', label: 'Connected' },
    { value: 'no_answer', label: 'No answer' },
    { value: 'busy', label: 'Busy' },
    { value: 'switched_off', label: 'Switched off' },
    { value: 'wrong_number', label: 'Wrong number' },
    { value: NO_CALL, label: 'No call (payment / reset)' },
]);

/** Step 2 after Connected: what the customer said. */
export const CONNECTED_ANSWER_OPTIONS = Object.freeze([
    { value: 'payment_promised', label: 'Kitty payment promised' },
    { value: 'follow_up', label: 'Callback requested' },
    { value: 'paid_resolved', label: 'Paid / resolved' },
    { value: 'refused', label: 'Not interested' },
    { value: 'do_not_contact', label: 'Do not contact' },
]);

/** Step 2 after No call: what to record. */
export const NO_CALL_ANSWER_OPTIONS = Object.freeze([
    { value: 'paid_resolved', label: 'Paid / resolved' },
    { value: 'pending', label: 'Reset to not called' },
]);

const labelsOf = (options) => Object.freeze(Object.fromEntries(options.map((item) => [item.value, item.label])));

/** call_result code → words. */
export const RESULT_LABELS = labelsOf(CALL_RESULT_OPTIONS);
/** customer_outcome code (and 'pending', the reset) → words. */
export const ANSWER_LABELS = labelsOf([...CONNECTED_ANSWER_OPTIONS, ...NO_CALL_ANSWER_OPTIONS]);

/* The register status of a row the server sent without its call result and
   customer outcome (an older mock). */
const STATUS_LABELS = Object.freeze({
    pending: 'Not called yet',
    payment_promised: 'Kitty payment promised',
    follow_up: 'Callback requested',
    paid_resolved: 'Paid / resolved',
    no_answer: 'No answer',
    busy: 'Busy',
    wrong_number: 'Wrong number',
    refused: 'Not interested',
});

/** A register status (call_status) in words; no status reads "Not called yet". */
export const statusLabel = (value) => {
    if (!value) return STATUS_LABELS.pending;
    if (STATUS_LABELS[value]) return STATUS_LABELS[value];
    const text = String(value).replace(/_/g, ' ').trim();
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
};

/** The Call result choices: a do-not-contact customer gets only "No call". */
export const resultOptionsFor = (restricted = false) => (
    restricted ? CALL_RESULT_OPTIONS.filter((item) => item.value === NO_CALL) : CALL_RESULT_OPTIONS
);

/** The second choice group a call result opens: its label and options, or
 *  null when the call did not reach the customer. */
export const answerGroupFor = (result) => {
    if (result === 'connected') return { label: "Customer's answer", options: CONNECTED_ANSWER_OPTIONS };
    if (result === NO_CALL) return { label: 'What to record', options: NO_CALL_ANSWER_OPTIONS };
    return null;
};

/* The two answers that carry a date (the service's FOLLOW_UP_DATE_STATUSES). */
const DATE_ANSWERS = new Set(['payment_promised', 'follow_up']);

/** The date field of an answer: { label, required }, or null when it has none. */
export const dateFieldFor = (result, answer) => {
    if (result !== 'connected' || !DATE_ANSWERS.has(answer)) return null;
    return answer === 'follow_up'
        ? { label: 'Callback date', required: true }
        : { label: 'Payment date (optional)', required: false };
};

/** The remark field: "Reason" and required for Do not contact, else "Remark". */
export const remarkFieldFor = (result, answer) => (
    result === 'connected' && answer === 'do_not_contact'
        ? { label: 'Reason', required: true }
        : { label: 'Remark', required: false }
);

/** True when saving marks the customer do not contact (the danger Save button). */
export const isDoNotContactChoice = (result, answer) => result === 'connected' && answer === 'do_not_contact';

/* ---------- The call form ---------- */

/** The form on first mount: nothing chosen, nothing typed. */
export const EMPTY_FORM = Object.freeze({ result: '', answer: '', followUpDate: '', remark: '' });

/** True when anything is chosen or typed: the form then holds an unsaved note. */
export const isDirty = (form) => Boolean(
    form?.result || form?.answer || form?.followUpDate || String(form?.remark ?? '').trim(),
);

/** The form after a call result is picked: another result drops the answer and the date. */
export const chooseResult = (form, result) => (
    form.result === result ? form : { ...form, result: result || '', answer: '', followUpDate: '' }
);

/** The form after an answer is picked: another answer clears the date. */
export const chooseAnswer = (form, answer) => (
    form.answer === answer ? form : { ...form, answer: answer || '', followUpDate: '' }
);

const optionHas = (options, value) => options.some((item) => item.value === value);

/** The one `status` code the server takes for a result and an answer, or ''
 *  while the pair is incomplete. An unreached result is the whole call. */
export const statusOf = (result, answer) => {
    const group = answerGroupFor(result);
    if (group) return optionHas(group.options, answer) ? answer : '';
    return result && optionHas(CALL_RESULT_OPTIONS, result) ? result : '';
};

/** The first thing wrong with the form as { field, message }, or null when it
 *  can be saved. field is 'result', 'answer', 'followUpDate' or 'remark'; the
 *  date message is the date field's own error text. */
export const formError = ({ result, answer, followUpDate, remark, restricted } = {}, today = todayIso()) => {
    if (!result) return { field: 'result', message: 'Choose the call result.' };
    if (restricted && result !== NO_CALL) {
        return { field: 'result', message: 'This customer asked not to be contacted, so no call can be logged. Record a payment or a reset instead.' };
    }
    if (!statusOf(result, answer)) {
        if (result === 'connected') return { field: 'answer', message: "Choose the customer's answer." };
        if (result === NO_CALL) return { field: 'answer', message: 'Choose Paid / resolved or Reset to not called.' };
        return { field: 'result', message: 'Choose the call result.' };
    }
    if (isDoNotContactChoice(result, answer) && !String(remark ?? '').trim()) {
        return { field: 'remark', message: 'Write why the customer asked not to be contacted.' };
    }
    const date = dateFieldFor(result, answer);
    if (date?.required && !followUpDate) return { field: 'followUpDate', message: 'Choose the callback date.' };
    if (date && followUpDate && followUpDate < today) return { field: 'followUpDate', message: 'Choose today or a later date.' };
    return null;
};

/** The save request without its requestKey (add it with requestBody), or
 *  null while the result and answer are incomplete. "Paid / resolved" after
 *  Connected is status 'paid_resolved' with callResult 'connected'; after No
 *  call the callResult is null. latestEventId is the call the form was based
 *  on (null when the account has none). */
export const saveBody = ({ result, answer, remark, followUpDate, latestEventId } = {}) => {
    const status = statusOf(result, answer);
    if (!status) return null;
    const outcome = answerGroupFor(result) && answer !== 'pending' ? answer : null;
    return {
        status,
        callResult: result === NO_CALL ? null : result,
        customerOutcome: outcome,
        remark: String(remark ?? '').trim() || undefined,
        followUpDate: dateFieldFor(result, answer) ? followUpDate || undefined : undefined,
        expectedLatestEventId: known(latestEventId) ? Number(latestEventId) : null,
    };
};

/** A new request key. crypto.randomUUID needs a secure context; getRandomValues does not. */
export const newRequestKey = () => {
    const cryptoApi = globalThis.crypto;
    if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
};

/** `body` with its requestKey. `ref` is a { current } holder: one key per
 *  unchanged payload, so a double submit or a retry after a lost response
 *  replays the stored call instead of appending twice; any change to the
 *  payload gets a fresh key. Same contract as CustomerFollowUps. */
export const requestBody = (ref, body) => {
    const signature = JSON.stringify(body);
    if (ref.current?.signature !== signature) ref.current = { signature, key: newRequestKey() };
    return { ...body, requestKey: ref.current.key };
};

/** The form code of a stored call: its outcome, else its result, else its
 *  register status. */
export const statusKeyOf = (task) => task?.customer_outcome || task?.call_result || task?.call_status || 'pending';

/** The saved state a call form is based on. latestEventId goes back as
 *  expectedLatestEventId so the server can refuse a stale save. */
export const taskBasis = (task) => ({
    status: statusKeyOf(task),
    followUpDate: dayPart(task?.follow_up_date),
    latestEventId: hasValue(task?.latest_event_id) ? Number(task.latest_event_id) : null,
});

/** True when `candidate` is an older saved state than `current`. A later call
 *  always carries a higher event id; "no call yet" is older than any call.
 *  Equal ids are the same state. */
export const isOlderBasis = (candidate, current) => {
    if (current.latestEventId === null) return false;
    return candidate.latestEventId === null || candidate.latestEventId < current.latestEventId;
};

/** The toast after a successful save. */
export const saveToast = (result) => {
    if (result?.replayed) return 'This call update was already saved.';
    if (result?.contact_restriction_changed) return 'Call saved · customer marked do not contact.';
    return 'Call result and remark saved.';
};

/* ---------- Words for a stored call ---------- */

/** "Switched off", "Connected · Kitty payment promised", "Paid / resolved ·
 *  no call", or null when the entry has neither a result nor an outcome. */
export const callText = (event) => {
    const result = event?.call_result;
    const outcome = event?.customer_outcome;
    if (result === 'connected' && outcome) return `Connected · ${ANSWER_LABELS[outcome] || outcome}`;
    if (!result && outcome === 'paid_resolved') return 'Paid / resolved · no call';
    if (result) return RESULT_LABELS[result] || result;
    return null;
};

/** callText, or the register status in words; a reset reads "Reset to not called". */
export const callLabel = (event) => (
    callText(event) || (event?.call_status === 'pending' ? ANSWER_LABELS.pending : statusLabel(event?.call_status))
);

/** "Promised to pay 10-Oct-2026" or "Call back on 12-Oct-2026", or null when
 *  the entry is not a promise or has no date. */
export const promiseText = (status, date) => {
    const day = calendarDate(date);
    if (!day) return null;
    if (status === 'payment_promised') return `Promised to pay ${day}`;
    if (status === 'follow_up') return `Call back on ${day}`;
    return null;
};

const actorOf = (event) => event?.called_by_name || event?.actor_name || event?.created_by_name || event?.called_by || 'Team member';

/* ---------- Do not contact ---------- */

const RESTRICTION_LABELS = { do_not_call: 'Do not call', do_not_contact: 'Do not contact' };

/** True when the customer asked not to be contacted (the server sends each row's state). */
export const isRestricted = (row) => row?.contact_restriction?.restricted === true;

/** "Do not contact" or "Do not call". */
export const restrictionLabel = (row) => RESTRICTION_LABELS[row?.contact_restriction?.restriction] || 'Do not contact';

/* ---------- Mobile numbers and search ---------- */

/** A mobile for display: 5 + 5 ("98765 43210") only when it is exactly ten
 *  digits; anything else (a masked or a longer number) as stored; '' when missing. */
export const mobileText = (value) => {
    const text = hasValue(value) ? String(value).trim() : '';
    return /^\d{10}$/.test(text) ? `${text.slice(0, 5)} ${text.slice(5)}` : text;
};

/** The search text to send: trimmed; when it holds only digits, spaces, + or
 *  -, the spaces go, so "98765 43210" finds 9876543210. */
export const searchText = (value) => {
    const text = String(value ?? '').trim();
    return /^[\d\s+-]+$/.test(text) ? text.replace(/\s+/g, '') : text;
};

/** The Call control of an opened account. With href it is a real link
 *  (<a href="tel:…">Call 98765 43210</a>); with href null it is a disabled
 *  "Call" button with `reason` on one line under it. */
export const callControl = (task, { contactMasked = false } = {}) => {
    if (isRestricted(task)) {
        const why = String(task.contact_restriction?.reason || restrictionLabel(task)).trim().replace(/[.\s]+$/, '');
        return { href: null, label: 'Call', reason: `Calls are off for this customer: ${why}. A payment at the showroom can still be recorded.` };
    }
    const stored = hasValue(task?.mobile) ? String(task.mobile).trim() : '';
    const digits = stored.replace(/[^\d+]/g, '');
    if (!stored) return { href: null, label: 'Call', reason: 'No mobile number on this account.' };
    if (contactMasked || stored.includes('*')) return { href: null, label: 'Call', reason: 'Number hidden for your role.' };
    if (!/\d/.test(digits)) return { href: null, label: 'Call', reason: 'No mobile number on this account.' };
    return { href: `tel:${digits}`, label: `Call ${mobileText(stored)}`, reason: null };
};

/* ---------- Calling order ---------- */

/** The five groups of the calling order, in order (the service's QUEUE_GROUPS). */
export const QUEUE_GROUPS = Object.freeze(['callback_due', 'not_called', 'retry', 'waiting', 'closed']);

/** Queue group → the words of the Call status filter. */
export const QUEUE_LABELS = Object.freeze({
    callback_due: 'Callbacks due',
    not_called: 'Not called yet',
    retry: 'Try again',
    waiting: 'Call on a later date',
    closed: 'Done for this month',
});

/* The promise a row stands on: its own latest call, else the promise carried
   from last month (the server sends that only while this month has no call). */
const promiseOf = (row) => {
    const own = row?.call_status && row.call_status !== 'pending' ? row.call_status : null;
    if (own || hasValue(row?.latest_event_id)) {
        return { status: own || 'pending', date: own ? dayPart(row.follow_up_date) : '' };
    }
    const carriedDate = dayPart(row?.carried_follow_up_date);
    if (row?.carried_call_status || carriedDate) {
        return { status: row.carried_call_status || 'follow_up', date: carriedDate };
    }
    return { status: 'pending', date: '' };
};

/** The queue group of a row: the server's queue_group, else the same rule
 *  worked out from the row (a mock or a cached row without it). A
 *  do-not-contact customer is 'closed'; a promise with no date is 'retry'.
 *  Never throws. */
export const queueGroupOf = (row, today = todayIso()) => {
    if (QUEUE_GROUPS.includes(row?.queue_group)) return row.queue_group;
    if (isRestricted(row)) return 'closed';
    const { status, date } = promiseOf(row);
    if (DATE_ANSWERS.has(status)) {
        if (!date) return 'retry';
        return date <= today ? 'callback_due' : 'waiting';
    }
    if (status === 'pending') return 'not_called';
    if (status === 'no_answer' || status === 'busy') return 'retry';
    return 'closed';
};

/* ---------- A row of the calling list ---------- */

/** The row's task id (the RecordList item id and the draft registry key). */
export const rowKey = (row) => row.task_id;

/** The customer's name, or "Customer 00041" when the name is missing. */
export const customerLabel = (row) => row?.customer_name || `Customer ${row?.customer_id || ''}`.trim();

const hasPending = (row) => known(row?.pending_installments) && Number(row.pending_installments) > 0;

const closedBadge = (row) => {
    if (row?.call_status === 'paid_resolved' || row?.customer_outcome === 'paid_resolved') return { label: 'Paid / resolved', tone: 'success' };
    if (isRestricted(row)) return { label: restrictionLabel(row), tone: 'danger' };
    if (row?.customer_outcome === 'do_not_contact') return { label: 'Do not contact', tone: 'danger' };
    if (row?.call_status === 'wrong_number' || row?.call_result === 'wrong_number') return { label: 'Wrong number', tone: 'danger' };
    if (row?.call_status === 'refused') return { label: 'Not interested', tone: 'neutral' };
    return { label: QUEUE_LABELS.closed, tone: 'neutral' };
};

/** The row's badge { label, tone } by queue group, or null: a row with
 *  nothing pending has no badge unless a callback is due. Badge dates are
 *  day and month only ("Promised 01-Oct · due"). */
export const rowBadge = (row, today = todayIso()) => {
    const group = queueGroupOf(row, today);
    if (!hasPending(row) && group !== 'callback_due') return null;
    const { status, date } = promiseOf(row);
    const promise = status === 'payment_promised' ? 'Promised' : 'Callback';
    if (group === 'callback_due') return { label: [promise, dayMonth(date)].filter(Boolean).join(' ') + ' · due', tone: 'warning' };
    if (group === 'waiting') return { label: [promise, dayMonth(date)].filter(Boolean).join(' '), tone: 'info' };
    if (group === 'not_called') return { label: QUEUE_LABELS.not_called, tone: 'neutral' };
    if (group === 'retry') {
        if (DATE_ANSWERS.has(status)) return { label: `${STATUS_LABELS[status]} · no date`, tone: 'neutral' };
        const unreached = ['no_answer', 'busy', 'switched_off'].includes(row?.call_result) ? row.call_result : status;
        return { label: RESULT_LABELS[unreached] || QUEUE_LABELS.retry, tone: 'neutral' };
    }
    return closedBadge(row);
};

/** "2 installments pending", "No installment pending" or "Pending installments not available". */
export const pendingCountText = (value) => {
    if (!known(value)) return 'Pending installments not available';
    const count = Number(value);
    return count > 0 ? `${fullN(count)} ${plural(count, 'installment')} pending` : 'No installment pending';
};

/** True when installments are pending and the draw date is before today. */
export const drawDatePassed = (row, today = todayIso()) => {
    const draw = dayPart(row?.draw_date);
    return hasPending(row) && Boolean(draw) && draw < today;
};

/** The lines under the customer's name, as [{ key, text, tone? }] (tone
 *  'danger' marks the do-not-contact line). Each text goes through keepDates
 *  in the page. showShowroom: the viewer has more than one showroom.
 *    contact   98765 43210 · A/C 1234 · group 12 · CHK
 *    account   2 installments pending · draw 10-Oct-2026 · draw date passed · last paid 12-Aug-2026
 *    carried   Callback 02-Oct-2026 · promised in Sep 2026
 *              (a payment promise: Promised to pay 02-Oct-2026 · from Sep 2026)
 *    restricted  Do not contact */
export const rowMetaLines = (row, { showShowroom = false, today = todayIso() } = {}) => {
    const draw = calendarDate(row?.draw_date);
    const lastPaid = calendarDate(row?.last_payment_date);
    const carried = calendarDate(row?.carried_follow_up_date);
    const lines = [
        {
            key: 'contact',
            text: [
                mobileText(row?.mobile) || 'No mobile',
                `A/C ${row?.account_number || NOT_AVAILABLE}`,
                row?.scheme_group_id ? `group ${row.scheme_group_id}` : null,
                showShowroom ? row?.showroom_code : null,
            ].filter(Boolean).join(' · '),
        },
        {
            key: 'account',
            text: [
                pendingCountText(row?.pending_installments),
                draw ? `draw ${draw}` : null,
                drawDatePassed(row, today) ? 'draw date passed' : null,
                lastPaid ? `last paid ${lastPaid}` : null,
            ].filter(Boolean).join(' · '),
        },
    ];
    if (carried) {
        /* The badge and the opened card name a payment promise as one, so the line does too. */
        const from = monthLabel(row.carried_from_cycle) || 'last month';
        lines.push({
            key: 'carried',
            text: row.carried_call_status === 'payment_promised'
                ? `Promised to pay ${carried} · from ${from}`
                : `Callback ${carried} · promised in ${from}`,
        });
    }
    if (isRestricted(row)) lines.push({ key: 'restricted', text: restrictionLabel(row), tone: 'danger' });
    return lines;
};

/** The row's figure: the pending amount the server calculated, in full rupees
 *  ("₹10,000"); "Nothing pending" for an account with no pending installment
 *  (a customer-focus row); "Not available" when it cannot be calculated. */
export const rowFigure = (row) => {
    if (known(row?.pending_installments) && Number(row.pending_installments) <= 0) return 'Nothing pending';
    return rupeesText(row?.pending_amount, NOT_AVAILABLE);
};

/** The list-cache row after a save: the saved call from the recordCall
 *  response, the do-not-contact state when the save changed it, and the queue
 *  group that follows, so the row shows its new badge before the list
 *  refetches. The promise carried from last month goes: the server sends it
 *  only while this month has no call. */
export const applySavedCall = (row, result, today = todayIso()) => {
    const saved = result?.task || {};
    const next = {
        ...row,
        call_status: saved.call_status || row.call_status,
        call_result: saved.call_result ?? null,
        customer_outcome: saved.customer_outcome ?? null,
        follow_up_date: dayPart(saved.follow_up_date) || null,
        remark: saved.remark ?? null,
        latest_event_id: saved.latest_event_id ?? result?.event?.event_id ?? row.latest_event_id ?? null,
        last_called_at: saved.last_called_at ?? row.last_called_at ?? null,
        last_called_by: saved.last_called_by ?? row.last_called_by ?? null,
        carried_call_status: null,
        carried_follow_up_date: null,
        carried_remark: null,
        carried_from_cycle: null,
    };
    if (result?.contact_restriction_changed) {
        next.contact_restriction = {
            ...row.contact_restriction, restriction: 'do_not_contact', restricted: true, reason: saved.remark ?? null,
        };
    }
    return { ...next, queue_group: queueGroupOf({ ...next, queue_group: undefined }, today) };
};

/* ---------- An opened account ---------- */

/** The "Last call" block from list-row fields, or null when the account has
 *  no call and no promise carried from last month:
 *  { line, remark, promise }. An entry that records no call (a payment at the
 *  showroom, a reset) reads "Last entry". */
export const lastCall = (row) => {
    if (hasValue(row?.latest_event_id) || (row?.call_status && row.call_status !== 'pending')) {
        const noCall = !row.call_result && ['pending', 'paid_resolved'].includes(row.call_status || 'pending');
        const head = noCall ? 'Last entry' : 'Last call';
        return {
            line: [`${head}: ${callLabel(row)}`, instantText(row.last_called_at), row.last_called_by].filter(Boolean).join(' · '),
            remark: row.remark || null,
            promise: promiseText(row.customer_outcome || row.call_status, row.follow_up_date),
        };
    }
    if (!row?.carried_call_status && !dayPart(row?.carried_follow_up_date)) return null;
    const status = row.carried_call_status || 'follow_up';
    return {
        line: `Promised in ${monthLabel(row.carried_from_cycle) || 'last month'}: ${statusLabel(status)}`,
        remark: row.carried_remark || null,
        promise: promiseText(status, row.carried_follow_up_date),
    };
};

/** "2 × ₹5,000 = ₹10,000". `amount` is the server's pending amount when it
 *  sent one; otherwise the product is worked out here. */
export const pendingSumText = (pending, installment, amount) => {
    if (!known(pending)) return NOT_AVAILABLE;
    const count = Number(pending);
    if (count <= 0) return 'Nothing pending';
    if (!known(installment)) return `${fullN(count)} ${plural(count, 'installment')} · amount not available`;
    const total = known(amount) ? Number(amount) : count * Number(installment);
    return `${fullN(count)} × ${rupees(installment)} = ${rupees(total)}`;
};

/** "Name · EMP 153", or "No RSO on the account". */
export const rsoLabel = (row) => {
    const code = hasValue(row?.rso_emp_code) ? `EMP ${row.rso_emp_code}` : '';
    return [row?.rso_name, code].filter(Boolean).join(' · ') || 'No RSO on the account';
};

/** The account facts of an opened account as [{ key, label, value }], one
 *  line each. showRso is false for an RSO login. */
export const accountFacts = (task, { showRso = true } = {}) => {
    const paid = known(task?.paid_installments) || known(task?.total_installments)
        ? `${countText(task.paid_installments, NOT_AVAILABLE)} of ${countText(task.total_installments, NOT_AVAILABLE)}`
        : NOT_AVAILABLE;
    const draw = [calendarDate(task?.draw_date) || NOT_AVAILABLE, known(task?.draw_no) ? `draw ${fullN(task.draw_no)}` : null];
    const scheme = [task?.scheme_type, task?.scheme_group_id ? `group ${task.scheme_group_id}` : null];
    return [
        { key: 'pending', label: 'Pending', value: pendingSumText(task?.pending_installments, task?.installment_amount, task?.pending_amount) },
        { key: 'paid', label: 'Installments paid', value: paid },
        { key: 'lastPayment', label: 'Last payment', value: calendarDate(task?.last_payment_date) || NOT_AVAILABLE },
        { key: 'draw', label: 'Draw date', value: draw.filter(Boolean).join(' · ') },
        { key: 'scheme', label: 'Scheme', value: scheme.filter(Boolean).join(' · ') || NOT_AVAILABLE },
        ...(showRso ? [{ key: 'rso', label: 'RSO', value: rsoLabel(task) }] : []),
        { key: 'customerId', label: 'Customer ID', value: task?.customer_id || NOT_AVAILABLE },
    ];
};

/** One other pending account: "A/C 1300 · group 12 · 2 × ₹2,500 = ₹5,000 · draw 10-Oct-2026". */
export const siblingLine = (sibling) => {
    const draw = calendarDate(sibling?.draw_date);
    return [
        `A/C ${sibling?.account_number || NOT_AVAILABLE}`,
        sibling?.scheme_group_id ? `group ${sibling.scheme_group_id}` : null,
        pendingSumText(sibling?.pending_installments, sibling?.installment_amount, sibling?.pending_amount),
        draw ? `draw ${draw}` : null,
    ].filter(Boolean).join(' · ');
};

const pendingAmountOf = (account) => {
    if (known(account?.pending_amount)) return Number(account.pending_amount);
    return hasPending(account) && known(account.installment_amount)
        ? Number(account.pending_installments) * Number(account.installment_amount) : null;
};

/** "Other pending accounts of this customer", or null when there are none:
 *  { lines: [{ key, text }], total, note, action }. The total counts this
 *  account too when it has a pending installment, and says "n of m accounts"
 *  when an amount is missing. */
export const siblingBlock = (task, siblings) => {
    const others = Array.isArray(siblings) ? siblings : [];
    if (!others.length) return null;
    const accounts = [...(hasPending(task) ? [task] : []), ...others];
    const amounts = accounts.map(pendingAmountOf).filter((amount) => amount !== null);
    const sum = amounts.reduce((total, amount) => total + amount, 0);
    const count = `${fullN(accounts.length)} ${plural(accounts.length, 'account')}`;
    let money = 'pending amount not available';
    if (amounts.length === accounts.length) money = `${rupees(sum)} pending`;
    else if (amounts.length) money = `${rupees(sum)} pending · ${fullN(amounts.length)} of ${fullN(accounts.length)} accounts`;
    return {
        lines: others.map((sibling, index) => ({ key: String(sibling.task_id ?? index), text: siblingLine(sibling) })),
        total: `This customer: ${count} · ${money}`,
        note: 'Save the call on each account.',
        action: `Show this customer's ${count}`,
    };
};

/** How many earlier calls show before "Show all". */
export const HISTORY_PREVIEW = 5;

const eventTime = (event) => {
    const time = Date.parse(event?.created_at ?? event?.called_at ?? '');
    return Number.isNaN(time) ? 0 : time;
};

/** One earlier call: { key, line, remark, promise } with
 *  line "A/C 1234 · Connected · Callback requested · 02-Oct-2026 · 10:15 IST · Asha". */
export const historyEntry = (event, index = 0) => ({
    key: String(event?.event_id ?? event?.id ?? `${event?.created_at || 'event'}-${index}`),
    line: [
        event?.account_number ? `A/C ${event.account_number}` : null,
        callLabel(event),
        instantText(event?.created_at ?? event?.called_at),
        actorOf(event),
    ].filter(Boolean).join(' · '),
    remark: event?.remark || null,
    promise: promiseText(event?.customer_outcome || event?.call_status, event?.follow_up_date),
});

/** "Earlier calls to this customer": newest first, HISTORY_PREVIEW shown
 *  until showAll. { entries, total, moreLabel ("Show all 12" or null), emptyText }. */
export const callHistory = (events, showAll = false) => {
    const list = (Array.isArray(events) ? [...events] : [])
        .sort((left, right) => eventTime(right) - eventTime(left) || Number(right?.event_id || 0) - Number(left?.event_id || 0));
    const shown = showAll ? list : list.slice(0, HISTORY_PREVIEW);
    return {
        entries: shown.map(historyEntry),
        total: list.length,
        moreLabel: !showAll && list.length > HISTORY_PREVIEW ? `Show all ${fullN(list.length)}` : null,
        emptyText: 'No call has been recorded for this customer yet.',
    };
};

/** The stale-save notice: "Someone else just saved a call for this account.
 *  Latest call: Busy by Asha · 02-Oct-2026 · 10:15 IST. Your note is kept."
 *  `event` is the 409's latest_event. */
export const staleNotice = (event) => {
    const who = event?.actor_name ? ` by ${event.actor_name}` : '';
    const when = instantText(event?.created_at);
    const latest = event?.call_status ? ` Latest call: ${callLabel(event)}${who}${when ? ` · ${when}` : ''}.` : '';
    return `Someone else just saved a call for this account.${latest} Your note is kept.`;
};

/** The Customer 360 route of the account's customer (a react-router Link, shown
 *  only when the call sheet says customer360 is true). */
export const customer360Path = (task) => `/crm/customer/${task.branch_id}/${task.customer_id}`;

/** The line that replaces the form when the account can no longer be edited. */
export const NOT_EDITABLE_TEXT = "This account is no longer in this month's list. Refresh the list.";

/* ---------- Unsaved notes ---------- */

/** The first sentence of the "Discard unsaved call note?" dialog. */
export const draftSubject = (names = []) => {
    if (names.length <= 1) return `The call note for ${names[0] || 'this account'} has not been saved.`;
    const others = names.length - 1;
    return `Call notes for ${names[0]} and ${fullN(others)} more ${plural(others, 'account')} have not been saved.`;
};

/** The second sentence, by what was about to happen; each takes `many` (more than one note). */
export const DISCARD_CONSEQUENCE = Object.freeze({
    filters: (many) => `Changing the filters closes ${many ? 'these accounts' : 'the account'} and discards ${many ? 'the notes' : 'the note'}.`,
    page: (many) => `Changing the page closes ${many ? 'these accounts' : 'the account'} and discards ${many ? 'the notes' : 'the note'}.`,
    refresh: (many) => `Refreshing the list closes ${many ? 'these accounts' : 'the account'} and discards ${many ? 'the notes' : 'the note'}.`,
    collapse: () => 'Hiding the account discards the note.',
    leave: (many) => `Leaving this page discards ${many ? 'the notes' : 'the note'}.`,
});

/* ---------- Tabs and keyboard ---------- */

/** Arrow keys, Home and End move the single tab stop of a tab strip or a
 *  radio group and select the item they land on: the next index, or null
 *  when the key is not one of them. */
export const rovingIndex = (key, current, count) => {
    if (!count) return null;
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[key];
    if (!step) return null;
    if (current < 0) return step > 0 ? 0 : count - 1;
    return (current + step + count) % count;
};

/** True for an RSO login: own accounts only, and "My summary" in place of the two summary tabs. */
export const isOwnLogin = (user) => user?.role === 'user';

const tab = (value, label) => ({
    value, label, id: `scheme-calling-tab-${value}`, panelId: `scheme-calling-panel-${value}`,
});

/** The page's tabs as [{ value, label, id, panelId }]: 'list', 'showrooms',
 *  'rsos'. An RSO login gets 'list' and 'rsos', the second labelled "My summary". */
export const tabsFor = (user) => (isOwnLogin(user)
    ? [tab('list', 'Calling list'), tab('rsos', 'My summary')]
    : [tab('list', 'Calling list'), tab('showrooms', 'Showroom-wise'), tab('rsos', 'RSO-wise')]);

/* ---------- Filters of the calling list ---------- */

/** The list's filters: all strings. `q` is the applied search; a customer
 *  focus is customerId together with branchId; `drawDate` is a YYYY-MM-DD
 *  draw date, or '' for every draw date. */
export const DEFAULT_FILTERS = Object.freeze({ branchId: '', rso: '', queue: '', drawDate: '', q: '', customerId: '' });

const FILTER_KEYS = Object.keys(DEFAULT_FILTERS);

/** True when two sets of filters are the same: every key of DEFAULT_FILTERS
 *  matches, a missing value reading as ''. The page compares a change of
 *  filters with it, and the parameters of two list requests. */
export const sameFilters = (left, right) => FILTER_KEYS.every((key) => String(left?.[key] ?? '') === String(right?.[key] ?? ''));

/** The RSO filter value for accounts with no RSO code. */
export const RSO_UNASSIGNED = 'unassigned';

/** True when the list shows one customer's accounts (the server needs the showroom too). */
export const isCustomerFocus = (filters) => Boolean(filters?.customerId && filters?.branchId);

/* The draw date the list is narrowed to, or ''. A value that is not a real
   YYYY-MM-DD date is no filter: it is not sent and it makes no chip. */
const drawDateOf = (filters) => (isRealYmd(filters?.drawDate) ? filters.drawDate : '');

/** True when any filter narrows the list. */
export const hasFilters = (filters) => Boolean(
    filters?.branchId || filters?.rso || filters?.queue || drawDateOf(filters) || searchText(filters?.q) || isCustomerFocus(filters),
);

/** The filters without the customer focus: customer, showroom and its RSO go
 *  together, and the list is the pending list again. */
export const clearFocus = (filters) => ({ ...filters, branchId: '', rso: '', customerId: '' });

/** The filters after the Showroom select changes: the RSO filter and a customer focus go with it. */
export const withShowroom = (filters, branchId) => ({ ...filters, branchId: String(branchId ?? ''), rso: '', customerId: '' });

/** The filters a summary name opens the Calling list with: that showroom and, for an RSO row, that RSO. */
export const drillFilters = ({ branchId, rso = '' } = {}) => ({
    ...DEFAULT_FILTERS, branchId: String(branchId ?? ''), rso: String(rso ?? ''),
});

/* The filters as the server takes them; the screen and the export share them. */
const appliedFilters = (filters = {}) => {
    const focus = isCustomerFocus(filters);
    return {
        branchId: filters.branchId || '',
        rso: filters.rso || '',
        queue: QUEUE_GROUPS.includes(filters.queue) ? filters.queue : '',
        drawDate: drawDateOf(filters),
        q: searchText(filters.q),
        customerId: focus ? String(filters.customerId) : '',
        /* Only a customer focus lists accounts with nothing pending. */
        dueStatus: focus ? 'all' : 'pending',
    };
};

/** The list request of the SCREEN: the filters, the pending list (every open
 *  account under a customer focus), the calling order and withDrawDates, which
 *  asks for the draw dates the Draw date calendar marks. Never a cycleMonth:
 *  the server picks the current register. */
export const listParams = (filters, page = 1) => ({ ...appliedFilters(filters), order: 'queue', withDrawDates: 1, page });

/** The list request of the CSV export: the same filters with no `order`, no
 *  `withDrawDates` and no `page`. The calling order moves when a call is
 *  saved, so a walk over every page keeps the server's stable order; the draw
 *  dates are for the screen's calendar, and the walk would read them again
 *  with every page. */
export const exportParams = (filters) => appliedFilters(filters);

const positiveId = (value) => {
    const text = String(value ?? '').trim();
    return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text)) ? text : '';
};

/** The customer focus of location.state as { customerId, branchId } (both
 *  strings), or null when either is missing or not usable. */
export const customerFocusOf = (state) => {
    const focus = state?.customerFocus;
    const customerId = String(focus?.customerId ?? '').trim().slice(0, 200);
    const branchId = positiveId(focus?.branchId);
    return customerId && branchId ? { customerId, branchId } : null;
};

const CALLBACK_LINKS = ['due_today', 'overdue'];

/** The filters the page opens with, from the URL and location.state. A
 *  customer focus hand-off (Customer 360, the work queue) wins over the URL.
 *  ?callbackStatus=due_today or overdue both open Call status = Callbacks
 *  due; ?dueStatus=pending is the default list; any other or unknown value is
 *  ignored. `search` is a URLSearchParams or a query string. */
export const initialFilters = (search, state) => {
    const params = search instanceof URLSearchParams ? search : new URLSearchParams(String(search ?? ''));
    const focus = customerFocusOf(state);
    const callback = state?.customerFocus?.callbackStatus || params.get('callbackStatus');
    return {
        ...DEFAULT_FILTERS,
        ...(focus || {}),
        queue: CALLBACK_LINKS.includes(callback) ? 'callback_due' : '',
    };
};

/** True when the viewer has more than one showroom: the Showroom select shows
 *  and each row names its showroom. */
export const hasManyShowrooms = (options) => (options?.showrooms || []).length > 1;

const showroomText = (item) => [item?.showroom_code || item?.code, item?.name].filter(Boolean).join(' · ');

const withApplied = (list, value, label) => (
    !value || list.some((item) => item.value === value) ? list : [...list, { value, label }]
);

/** The Showroom select: "All showrooms", then "CODE · Name". `options` is the
 *  filter-options response. An applied showroom that is not among them (a
 *  drill-down from a summary row) is added, named from the summary when it is loaded. */
export const showroomOptions = (options, filters, summary = null) => {
    const list = [
        { value: '', label: 'All showrooms' },
        ...(options?.showrooms || []).map((item) => ({
            value: String(item.branch_id), label: showroomText(item) || `Showroom ${item.branch_id}`,
        })),
    ];
    const applied = String(filters?.branchId || '');
    const row = (summary?.showrooms || []).find((item) => String(item.branch_id) === applied);
    return withApplied(list, applied, showroomText(row) || `Showroom ${applied}`);
};

/** The RSO select: "All RSOs", each "Name · EMP 153" (only the applied
 *  showroom's when one is applied) and "No RSO on the account". An applied RSO
 *  that is not among them is added. Not shown to an RSO login. */
export const rsoOptions = (options, filters, summary = null) => {
    const branchId = String(filters?.branchId || '');
    const seen = new Set();
    const list = [{ value: '', label: 'All RSOs' }];
    (options?.rsos || []).forEach((item) => {
        if (branchId && String(item.branch_id) !== branchId) return;
        const value = hasValue(item.rso_emp_code) ? String(item.rso_emp_code) : '';
        if (!value || seen.has(value)) return;
        seen.add(value);
        list.push({ value, label: rsoLabel(item) });
    });
    list.push({ value: RSO_UNASSIGNED, label: 'No RSO on the account' });
    const applied = String(filters?.rso || '');
    const row = (summary?.rsos || []).find((item) => String(item.rso_emp_code ?? '') === applied
        && (!branchId || String(item.branch_id) === branchId));
    return withApplied(list, applied, row ? rsoRowName(row).text : `EMP ${applied}`);
};

/** The Call status select: the default option (named for a customer focus),
 *  then the five queue groups. Its value is sent as `queue`. */
export const callStatusOptions = (filters) => [
    { value: '', label: isCustomerFocus(filters) ? 'All accounts of this customer' : 'All call statuses' },
    ...QUEUE_GROUPS.map((value) => ({ value, label: QUEUE_LABELS[value] })),
];

/* The Draw date filter (owner request 4-Oct-2026): the list of one draw date,
   chosen in a calendar that marks the dates that have accounts. */

/** The Draw date picker with no date chosen: its placeholder, and the label
 *  of the button that clears a chosen date. */
export const DRAW_DATE_ALL = 'All draw dates';

/** The line under the days of the Draw date calendar. */
export const DRAW_DATE_MARKS_LABEL = 'Marked dates have accounts in this list.';

/* A YYYY-MM-DD as a count of days, so two dates can be ordered and subtracted. */
const dayNumber = (date) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/* The draw dates the list response names in `drawDates`, earliest first, as
   [{ date, accounts }]: a real date with a count above zero. An entry without
   a count is left out, never read as 0. None while drawDates is null (it was
   not asked for, or the figures are not known). */
const drawDateList = (drawDates) => (Array.isArray(drawDates?.dates) ? drawDates.dates : [])
    .map((item) => ({ date: dayPart(item?.draw_date), accounts: item?.accounts }))
    .filter((item) => isRealYmd(item.date) && known(item.accounts) && Number(item.accounts) > 0)
    .sort((left, right) => dayNumber(left.date) - dayNumber(right.date));

/** The marks of the Draw date calendar as { 'YYYY-MM-DD': '312 accounts' }:
 *  one for each draw date the list response names, with its number of
 *  accounts (a marked day's title and the end of its aria-label).
 *  `drawDates` is the response's; {} while it is null, so no day is marked
 *  and none reads "0 accounts". */
export const drawDateMarks = (drawDates) => Object.fromEntries(
    drawDateList(drawDates).map(({ date, accounts }) => [date, `${fullN(accounts)} ${plural(accounts, 'account')}`]),
);

/** The date the Draw date calendar opens on while no date is chosen: the
 *  first draw date on or after today, else the latest one before it, else
 *  null (the response names no draw date, and the calendar keeps its own
 *  month). */
export const drawDateOpenTo = (drawDates, today = todayIso()) => {
    const dates = drawDateList(drawDates).map((item) => item.date);
    return dates.find((date) => date >= today) || dates.at(-1) || null;
};

/** Up to `limit` draw dates that have accounts, the closest to `around` in
 *  whole days, as YYYY-MM-DD, earliest first. When two are equally far the
 *  later one is taken first. `around` itself is never one of them: these are
 *  the dates to choose instead of it. None when `around` is not a date. */
export const nearestDrawDates = (drawDates, around, limit = 5) => {
    if (!isRealYmd(around)) return [];
    const from = dayNumber(around);
    const distance = (date) => Math.abs(dayNumber(date) - from);
    return drawDateList(drawDates)
        .map((item) => item.date)
        .filter((date) => date !== around)
        .sort((left, right) => distance(left) - distance(right) || dayNumber(right) - dayNumber(left))
        .slice(0, Math.max(0, limit))
        .sort((left, right) => dayNumber(left) - dayNumber(right));
};

/** The showroom code of a customer focus: from the first row, else the
 *  filter options, else null. */
export const focusShowroomCode = (filters, rows, options) => {
    const branchId = String(filters?.branchId || '');
    const fromRow = (rows || []).find((row) => String(row?.branch_id) === branchId && row.showroom_code);
    if (fromRow) return fromRow.showroom_code;
    const option = (options?.showrooms || []).find((item) => String(item.branch_id) === branchId);
    return option?.showroom_code || option?.code || null;
};

const chip = (key, label, next) => ({ key, label, removeLabel: `Remove ${label} filter`, next });

/** The applied-filter chips as [{ key, label, removeLabel, next }], in the
 *  order Showroom (or the customer), RSO, Call status, Draw date, Search.
 *  `next` is the filters after that chip is removed (apply it through the
 *  unsaved-note guard); removeLabel is the chip's title and aria-label. A
 *  customer focus is ONE chip ("Customer 00041 · CHK") and removing it clears
 *  customer and showroom together. The draw date chip reads "Draw date:
 *  10-Oct-2026". context: { options, rows, summary }. */
export const filterChips = (filters, { options, rows, summary } = {}) => {
    const chips = [];
    const optionLabel = (list, value) => list.find((item) => item.value === value)?.label || value;
    if (isCustomerFocus(filters)) {
        const code = focusShowroomCode(filters, rows, options);
        chips.push(chip('customer', [`Customer ${filters.customerId}`, code].filter(Boolean).join(' · '), clearFocus(filters)));
    } else if (filters?.branchId) {
        chips.push(chip('branchId', `Showroom: ${optionLabel(showroomOptions(options, filters, summary), String(filters.branchId))}`,
            { ...filters, branchId: '', rso: '' }));
    }
    if (filters?.rso) {
        chips.push(chip('rso', `RSO: ${optionLabel(rsoOptions(options, filters, summary), String(filters.rso))}`, { ...filters, rso: '' }));
    }
    if (QUEUE_GROUPS.includes(filters?.queue)) {
        chips.push(chip('queue', `Call status: ${QUEUE_LABELS[filters.queue]}`, { ...filters, queue: '' }));
    }
    if (drawDateOf(filters)) {
        chips.push(chip('drawDate', `Draw date: ${calendarDate(filters.drawDate)}`, { ...filters, drawDate: '' }));
    }
    if (searchText(filters?.q)) chips.push(chip('q', `Search: ${String(filters.q).trim()}`, { ...filters, q: '' }));
    return chips;
};

/* ---------- Tiles, banners and the empty state of the calling list ---------- */

/** The four tiles as Stat props [{ key, label, value, caption, missing }].
 *  `missing` replaces the value: "Loading" before the first answer, "Not
 *  available" when the login cannot be identified, "No data" when the server
 *  sent no figure. Never a made-up 0. `data` is the list response. */
export const listTiles = (data, { loading = false } = {}) => {
    const pending = data?.pending || null;
    const queue = data?.queue || null;
    let blank = null;
    if (!data) blank = loading ? 'Loading' : NO_DATA;
    else if (scopeUnresolved(data)) blank = NOT_AVAILABLE;
    /* `text` is the printed value, or null when the server sent no figure. */
    const tile = (key, label, text, caption, missing = NO_DATA) => (
        blank || text === null
            ? { key, label, value: null, caption: null, missing: blank || missing }
            : { key, label, value: text, caption, missing: null }
    );
    const count = (value) => (known(value) ? fullN(value) : null);
    const partial = known(pending?.amount_accounts) && known(pending?.accounts)
        && Number(pending.amount_accounts) !== Number(pending.accounts)
        ? ` · ${fullN(pending.amount_accounts)} of ${fullN(pending.accounts)} accounts` : '';
    /* The server leaves the amount out only when accounts are pending and
       none has an installment amount: it cannot be calculated. */
    const amountMissing = Number(pending?.accounts) > 0 ? NOT_AVAILABLE : NO_DATA;
    return [
        tile('accounts', 'Pending accounts', count(pending?.accounts),
            known(pending?.customers) ? `${fullN(pending.customers)} ${plural(pending.customers, 'customer')}` : null),
        tile('amount', 'Pending amount', known(pending?.amount) ? compactRs(pending.amount) : null,
            known(pending?.amount) ? `${rupees(pending.amount)} · calculated${partial}` : null, amountMissing),
        tile('notCalled', 'Not called yet', count(queue?.not_called),
            known(queue?.retry) ? `${fullN(queue.retry)} to try again` : null),
        tile('callbacks', 'Callbacks due', count(queue?.callback_due),
            known(queue?.waiting) ? `${fullN(queue.waiting)} to call on a later date` : null),
    ];
};

/** "Updated 02-Oct-2026 · 10:50 IST" from the last refresh that brought data, or null when unknown. */
export const freshnessLine = (sync) => {
    const at = instantText(sync?.last_good_at);
    return at ? `Updated ${at}` : null;
};

/** The sentence for a login the register cannot match to its accounts. */
export const NO_EMPLOYEE_CODE_TEXT = 'Your login has no employee code, so your Kitty accounts cannot be identified. Ask your manager to add it.';

/** True when the response says the viewer's scope could not be resolved (no zeros, no empty-state text). */
export const scopeUnresolved = (data) => data?.scope?.resolved === false;

const missingCodes = (coverage) => (coverage?.missingShowrooms || []).map((item) => item.code || item.id).filter(hasValue);

/** The banners the list response asks for, at most one each, as
 *  [{ key, tone, text }]: 'sync', 'coverage', 'register', 'scope'. The load
 *  failures and the customer-focus banner are the page's own. */
export const listBanners = (data) => {
    const banners = [];
    if (['failed', 'error'].includes(data?.sync?.status)) {
        banners.push({ key: 'sync', tone: 'warning', text: 'New data from the showroom software has not come in. This is the last saved list.' });
    }
    if (data?.coverage && data.coverage.complete === false) {
        const codes = missingCodes(data.coverage);
        /* A showroom the last refresh did not bring keeps the accounts of
           its last good refresh in the list (a refresh retires only what it
           saw), so the banner cannot say they are absent. */
        const text = codes.length === 1
            ? `The last refresh had no scheme data for ${codes[0]}. Its accounts here may be missing or out of date.`
            : `The last refresh had no scheme data for ${codes.length ? codes.join(', ') : 'one or more showrooms'}. Their accounts here may be missing or out of date.`;
        banners.push({ key: 'coverage', tone: 'warning', text });
    }
    if (data?.register?.built === false) {
        banners.push({ key: 'register', tone: 'info', text: "This month's list is being prepared." });
    }
    if (scopeUnresolved(data)) {
        banners.push({
            key: 'scope',
            tone: 'warning',
            text: data.scope.kind === 'own' ? NO_EMPLOYEE_CODE_TEXT
                : 'Your login has no showroom, so the calling list cannot be shown. Ask an admin to add it.',
        });
    }
    return banners;
};

/** The label of the button that leaves a customer focus. */
export const SHOW_ALL_LABEL = 'Show all pending accounts';

/** The customer-focus banner text. The showroom code comes from the first
 *  row, else the options, else "this showroom"; never undefined. */
export const focusBannerText = (filters, rows, options) => (
    `Showing every open account of customer ${filters.customerId} at ${focusShowroomCode(filters, rows, options) || 'this showroom'}, including accounts with nothing pending.`
);

/** The empty state of the list as { title, body, action, actionLabel }, or
 *  null when nothing should be said: a login that cannot be identified and a
 *  list that is still being prepared each have their banner instead, and
 *  neither may read "No accounts to call". action is 'showAll', 'clear' or
 *  null. Without a filter the body never claims nothing is pending while a
 *  showroom has no data. With a draw date applied the action is always
 *  'clear'; the body names the date when it is the only filter, and ends
 *  with the nearest draw dates that have accounts ("Nearest draw dates:
 *  18-Sep-2026, 13-Oct-2026.") when the response names any other. That hint
 *  is left out when the chosen date is itself one of the response's draw
 *  dates: the draw dates are counted without the Call status, so the list is
 *  then empty because of the Call status, and another date would be no
 *  fuller. */
export const listEmpty = (data, filters) => {
    if (scopeUnresolved(data) || data?.register?.built === false) return null;
    const title = 'No accounts to call';
    const drawDate = drawDateOf(filters);
    if (drawDate) {
        const body = hasFilters({ ...filters, drawDate: '' })
            ? 'No pending account matches these filters.'
            : `No pending account has its draw on ${calendarDate(drawDate)}.`;
        const listed = drawDateList(data?.drawDates).some((item) => item.date === drawDate);
        const nearest = listed ? [] : nearestDrawDates(data?.drawDates, drawDate).map(calendarDate);
        return {
            title,
            body: nearest.length ? `${body} Nearest draw dates: ${nearest.join(', ')}.` : body,
            action: 'clear',
            actionLabel: 'Clear filters',
        };
    }
    if (isCustomerFocus(filters)) {
        return { title, body: 'This customer has no open scheme account this month.', action: 'showAll', actionLabel: SHOW_ALL_LABEL };
    }
    if (hasFilters(filters)) {
        return { title, body: 'No pending account matches these filters.', action: 'clear', actionLabel: 'Clear filters' };
    }
    if (data?.coverage && data.coverage.complete === false) {
        return { title, body: 'No pending account in the showrooms that have sent data.', action: null, actionLabel: null };
    }
    return { title, body: 'No open account has a pending installment right now.', action: null, actionLabel: null };
};

/* ---------- CSV export of the calling list ---------- */

/** A missing figure stays blank in a CSV, never 0. */
export const csvNumber = (value) => (known(value) ? Number(value) : '');

/** The installment state of an account against today in India: { label, tone }. */
export const dueMeta = (row, today = todayIso()) => {
    if (!known(row?.pending_installments)) return { label: 'Pending data unavailable', tone: 'neutral' };
    const pending = Number(row.pending_installments);
    if (pending <= 0) return { label: 'No installment pending', tone: 'success' };
    const draw = dayPart(row.draw_date);
    if (draw && draw < today) return { label: `${fullN(pending)} overdue`, tone: 'danger' };
    if (draw) {
        const days = Math.ceil((Date.parse(`${draw}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
        if (days <= 7) return { label: `${fullN(pending)} due soon`, tone: 'warning' };
    }
    return { label: `${fullN(pending)} pending`, tone: 'warning' };
};

/** The columns of the calling-list CSV (toReportCsv). Identifiers stay text;
 *  the mobile is the value the screen shows for the viewer's role. */
export const EXPORT_COLUMNS = Object.freeze([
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
    { key: 'pending_amount', label: 'Pending Amount (INR, calculated)', format: csvNumber },
    { key: 'last_payment_date', label: 'Last Payment Date' },
    { key: 'draw_no', label: 'Draw No', format: csvNumber },
    { key: 'draw_date', label: 'Draw Date' },
    { key: 'installment_state', label: 'Installment Status', format: (_, row) => dueMeta(row).label },
    { key: 'maturity_amount', label: 'Maturity Amount as recorded in JewelDB (INR)', format: csvNumber },
    { key: 'call_status', label: 'Call Status', format: (value) => statusLabel(value) },
    { key: 'call_result', label: 'Call Result', format: (value) => (value ? RESULT_LABELS[value] || value : '') },
    { key: 'customer_outcome', label: 'Customer Outcome', format: (value) => (value ? ANSWER_LABELS[value] || value : '') },
    { key: 'carried_follow_up_date', label: 'Callback Carried From Last Month', format: (value, row) => (value ? `${value} (${row.carried_from_cycle || 'last month'})` : '') },
    { key: 'follow_up_date', label: 'Follow-up Date' },
    { key: 'remark', label: 'Latest Remark' },
    { key: 'last_called_by', label: 'Last Called By' },
    { key: 'last_called_at', label: 'Last Called · IST', format: (value) => istTimestamp(value, { seconds: false }) },
]);

/** The filter lines of the list CSV, in this order: Showroom, RSO, Call
 *  status, Draw date ("10-Oct-2026" or "All draw dates"), Search, Customer ID
 *  (left out when there is no customer focus). context: { options, summary }. */
export const exportFilterLines = (filters, { options, summary } = {}) => {
    const applied = appliedFilters(filters);
    const labelOf = (list, value) => list.find((item) => item.value === String(value))?.label || String(value);
    return [
        ['Showroom', labelOf(showroomOptions(options, filters, summary), applied.branchId)],
        ['RSO', labelOf(rsoOptions(options, filters, summary), applied.rso)],
        ['Call status', labelOf(callStatusOptions(filters), applied.queue)],
        ['Draw date', calendarDate(applied.drawDate) || DRAW_DATE_ALL],
        ['Search', applied.q || 'None'],
        ['Customer ID', applied.customerId || null],
    ];
};

/** The Coverage line of a CSV: "1 of 2 eligible showrooms · no source data:
 *  QB · missing showrooms are not counted as zero". */
export const coverageText = (coverage) => {
    if (!coverage) return NOT_AVAILABLE;
    const counts = hasValue(coverage.coveredShowrooms) && hasValue(coverage.eligibleShowrooms)
        ? `${coverage.coveredShowrooms} of ${coverage.eligibleShowrooms} eligible showrooms` : '';
    if (coverage.complete) return counts ? `Complete · ${counts}` : 'Complete';
    const missing = missingCodes(coverage).join(' ');
    return [counts || 'Incomplete', missing ? `no source data: ${missing}` : '', 'missing showrooms are not counted as zero']
        .filter(Boolean).join(' · ');
};

/** The preamble of the list CSV (toReportCsv's meta). `firstPage` is the
 *  export's own first response; `lines` come from exportFilterLines. */
export const exportMeta = (lines, firstPage) => ({
    report: 'Scheme calling queue',
    scope: 'Scheme accounts within your access',
    filters: lines,
    dateBasis: "This month's calling list; enrolment, maturity, payment, draw and follow-up dates are calendar dates; installment status compares with today in India time",
    timezone: BUSINESS_TIME_ZONE,
    asOf: firstPage?.sync?.last_good_at || firstPage?.sync?.finished_at || 'Last source refresh not available',
    coverage: coverageText(firstPage?.coverage),
    notes: [
        ['Contact details', 'Mobile numbers as shown on screen for your role'],
        ['Pending amount', 'Calculated: pending installments × installment amount; blank when it cannot be calculated'],
    ],
});

/** "scheme-calling-2026-10-callback_due-draw-2026-10-10-2026-10-02.csv". The
 *  call status and the draw date ("draw-2026-10-10") are named only when
 *  applied. cycleMonth is the response's. */
export const exportFileName = (cycleMonth, filters, today = todayIso()) => {
    const drawDate = drawDateOf(filters);
    return [
        'scheme-calling', cycleMonth, QUEUE_GROUPS.includes(filters?.queue) ? filters.queue : null,
        drawDate ? `draw-${drawDate}` : null, today,
    ].filter(Boolean).join('-') + '.csv';
};

/* ---------- Summary tabs: showroom-wise, RSO-wise, My summary ---------- */

/** The month columns, NEWEST first, as [{ month, label, soFar }]. None when
 *  the collection table is not configured: the Collection columns are then absent. */
export const summaryMonths = (summary) => {
    if (!summary || summary.collection?.status === 'not_configured') return [];
    return (summary.months || []).map((item) => ({
        month: item.month, label: monthLabel(item.month) || String(item.month), soFar: item.so_far === true,
    }));
};

/** The header of a summary table. Row 1: the name column (rowspan 2), then
 *  `groups` [{ key, label, span }]; row 2: `columns` [{ key, group, label,
 *  title?, note?, month? }]. A month column carries `month`, and `note` "so
 *  far" for the current month (its second line). kind: 'showrooms' | 'rsos'. */
export const summaryColumns = (summary, kind = 'showrooms') => {
    const months = summaryMonths(summary);
    return {
        nameLabel: kind === 'showrooms' ? 'Showroom' : 'RSO',
        groups: [
            { key: 'pending', label: 'Pending', span: 3 },
            ...(months.length ? [{ key: 'collection', label: 'Collection (JewelDB)', span: months.length }] : []),
        ],
        columns: [
            { key: 'accounts', group: 'pending', label: 'Accounts' },
            { key: 'amount', group: 'pending', label: 'Amount' },
            { key: 'called', group: 'pending', label: 'Called', title: 'Pending accounts called this month' },
            ...months.map((item) => ({
                key: `month_${item.month}`, group: 'collection', month: item.month, label: item.label, note: item.soFar ? 'so far' : null,
            })),
        ],
    };
};

const missingCell = (text = NO_DATA) => ({ text, missing: true, notOpen: false, srText: null, title: null });
const figureCell = (text, title = null) => ({ text, missing: false, notOpen: false, srText: null, title });

/* True when the pending amount covers fewer accounts than are pending: some
   have no installment amount. */
const amountIsPartial = (pending) => known(pending?.amount) && known(pending.amount_accounts) && known(pending.accounts)
    && Number(pending.amount_accounts) < Number(pending.accounts);

/* One pending figure of a row or a footer. An amount that covers fewer
   accounts than the row has says so after the figure ("38 of 40"), and its
   title says what that counts. */
const pendingCell = (pending, key) => {
    if (!pending) return missingCell();
    if (key === 'amount') {
        if (!known(pending.amount)) return missingCell(Number(pending.accounts) > 0 ? NOT_AVAILABLE : NO_DATA);
        if (!amountIsPartial(pending)) return figureCell(rupees(pending.amount));
        const covered = fullN(pending.amount_accounts);
        const accounts = fullN(pending.accounts);
        return figureCell(
            `${rupees(pending.amount)} · ${covered} of ${accounts}`,
            `The amount covers ${covered} of ${accounts} pending accounts; the others have no installment amount`,
        );
    }
    return known(pending[key]) ? figureCell(fullN(pending[key])) : missingCell();
};

/* One month of collection. 'ok' with a null value (a source row had no
   value) is No data, never ₹0. */
const collectionCell = (collection, month) => {
    const cell = collection?.[month];
    if (cell?.state === 'not_open') return { text: NOT_OPEN, missing: false, notOpen: true, srText: NOT_OPEN_SR, title: null };
    if (cell?.state === 'ok' && known(cell.value)) return figureCell(rupees(cell.value), cell.title || null);
    return { ...missingCell(), title: cell?.title || null };
};

/** One body or footer cell: { text, missing, notOpen, srText, title }.
 *  `source` is a row or a footer ({ pending, collection }); `column` comes
 *  from summaryColumns. missing → class scheme-call-missing; notOpen → "—"
 *  with srText in .ax-sr. Amounts are full rupees. */
export const summaryCell = (source, column) => (
    column.month ? collectionCell(source?.collection, column.month) : pendingCell(source?.pending, column.key)
);

const amountOf = (row) => (known(row?.pending?.amount) ? Number(row.pending.amount) : null);
const compareText = (left, right) => String(left ?? '').localeCompare(String(right ?? ''), 'en', { sensitivity: 'base' });

/* Pending amount high to low; rows without that figure last; then the tie rule. */
const byPendingAmount = (tie) => (left, right) => {
    const a = amountOf(left);
    const b = amountOf(right);
    if (a !== null && b !== null && a !== b) return b - a;
    if (a === null && b !== null) return 1;
    if (a !== null && b === null) return -1;
    return tie(left, right);
};

/* A row with no showroom code (collection rows without a showroom) goes after the coded ones. */
const byCode = (left, right) => (
    Number(!left?.showroom_code) - Number(!right?.showroom_code) || compareText(left?.showroom_code, right?.showroom_code)
);

/** Showroom rows in screen order: pending amount high to low, rows without
 *  figures last, ties by code. The input is not changed. */
export const sortShowroomRows = (rows) => [...(rows || [])].sort(byPendingAmount(byCode));

const rsoSortName = (row) => (row?.unassigned ? 'Unassigned' : row?.rso_name || `EMP ${row?.rso_emp_code ?? ''}`);

/** RSO rows in screen order: pending amount high to low over all rows (sort
 *  before paging), rows without figures last, ties by name, then showroom. */
export const sortRsoRows = (rows) => [...(rows || [])].sort(byPendingAmount((left, right) => (
    compareText(rsoSortName(left), rsoSortName(right)) || byCode(left, right)
    || Number(left?.rso_emp_code || 0) - Number(right?.rso_emp_code || 0)
)));

/** A stable React key for a summary row: "7" for a showroom, "7:153" or
 *  "7:unassigned" for an RSO row, "none" when the row has no showroom. */
export const summaryRowKey = (row) => {
    const rso = row?.unassigned ? RSO_UNASSIGNED : row?.rso_emp_code;
    return [row?.branch_id ?? 'none', ...(hasValue(rso) ? [rso] : [])].join(':');
};

/** True when a row's name is a button: it has pending accounts and is on the viewer's roster. */
export const canDrill = (row) => Number(row?.pending?.accounts) > 0 && row?.on_roster !== false && hasValue(row?.branch_id);

/** The mark on figures that are from an earlier refresh. */
export const LAST_REFRESH = 'Last refresh';

/** The ids (as strings) of the showrooms whose pending figures are from the
 *  last refresh that had them. */
export const staleShowroomIds = (summary) => new Set(
    (summary?.showrooms || []).filter((row) => row.stale === true && hasValue(row.branch_id)).map((row) => String(row.branch_id)),
);

/** True when an RSO row's pending figures are from an earlier refresh: its
 *  showroom is one of staleShowroomIds(summary). The row then carries the
 *  "Last refresh" badge, as its showroom does on Showroom-wise. */
export const rsoRowStale = (row, staleIds) => Boolean(row?.pending) && Boolean(staleIds?.has(String(row.branch_id)));

/** The name cell of a showroom row: { text, badge }. text is "CODE · Name",
 *  with " · Closed showroom" or " · Other showroom" off the roster, or
 *  "Showroom not identified" for collection rows with no showroom. badge is
 *  "Last refresh" (a neutral Badge) when the figures are from the last
 *  refresh that had this showroom, else null. */
export const showroomRowName = (row) => {
    if (!hasValue(row?.branch_id)) return { text: 'Showroom not identified', badge: null };
    const base = showroomText(row) || `Showroom ${row.branch_id}`;
    const off = row.on_roster === false ? ` · ${row.closed ? 'Closed showroom' : 'Other showroom'}` : '';
    return { text: `${base}${off}`, badge: row.stale === true ? LAST_REFRESH : null };
};

/* The RSO's name alone. The server names an RSO it has no name for "Emp 153",
   which the employee code already says. */
const rsoNameOnly = (row) => (
    row?.rso_name && !/^emp \d+$/i.test(String(row.rso_name).trim()) ? String(row.rso_name) : ''
);

/** The name cell of an RSO row: { text, second }. text is "Name · EMP 153" or
 *  "Unassigned"; second is the showroom code (its second line; the table has
 *  no Showroom column). */
export const rsoRowName = (row) => {
    const code = hasValue(row?.rso_emp_code) ? `EMP ${row.rso_emp_code}` : '';
    return {
        text: row?.unassigned ? 'Unassigned' : [rsoNameOnly(row), code].filter(Boolean).join(' · ') || 'Unassigned',
        second: hasValue(row?.branch_id) ? row.showroom_code || row.showroom_name || `Showroom ${row.branch_id}` : 'Showroom not identified',
    };
};

/** The RSO-wise showroom filter a showroom name opens: that showroom's id as a string. */
export const showroomDrill = (row) => String(row.branch_id);

/** The Calling-list filters an RSO name opens: that showroom and RSO
 *  ("Unassigned" drills with rso=unassigned). */
export const rsoDrill = (row) => drillFilters({
    branchId: row.branch_id, rso: row.unassigned ? RSO_UNASSIGNED : row.rso_emp_code,
});

/** The Showroom select of the RSO-wise tab: "All showrooms", then each
 *  showroom that has an RSO row. Show it only when hasChoice is true (more
 *  than one showroom). */
export const summaryShowroomOptions = (summary) => {
    const seen = new Map();
    (summary?.rsos || []).forEach((row) => {
        if (!hasValue(row.branch_id) || seen.has(String(row.branch_id))) return;
        const showroom = (summary.showrooms || []).find((item) => String(item.branch_id) === String(row.branch_id));
        seen.set(String(row.branch_id), showroomText(showroom) || row.showroom_code || `Showroom ${row.branch_id}`);
    });
    const list = [...seen].map(([value, label]) => ({ value, label })).sort((left, right) => compareText(left.label, right.label));
    return { options: [{ value: '', label: 'All showrooms' }, ...list], hasChoice: list.length > 1 };
};

/** RSO rows of one showroom (all rows when branchId is ''). Filter before the pager and go to page 1. */
export const filterRsoRows = (rows, branchId = '') => (
    branchId ? (rows || []).filter((row) => String(row.branch_id) === String(branchId)) : [...(rows || [])]
);

/** The useClientPager `search` matcher of the RSO-wise tab: the RSO's name or
 *  employee code. `query` is already lower case. */
export const rsoRowMatches = (row, query) => {
    const name = rsoRowName(row);
    return `${name.text} ${row?.rso_emp_code ?? ''}`.toLowerCase().includes(String(query ?? '').trim().toLowerCase());
};

/** The filters of the RSO-wise tab: the Showroom select and the search text. */
export const SUMMARY_FILTERS = Object.freeze({ branchId: '', search: '' });

/** The RSO-wise table before paging: { rows, branchId, search, select }.
 *  rows are in screen order over every row, then narrowed by the Showroom
 *  select and the search; branchId and search are the filters as applied (a
 *  showroom with no RSO row is not applied); select comes from
 *  summaryShowroomOptions. The screen and the CSV both read this. */
export const rsoView = (summary, filters) => {
    const select = summaryShowroomOptions(summary);
    const wanted = String(filters?.branchId ?? '');
    const branchId = select.options.some((item) => item.value === wanted) ? wanted : '';
    const search = String(filters?.search ?? '').trim();
    const rows = filterRsoRows(sortRsoRows(summary?.rsos), branchId);
    return { rows: search ? rows.filter((row) => rsoRowMatches(row, search)) : rows, branchId, search, select };
};

const partialTitle = (cell) => (
    known(cell?.observed_showrooms) && known(cell?.eligible_showrooms) && Number(cell.observed_showrooms) < Number(cell.eligible_showrooms)
        ? `From ${fullN(cell.observed_showrooms)} of ${fullN(cell.eligible_showrooms)} showrooms` : null
);

/* The server totals in the shape of a row, so summaryCell prints a footer cell too. */
const totalsSource = (summary) => {
    const totals = summary?.totals || null;
    const collection = totals?.collection
        ? Object.fromEntries(summaryMonths(summary).map(({ month }) => {
            const cell = totals.collection[month];
            return [month, { state: cell ? 'ok' : 'no_rows', value: cell?.value ?? null, title: partialTitle(cell) }];
        }))
        : null;
    return { pending: totals?.pending || null, collection };
};

const sumOf = (values) => values.reduce((total, value) => total + Number(value), 0);

/* The total of the rows on screen: each figure is the sum of the cells that
   have one, and is missing when no row has one. A month is No data when no
   row has a figure for it or when any 'ok' cell has no value. `customers` is
   left out: one customer can hold accounts under two RSOs. */
const sumSource = (rows, months) => {
    const withPending = rows.filter((row) => row.pending);
    const figure = (key) => {
        const values = withPending.map((row) => row.pending[key]).filter(known);
        return values.length ? sumOf(values) : null;
    };
    const pending = withPending.length ? {
        accounts: figure('accounts'),
        installments: figure('installments'),
        amount: figure('amount'),
        amount_accounts: figure('amount_accounts'),
        called: figure('called'),
    } : null;
    const collection = rows.some((row) => row.collection)
        ? Object.fromEntries(months.map(({ month }) => {
            const cells = rows.map((row) => row.collection?.[month]).filter((cell) => cell?.state === 'ok');
            if (!cells.length) return [month, { state: 'no_rows', value: null }];
            return [month, { state: 'ok', value: cells.every((cell) => known(cell.value)) ? sumOf(cells.map((cell) => cell.value)) : null }];
        }))
        : null;
    return { pending, collection };
};

/* The states of a roster showroom that should have pending figures this
   month. A showroom that is not trading, not open yet or closed, and the row
   for collection without a showroom, are not gaps in the total. */
const EXPECTS_PENDING = ['covered', 'missing', 'register_not_built'];

/** The footer of Showroom-wise, or null when there is one row or none:
 *  { label: "Total · 7 of 9 showrooms", pending, collection } with the
 *  server totals (print each cell with summaryCell). n counts the rows that
 *  have pending figures; m the roster showrooms that should have them (never
 *  less than n), so "4 of 5" means one showroom is missing from the total. A
 *  month total from fewer showrooms than were open carries the title "From 7
 *  of 9 showrooms". */
export const showroomFooter = (summary, rows) => {
    const list = rows || [];
    if (list.length <= 1) return null;
    const withFigures = list.filter((row) => row.pending).length;
    const expected = list.filter((row) => row.on_roster !== false && EXPECTS_PENDING.includes(row.state)).length;
    return { label: `Total · ${fullN(withFigures)} of ${fullN(Math.max(expected, withFigures))} showrooms`, ...totalsSource(summary) };
};

/** The footer of RSO-wise, or null when there is one row or none:
 *  { label: "Total · 12 RSOs", pending, collection }. `rows` are the rows
 *  after the Showroom select and the search. With no filter: the server
 *  totals. Filtered to one showroom: that showroom's row. With a search: the
 *  sum of the cells that have a figure. */
export const rsoFooter = (summary, rows, { branchId = '', search = '' } = {}) => {
    const list = rows || [];
    if (list.length <= 1) return null;
    const label = `Total · ${fullN(list.length)} RSOs`;
    const showroom = branchId ? (summary?.showrooms || []).find((row) => String(row.branch_id) === String(branchId)) : null;
    if (String(search ?? '').trim() || (branchId && !showroom)) return { label, ...sumSource(list, summaryMonths(summary)) };
    if (showroom) return { label, pending: showroom.pending || null, collection: showroom.collection || null };
    return { label, ...totalsSource(summary) };
};

/** The one-line <caption> of a summary table. kind: 'showrooms' | 'rsos' | 'own'. */
export const summaryCaption = (kind) => `${{ showrooms: 'Showroom-wise', rsos: 'RSO-wise', own: 'My summary' }[kind] || 'Summary'} · pending and collection`;

/** The note under a summary table (a <p> after the scroller, joined with
 *  aria-describedby). kind: 'showrooms' | 'rsos' | 'own'. It explains only
 *  what the table shows: "n of m" under an amount when a figure has one, and
 *  the "Last refresh" badge when a showroom carries it. An RSO's own figures
 *  (My summary) are not the Sales dashboard's showroom figure and carry no
 *  badge, so neither is mentioned there. */
export const summaryNote = (summary, kind = 'showrooms') => {
    const months = summaryMonths(summary);
    const current = months.find((item) => item.soFar);
    const own = kind === 'own';
    const figures = [...((kind === 'showrooms' ? summary?.showrooms : summary?.rsos) || []).map((row) => row.pending), summary?.totals?.pending];
    const partial = figures.find(amountIsPartial);
    return [
        'Pending amount is calculated: pending installments × installment amount.',
        partial
            ? `Under an amount, a line such as ${fullN(partial.amount_accounts)} of ${fullN(partial.accounts)} means the amount covers ${fullN(partial.amount_accounts)} of the ${fullN(partial.accounts)} pending accounts; the others have no installment amount.`
            : null,
        months.length
            ? `Collection is collection_value as recorded in JewelDB (collection less new enrolment)${own ? '' : ', the figure the Sales dashboard shows per showroom'}.`
            : null,
        current ? `${current.label} is so far.` : null,
        !own && staleShowroomIds(summary).size ? `${LAST_REFRESH} = figures from the last refresh that had this showroom.` : null,
    ].filter(Boolean).join(' ');
};

/** The banners inside a summary panel as [{ key, tone, text }]: 'scope' (the
 *  only thing shown, no table), 'register', 'collection'. */
export const summaryBanners = (summary) => {
    if (scopeUnresolved(summary)) {
        return [{
            key: 'scope',
            tone: 'warning',
            text: summary.scope.kind === 'own' ? NO_EMPLOYEE_CODE_TEXT
                : 'Your login has no showroom, so the summary cannot be shown. Ask an admin to add it.',
        }];
    }
    const banners = [];
    if (summary?.register?.built === false) {
        banners.push({ key: 'register', tone: 'info', text: "This month's list is being prepared. Pending figures appear after the first refresh today." });
    }
    if (summary?.collection?.status === 'failed') {
        banners.push({ key: 'collection', tone: 'warning', text: 'Collection could not load. Pending figures are not affected.' });
    }
    return banners;
};

/** The empty state of a summary table as { title, body, action, actionLabel }.
 *  action is 'clear' (the RSO-wise filters found nothing) or null.
 *  kind: 'showrooms' | 'rsos'. */
export const summaryEmpty = (kind, { filtered = false } = {}) => {
    if (kind === 'showrooms') {
        return { title: 'No showroom to show', body: 'No showroom within your access has scheme figures.', action: null, actionLabel: null };
    }
    if (filtered) {
        return { title: 'No RSO found', body: 'No RSO matches this showroom and search.', action: 'clear', actionLabel: 'Clear filters' };
    }
    return { title: 'No RSO to show', body: 'No RSO has a pending account or a collection in these months.', action: null, actionLabel: null };
};

/** "My summary" of an RSO login, transposed so it needs no sideways scroll:
 *  { columns: [{ key, label }], rows: [{ key, group, label, note, title, cells }] }.
 *  One row per figure (Pending accounts, Pending amount, Called, then one row
 *  per month newest first) and one value column per own line (normally one,
 *  headed by its showroom code). cells[i] belongs to columns[i]. With no own
 *  line the one column is the RSO's own total. */
export const mySummary = (summary) => {
    const { columns: figures } = summaryColumns(summary, 'rsos');
    const lines = sortRsoRows(summary?.rsos || []);
    const sources = lines.length ? lines : [totalsSource(summary)];
    const rowLabels = { accounts: 'Pending accounts', amount: 'Pending amount', called: 'Called' };
    return {
        columns: lines.length
            ? lines.map((row) => ({ key: summaryRowKey(row), label: rsoRowName(row).second }))
            : [{ key: 'total', label: 'My figures' }],
        rows: figures.map((column) => ({
            key: column.key,
            group: column.group === 'collection' ? 'Collection (JewelDB)' : 'Pending',
            label: rowLabels[column.key] || column.label,
            note: column.note || null,
            title: column.title || null,
            cells: sources.map((source) => summaryCell(source, column)),
        })),
    };
};

const csvCollection = (cell) => (cell?.state === 'ok' ? csvNumber(cell.value) : '');

const rowNote = (row) => {
    if (row.stale === true) return LAST_REFRESH;
    if (row.on_roster === false && hasValue(row.branch_id)) return row.closed ? 'Closed showroom' : 'Other showroom';
    return '';
};

/** A summary table for toReportCsv as { columns, rows }: the rows in screen
 *  order (pass them already sorted and filtered), exact numbers, and a blank
 *  cell for a figure that does not exist or a month the showroom was not
 *  open. The Note column says "Last refresh" where the screen shows that
 *  badge. kind: 'showrooms' | 'rsos'. */
export const summaryCsv = (kind, summary, rows) => {
    const months = summaryMonths(summary);
    const monthKey = (month) => `month_${month}`;
    const staleIds = staleShowroomIds(summary);
    const names = kind === 'showrooms'
        ? [
            { key: 'showroom_code', label: 'Showroom', text: true },
            { key: 'name', label: 'Showroom Name' },
        ]
        : [
            { key: 'showroom_code', label: 'Showroom', text: true },
            { key: 'rso_name', label: 'RSO' },
            { key: 'rso_emp_code', label: 'RSO Emp Code', text: true },
        ];
    return {
        columns: [
            ...names,
            { key: 'note', label: 'Note' },
            { key: 'accounts', label: 'Pending Accounts' },
            { key: 'amount', label: 'Pending Amount (INR, calculated)' },
            { key: 'amount_accounts', label: 'Accounts In Pending Amount' },
            { key: 'called', label: 'Pending Accounts Called This Month' },
            ...months.map((item) => ({
                key: monthKey(item.month), label: `Collection ${item.label}${item.soFar ? ' so far' : ''} (INR)`,
            })),
        ],
        rows: (rows || []).map((row) => ({
            showroom_code: row.showroom_code ?? '',
            name: hasValue(row.branch_id) ? row.name ?? '' : 'Showroom not identified',
            rso_name: row.unassigned ? 'Unassigned' : rsoNameOnly(row),
            rso_emp_code: row.rso_emp_code ?? '',
            note: kind === 'showrooms' ? rowNote(row) : (rsoRowStale(row, staleIds) ? LAST_REFRESH : ''),
            accounts: csvNumber(row.pending?.accounts),
            amount: csvNumber(row.pending?.amount),
            amount_accounts: csvNumber(row.pending?.amount_accounts),
            called: csvNumber(row.pending?.called),
            ...Object.fromEntries(months.map((item) => [monthKey(item.month), csvCollection(row.collection?.[item.month])])),
        })),
    };
};

const SUMMARY_SCOPE = { all: 'All showrooms', showrooms: 'Showrooms within your access', own: 'Your own Kitty accounts' };

/** The preamble of a summary CSV (toReportCsv's meta). `filters` are
 *  [label, value] lines, for example [['Showroom', 'CHK · Chowk'], ['Search', 'asha']]. */
export const summaryExportMeta = (kind, summary, filters = []) => {
    const current = summaryMonths(summary).find((item) => item.soFar);
    return {
        report: kind === 'showrooms' ? 'Scheme calling · showroom summary' : 'Scheme calling · RSO summary',
        scope: SUMMARY_SCOPE[summary?.scope?.kind] || 'Scheme accounts within your access',
        filters,
        dateBasis: [
            `Pending figures from the ${monthLabel(summary?.cycleMonth) || 'current'} calling list`,
            'collection by calendar month',
            current ? `${current.label} is so far` : null,
        ].filter(Boolean).join('; '),
        timezone: BUSINESS_TIME_ZONE,
        asOf: summary?.sync?.last_good_at || 'Last source refresh not available',
        coverage: coverageText(summary?.coverage),
        notes: [
            ['Pending amount', 'Calculated: pending installments × installment amount'],
            ['Collection', 'collection_value as recorded in JewelDB (collection less new enrolment)'],
            ['Blank cells', 'A blank cell is no data, not zero'],
        ],
    };
};

/** "scheme-calling-showrooms-2026-10-2026-10-02.csv". */
export const summaryFileName = (kind, summary, today = todayIso()) => (
    ['scheme-calling', kind === 'showrooms' ? 'showrooms' : 'rsos', summary?.cycleMonth, today].filter(Boolean).join('-') + '.csv'
);

/** The filter lines of a summary CSV: Showroom-wise has no filter, RSO-wise
 *  names its Showroom select and its search, My summary has none. */
export const summaryFilterLines = (kind, summary, filters) => {
    if (summary?.scope?.kind === 'own') return [];
    if (kind === 'showrooms') return [['Showroom', 'All showrooms']];
    const view = rsoView(summary, filters);
    return [
        ['Showroom', view.select.options.find((item) => item.value === view.branchId)?.label || 'All showrooms'],
        ['Search', view.search || 'None'],
    ];
};

/** The Export CSV of a summary tab from the rows in memory, as
 *  { fileName, meta, columns, rows } for toReportCsv(meta, rows, columns): the
 *  rows the screen shows (every page of them), in the same order. null when
 *  there is nothing to export: no summary yet, or a login that cannot be
 *  identified. `filters` are the RSO-wise filters. kind: 'showrooms' | 'rsos'. */
export const summaryExport = (kind, summary, filters = SUMMARY_FILTERS, today = todayIso()) => {
    if (!summary || scopeUnresolved(summary)) return null;
    const applied = summary.scope?.kind === 'own' ? SUMMARY_FILTERS : filters;
    const rows = kind === 'showrooms' ? sortShowroomRows(summary.showrooms) : rsoView(summary, applied).rows;
    return {
        fileName: summaryFileName(kind, summary, today),
        meta: summaryExportMeta(kind, summary, summaryFilterLines(kind, summary, applied)),
        ...summaryCsv(kind, summary, rows),
    };
};
