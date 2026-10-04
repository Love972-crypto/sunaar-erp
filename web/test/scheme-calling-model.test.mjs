import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inspect } from 'node:util';
import {
    ANSWER_LABELS, CALL_RESULT_OPTIONS, CONNECTED_ANSWER_OPTIONS, DEFAULT_FILTERS, DISCARD_CONSEQUENCE, DRAW_DATE_ALL,
    DRAW_DATE_MARKS_LABEL, EMPTY_FORM,
    EXPORT_COLUMNS, LAST_REFRESH, NO_CALL, NO_CALL_ANSWER_OPTIONS, NO_DATA, NO_EMPLOYEE_CODE_TEXT, NOT_AVAILABLE, NOT_EDITABLE_TEXT, NOT_OPEN,
    NOT_OPEN_SR, QUEUE_GROUPS, QUEUE_LABELS, RESULT_LABELS, SUMMARY_FILTERS,
    accountFacts, answerGroupFor, applySavedCall, calendarDate, callControl, callHistory, callLabel, callStatusOptions,
    callText, canDrill, chooseAnswer, chooseResult, clearFocus, compactRupeesText, countText, coverageText, csvNumber,
    customer360Path, customerFocusOf, customerLabel, dateFieldFor, dayMonth, draftSubject, drawDateMarks, drawDateOpenTo,
    drawDatePassed, drillFilters, dueMeta,
    exportFileName, exportFilterLines, exportMeta, exportParams, filterChips, filterRsoRows, focusBannerText,
    formError, freshnessLine, hasFilters, hasManyShowrooms, initialFilters, instantText, isCustomerFocus, isDirty,
    isDoNotContactChoice, isOlderBasis, lastCall, listBanners, listEmpty, listParams, listTiles, mobileText,
    monthLabel, mySummary, nearestDrawDates, newRequestKey, pendingSumText, promiseText, queueGroupOf, remarkFieldFor, requestBody,
    resultOptionsFor, rovingIndex, rowBadge, rowFigure, rowMetaLines, rsoDrill, rsoFooter, rsoOptions, rsoRowMatches,
    rsoRowName, rsoRowStale, rsoView, rupeesText, sameFilters, saveBody, saveToast, searchText, showroomDrill, showroomFooter, showroomOptions,
    showroomRowName, siblingBlock, siblingLine, sortRsoRows, sortShowroomRows, staleNotice, staleShowroomIds, statusLabel, statusOf,
    summaryBanners, summaryCaption, summaryCell, summaryColumns, summaryCsv, summaryEmpty, summaryExport, summaryExportMeta,
    summaryFileName, summaryFilterLines, summaryMonths, summaryNote, summaryRowKey, summaryShowroomOptions, tabsFor, taskBasis, todayIso, withShowroom,
} from '../src/pages/crm/schemeCallingModel.js';
import { toCsv, toReportCsv } from '../src/utils/csv.js';

const TODAY = '2026-10-02';

/* A calling-list row as the service's list() sends it. */
const row = (extra = {}) => ({
    task_id: 11, cycle_month: '2026-10', branch_id: 7, showroom_code: 'CHK',
    customer_id: '00041', customer_name: 'Asha Verma', mobile: '9876543210',
    scheme_group_id: '12', account_number: '1234', scheme_type: 'YGS 8',
    rso_name: 'Ravi Kumar', rso_emp_code: 153,
    installment_amount: 5000, total_installments: 8, paid_installments: 5, pending_installments: 2,
    pending_amount: 10000, last_payment_date: '2026-08-12', draw_no: 8, draw_date: '2026-10-10',
    call_status: 'pending', call_result: null, customer_outcome: null, latest_event_id: null,
    remark: null, follow_up_date: null, last_called_by: null, last_called_at: null,
    carried_call_status: null, carried_follow_up_date: null, carried_remark: null, carried_from_cycle: null,
    contact_restriction: { restriction: 'unknown', restricted: false, reason: null },
    ...extra,
});
const RESTRICTED = { contact_restriction: { restriction: 'do_not_contact', restricted: true, reason: 'Asked us to stop calling.' } };

/* The cells of one CSV line (RFC 4180 quoting). `raw` keeps a quoted cell as
   it is written in the file, quotes included. */
const csvCells = (line, raw = false) => {
    const cells = [];
    let current = '';
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
        const char = line[index];
        if (quoted && char === '"' && line[index + 1] === '"') {
            current += raw ? '""' : '"';
            index += 1;
        } else if (char === '"') {
            quoted = !quoted;
            if (raw) current += char;
        } else if (char === ',' && !quoted) {
            cells.push(current);
            current = '';
        } else current += char;
    }
    return [...cells, current];
};

/* ---------- Missing values and dates ---------- */

test('a missing figure is a word, never 0', () => {
    assert.equal(countText(null), 'No data');
    assert.equal(countText(undefined), NO_DATA);
    assert.equal(countText(''), NO_DATA);
    assert.equal(countText(0), '0', 'a real zero stays 0');
    assert.equal(countText(1234), '1,234');
    assert.equal(rupeesText(null), 'No data');
    assert.equal(rupeesText(null, NOT_AVAILABLE), 'Not available');
    assert.equal(rupeesText(0), '₹0');
    assert.equal(rupeesText(2579332), '₹25,79,332', 'full rupees with Indian grouping');
    assert.equal(rupeesText(-18500), '−₹18,500', 'a negative month leads with a minus sign');
    assert.equal(compactRupeesText(null), 'No data');
    assert.equal(compactRupeesText(2579332), '₹25.79 L');
    assert.equal(csvNumber(null), '');
    assert.equal(csvNumber(0), 0);
    assert.equal(NOT_OPEN, '—');
});

test('calendar dates print as stored; instants print in India time with IST', () => {
    assert.equal(calendarDate('2026-10-10'), '10-Oct-2026');
    assert.equal(calendarDate('2026-09-01'), '01-Sep-2026', 'Sep, never Sept');
    assert.equal(calendarDate('2026-10-10T00:00:00.000Z'), '10-Oct-2026', 'only the calendar day is read');
    assert.equal(calendarDate(null), null);
    assert.equal(calendarDate('soon'), null);
    assert.equal(dayMonth('2026-10-01'), '01-Oct');
    assert.equal(dayMonth(''), null);
    /* 19:30 UTC on the 1st is 01:00 on the 2nd in India. */
    assert.equal(instantText('2026-10-01T19:30:00Z'), '02-Oct-2026 · 01:00 IST');
    assert.equal(instantText('2026-10-02T05:20:00Z'), '02-Oct-2026 · 10:50 IST');
    assert.equal(instantText(null), null);
    assert.equal(instantText('not a date'), null);
    assert.equal(monthLabel('2026-10'), 'Oct 2026');
    assert.equal(monthLabel(null), null);
    assert.equal(todayIso(new Date('2026-10-01T19:30:00Z')), '2026-10-02', 'today is the India day');
    assert.equal(freshnessLine({ last_good_at: '2026-10-02T05:20:00Z' }), 'Updated 02-Oct-2026 · 10:50 IST');
    assert.equal(freshnessLine({ finished_at: '2026-10-02T05:20:00Z', last_good_at: null }), null, 'nothing when the last good refresh is unknown');
    assert.equal(freshnessLine(null), null);
});

/* ---------- Vocabulary and the call form ---------- */

test('the call vocabulary keeps the owner\'s words', () => {
    assert.deepEqual(CALL_RESULT_OPTIONS.map((item) => item.label),
        ['Connected', 'No answer', 'Busy', 'Switched off', 'Wrong number', 'No call (payment / reset)']);
    assert.deepEqual(CONNECTED_ANSWER_OPTIONS.map((item) => item.label),
        ['Kitty payment promised', 'Callback requested', 'Paid / resolved', 'Not interested', 'Do not contact']);
    assert.deepEqual(NO_CALL_ANSWER_OPTIONS.map((item) => item.label), ['Paid / resolved', 'Reset to not called']);
    assert.deepEqual(QUEUE_GROUPS, ['callback_due', 'not_called', 'retry', 'waiting', 'closed']);
    assert.deepEqual(QUEUE_GROUPS.map((group) => QUEUE_LABELS[group]),
        ['Callbacks due', 'Not called yet', 'Try again', 'Call on a later date', 'Done for this month']);
    assert.equal(statusLabel('pending'), 'Not called yet', '"Pending" is a word for money only');
    assert.equal(statusLabel(undefined), 'Not called yet');
    assert.equal(statusLabel('refused'), 'Not interested');
    assert.equal(RESULT_LABELS.switched_off, 'Switched off');
    assert.equal(ANSWER_LABELS.pending, 'Reset to not called');
    /* No label of a choice, a queue group or a status says "Pending". */
    const words = [...CALL_RESULT_OPTIONS, ...CONNECTED_ANSWER_OPTIONS, ...NO_CALL_ANSWER_OPTIONS].map((item) => item.label)
        .concat(Object.values(QUEUE_LABELS), ['pending', 'follow_up', 'no_answer'].map(statusLabel));
    assert.equal(words.some((word) => /pending/i.test(word)), false);
});

test('the choice groups follow the call result only', () => {
    assert.equal(resultOptionsFor(false).length, 6);
    assert.deepEqual(resultOptionsFor(true).map((item) => item.value), [NO_CALL], 'a do-not-contact customer gets only No call');
    assert.equal(answerGroupFor('connected').label, "Customer's answer");
    assert.equal(answerGroupFor('connected').options, CONNECTED_ANSWER_OPTIONS);
    assert.equal(answerGroupFor(NO_CALL).label, 'What to record');
    assert.equal(answerGroupFor(NO_CALL).options, NO_CALL_ANSWER_OPTIONS);
    for (const result of ['', 'no_answer', 'busy', 'switched_off', 'wrong_number']) assert.equal(answerGroupFor(result), null);
    assert.deepEqual(dateFieldFor('connected', 'payment_promised'), { label: 'Payment date (optional)', required: false });
    assert.deepEqual(dateFieldFor('connected', 'follow_up'), { label: 'Callback date', required: true });
    assert.equal(dateFieldFor('connected', 'paid_resolved'), null);
    assert.equal(dateFieldFor('no_answer', 'follow_up'), null, 'a stale answer under an unreached result has no date');
    assert.deepEqual(remarkFieldFor('connected', 'do_not_contact'), { label: 'Reason', required: true });
    assert.deepEqual(remarkFieldFor('connected', 'refused'), { label: 'Remark', required: false });
    assert.equal(isDoNotContactChoice('connected', 'do_not_contact'), true);
    assert.equal(isDoNotContactChoice(NO_CALL, 'paid_resolved'), false);
});

test('the form starts empty; any choice or typed text makes it an unsaved note', () => {
    assert.deepEqual(EMPTY_FORM, { result: '', answer: '', followUpDate: '', remark: '' });
    assert.equal(isDirty(EMPTY_FORM), false);
    assert.equal(isDirty({ ...EMPTY_FORM, remark: '   ' }), false, 'spaces alone are not a note');
    assert.equal(isDirty({ ...EMPTY_FORM, result: 'connected' }), true, 'a tapped call result is already a draft');
    assert.equal(isDirty({ ...EMPTY_FORM, remark: 'call after 6' }), true);
    const picked = chooseAnswer(chooseResult(EMPTY_FORM, 'connected'), 'follow_up');
    const dated = { ...picked, followUpDate: '2026-10-12', remark: 'evening' };
    assert.deepEqual(chooseAnswer(dated, 'payment_promised'), { ...dated, answer: 'payment_promised', followUpDate: '' }, 'another answer clears the date');
    assert.equal(chooseAnswer(dated, 'follow_up'), dated, 'the same answer changes nothing');
    assert.deepEqual(chooseResult(dated, 'busy'), { result: 'busy', answer: '', followUpDate: '', remark: 'evening' }, 'another result drops the answer and keeps the remark');
});

test('saveBody builds status, callResult and customerOutcome from the pair', () => {
    const base = { remark: '', followUpDate: '', latestEventId: null };
    assert.deepEqual(saveBody({ ...base, result: 'no_answer', answer: '' }), {
        status: 'no_answer', callResult: 'no_answer', customerOutcome: null, remark: undefined, followUpDate: undefined, expectedLatestEventId: null,
    });
    assert.deepEqual(saveBody({ ...base, result: 'switched_off', answer: 'follow_up' }), {
        status: 'switched_off', callResult: 'switched_off', customerOutcome: null, remark: undefined, followUpDate: undefined, expectedLatestEventId: null,
    }, 'an unreached result ignores a leftover answer');
    assert.deepEqual(saveBody({ result: 'connected', answer: 'payment_promised', remark: ' will pay ', followUpDate: '2026-10-10', latestEventId: '42' }), {
        status: 'payment_promised', callResult: 'connected', customerOutcome: 'payment_promised', remark: 'will pay', followUpDate: '2026-10-10', expectedLatestEventId: 42,
    });
    assert.equal(saveBody({ ...base, result: 'connected', answer: 'payment_promised' }).followUpDate, undefined, 'the payment date is optional');
    /* Paid / resolved after Connected is a connected call; after No call it is no call. */
    assert.deepEqual(saveBody({ ...base, result: 'connected', answer: 'paid_resolved', followUpDate: '2026-10-10' }), {
        status: 'paid_resolved', callResult: 'connected', customerOutcome: 'paid_resolved', remark: undefined, followUpDate: undefined, expectedLatestEventId: null,
    });
    assert.deepEqual(saveBody({ ...base, result: NO_CALL, answer: 'paid_resolved' }), {
        status: 'paid_resolved', callResult: null, customerOutcome: 'paid_resolved', remark: undefined, followUpDate: undefined, expectedLatestEventId: null,
    });
    assert.deepEqual(saveBody({ ...base, result: NO_CALL, answer: 'pending', latestEventId: 9 }), {
        status: 'pending', callResult: null, customerOutcome: null, remark: undefined, followUpDate: undefined, expectedLatestEventId: 9,
    });
    assert.equal(saveBody({ ...base, result: 'connected', answer: 'do_not_contact', remark: 'asked' }).status, 'do_not_contact');
    assert.equal(saveBody({ ...base, result: 'connected', answer: 'refused' }).customerOutcome, 'refused');
    assert.equal(saveBody({ ...base, result: 'connected', answer: '' }), null, 'no body until the pair is complete');
    assert.equal(saveBody({ ...base, result: 'connected', answer: 'pending' }), null, 'Reset is not an answer to a connected call');
    assert.equal(saveBody({ ...base, result: '', answer: '' }), null);
    assert.equal(saveBody(), null);
    assert.equal(statusOf('wrong_number', ''), 'wrong_number');
    assert.equal(statusOf('nonsense', ''), '');
});

test('the form checks say what to choose, in the spec\'s words', () => {
    const form = (extra) => ({ ...EMPTY_FORM, ...extra });
    assert.deepEqual(formError(form(), TODAY), { field: 'result', message: 'Choose the call result.' });
    assert.deepEqual(formError(form({ result: 'connected' }), TODAY), { field: 'answer', message: "Choose the customer's answer." });
    assert.deepEqual(formError(form({ result: NO_CALL }), TODAY), { field: 'answer', message: 'Choose Paid / resolved or Reset to not called.' });
    assert.deepEqual(formError(form({ result: 'connected', answer: 'follow_up' }), TODAY), { field: 'followUpDate', message: 'Choose the callback date.' });
    assert.deepEqual(formError(form({ result: 'connected', answer: 'follow_up', followUpDate: '2026-10-01' }), TODAY),
        { field: 'followUpDate', message: 'Choose today or a later date.' });
    assert.deepEqual(formError(form({ result: 'connected', answer: 'payment_promised', followUpDate: '2026-09-30' }), TODAY),
        { field: 'followUpDate', message: 'Choose today or a later date.' });
    assert.deepEqual(formError(form({ result: 'connected', answer: 'do_not_contact', remark: '  ' }), TODAY),
        { field: 'remark', message: 'Write why the customer asked not to be contacted.' });
    assert.equal(formError(form({ result: 'connected', answer: 'follow_up', followUpDate: TODAY }), TODAY), null, 'today is allowed');
    assert.equal(formError(form({ result: 'connected', answer: 'payment_promised' }), TODAY), null, 'a promise needs no date');
    assert.equal(formError(form({ result: 'connected', answer: 'do_not_contact', remark: 'asked' }), TODAY), null);
    assert.equal(formError(form({ result: 'busy' }), TODAY), null);
    assert.equal(formError(form({ result: NO_CALL, answer: 'paid_resolved' }), TODAY), null);
    /* A do-not-contact customer can only have a payment or a reset recorded. */
    assert.equal(formError(form({ result: 'busy', restricted: true }), TODAY).field, 'result');
    assert.equal(formError(form({ result: NO_CALL, answer: 'paid_resolved', restricted: true }), TODAY), null);
});

test('one request key per unchanged payload; a changed payload gets a new key', () => {
    const ref = { current: null };
    const body = saveBody({ result: 'busy', answer: '', remark: 'x', followUpDate: '', latestEventId: null });
    const first = requestBody(ref, body);
    const again = requestBody(ref, { ...body });
    assert.equal(first.requestKey, again.requestKey, 'a double submit or a retry replays the same key');
    assert.match(first.requestKey, /^[A-Za-z0-9_-]{16,100}$/);
    assert.equal(first.status, 'busy');
    const changed = requestBody(ref, { ...body, remark: 'y' });
    assert.notEqual(changed.requestKey, first.requestKey);
    /* A key restored from the draft registry after a remount is reused. */
    const restored = { current: { ...ref.current } };
    assert.equal(requestBody(restored, { ...body, remark: 'y' }).requestKey, changed.requestKey);
    assert.notEqual(newRequestKey(), newRequestKey());
});

test('taskBasis and isOlderBasis: a later call has the higher event id', () => {
    assert.deepEqual(taskBasis(row()), { status: 'pending', followUpDate: '', latestEventId: null });
    assert.deepEqual(taskBasis(row({ call_status: 'follow_up', call_result: 'connected', customer_outcome: 'follow_up', follow_up_date: '2026-10-12', latest_event_id: '31' })),
        { status: 'follow_up', followUpDate: '2026-10-12', latestEventId: 31 });
    assert.equal(taskBasis(row({ call_status: 'no_answer', call_result: 'switched_off', latest_event_id: 5 })).status, 'switched_off');
    const none = { latestEventId: null };
    assert.equal(isOlderBasis(none, { latestEventId: 5 }), true, 'no call yet is older than any call');
    assert.equal(isOlderBasis({ latestEventId: 4 }, { latestEventId: 5 }), true);
    assert.equal(isOlderBasis({ latestEventId: 5 }, { latestEventId: 5 }), false, 'equal ids are the same state');
    assert.equal(isOlderBasis({ latestEventId: 6 }, { latestEventId: 5 }), false);
    assert.equal(isOlderBasis({ latestEventId: 6 }, none), false);
    assert.equal(isOlderBasis(none, none), false);
});

test('a stored call reads in the form\'s words', () => {
    assert.equal(callText({ call_result: 'connected', customer_outcome: 'payment_promised' }), 'Connected · Kitty payment promised');
    assert.equal(callText({ call_result: 'connected', customer_outcome: 'paid_resolved' }), 'Connected · Paid / resolved');
    assert.equal(callText({ call_result: null, customer_outcome: 'paid_resolved' }), 'Paid / resolved · no call');
    assert.equal(callText({ call_result: 'switched_off' }), 'Switched off');
    assert.equal(callText({ call_status: 'no_answer' }), null);
    assert.equal(callLabel({ call_status: 'no_answer' }), 'No answer', 'a row without the split falls back to its status');
    assert.equal(callLabel({ call_status: 'pending' }), 'Reset to not called');
    assert.equal(promiseText('payment_promised', '2026-10-10'), 'Promised to pay 10-Oct-2026');
    assert.equal(promiseText('follow_up', '2026-10-12'), 'Call back on 12-Oct-2026');
    assert.equal(promiseText('follow_up', null), null);
    assert.equal(promiseText('busy', '2026-10-12'), null);
    assert.equal(saveToast({ replayed: true }), 'This call update was already saved.');
    assert.equal(saveToast({ contact_restriction_changed: true }), 'Call saved · customer marked do not contact.');
    assert.equal(saveToast({}), 'Call result and remark saved.');
    assert.equal(staleNotice({ call_status: 'busy', call_result: 'busy', actor_name: 'Meena', created_at: '2026-10-02T04:45:00Z' }),
        'Someone else just saved a call for this account. Latest call: Busy by Meena · 02-Oct-2026 · 10:15 IST. Your note is kept.');
    assert.equal(staleNotice({}), 'Someone else just saved a call for this account. Your note is kept.');
});

/* ---------- Mobile numbers and search ---------- */

test('a mobile is grouped 5 + 5 only when it is exactly ten digits', () => {
    assert.equal(mobileText('9876543210'), '98765 43210');
    assert.equal(mobileText('919876543210'), '919876543210', 'twelve digits stay as stored');
    assert.equal(mobileText('******3210'), '******3210', 'a masked number stays as stored');
    assert.equal(mobileText('98765'), '98765');
    assert.equal(mobileText(null), '');
});

test('a search of digits loses its spaces so the number on screen finds the account', () => {
    assert.equal(searchText('98765 43210'), '9876543210');
    assert.equal(searchText('  +91 98765 43210 '), '+919876543210');
    assert.equal(searchText('011-2345 678'), '011-2345678', 'only the spaces go');
    assert.equal(searchText('  Asha Verma '), 'Asha Verma', 'a name keeps its space');
    assert.equal(searchText('A 12'), 'A 12');
    assert.equal(searchText(null), '');
    assert.equal(listParams({ ...DEFAULT_FILTERS, q: '98765 43210' }).q, '9876543210');
    assert.equal(exportParams({ ...DEFAULT_FILTERS, q: '98765 43210' }).q, '9876543210');
});

test('the Call control is a tel link, or a disabled button with one reason', () => {
    assert.deepEqual(callControl(row()), { href: 'tel:9876543210', label: 'Call 98765 43210', reason: null });
    assert.equal(callControl(row({ mobile: '+91 98765-43210' })).href, 'tel:+919876543210');
    assert.deepEqual(callControl(row({ mobile: null })), { href: null, label: 'Call', reason: 'No mobile number on this account.' });
    assert.equal(callControl(row({ mobile: 'n/a' })).reason, 'No mobile number on this account.');
    assert.deepEqual(callControl(row({ mobile: '******3210' }), { contactMasked: true }), { href: null, label: 'Call', reason: 'Number hidden for your role.' });
    assert.equal(callControl(row({ mobile: '******3210' })).href, null, 'a masked value is never dialled');
    assert.deepEqual(callControl(row(RESTRICTED)), {
        href: null, label: 'Call', reason: 'Calls are off for this customer: Asked us to stop calling. A payment at the showroom can still be recorded.',
    });
    assert.equal(callControl(row({ contact_restriction: { restriction: 'do_not_contact', restricted: true, reason: null } })).reason,
        'Calls are off for this customer: Do not contact. A payment at the showroom can still be recorded.');
});

/* ---------- Calling order ---------- */

test('queueGroupOf mirrors the server rule when a row has no queue_group', () => {
    const group = (extra) => queueGroupOf(row(extra), TODAY);
    assert.equal(group({}), 'not_called');
    assert.equal(group({ call_status: 'pending', latest_event_id: 9 }), 'not_called', 'a reset is not called again');
    assert.equal(group({ call_status: 'no_answer', latest_event_id: 9 }), 'retry');
    assert.equal(group({ call_status: 'busy', latest_event_id: 9 }), 'retry');
    assert.equal(group({ call_status: 'follow_up', follow_up_date: '2026-10-02', latest_event_id: 9 }), 'callback_due', 'due today');
    assert.equal(group({ call_status: 'payment_promised', follow_up_date: '2026-10-01', latest_event_id: 9 }), 'callback_due', 'overdue');
    assert.equal(group({ call_status: 'follow_up', follow_up_date: '2026-10-03', latest_event_id: 9 }), 'waiting');
    assert.equal(group({ call_status: 'payment_promised', follow_up_date: null, latest_event_id: 9 }), 'retry', 'a promise without a date is tried again');
    for (const status of ['paid_resolved', 'refused', 'wrong_number']) assert.equal(group({ call_status: status, latest_event_id: 9 }), 'closed');
    /* A promise carried from last month counts while this month has no call. */
    assert.equal(group({ carried_call_status: 'follow_up', carried_follow_up_date: '2026-10-01', carried_from_cycle: '2026-09' }), 'callback_due');
    assert.equal(group({ carried_call_status: 'payment_promised', carried_follow_up_date: '2026-10-20' }), 'waiting');
    assert.equal(group({ carried_follow_up_date: '2026-10-01' }), 'callback_due', 'an older mock without the carried status');
    assert.equal(group({ call_status: 'no_answer', latest_event_id: 9, carried_follow_up_date: '2026-10-01' }), 'retry', "this month's call wins");
    /* A do-not-contact customer is done, whatever the last call says. */
    assert.equal(group({ ...RESTRICTED }), 'closed');
    assert.equal(group({ ...RESTRICTED, call_status: 'follow_up', follow_up_date: '2026-10-01', latest_event_id: 9 }), 'closed');
    /* The server's group wins; an unknown one falls back to the rule. */
    assert.equal(group({ queue_group: 'waiting' }), 'waiting');
    assert.equal(group({ queue_group: 'bogus' }), 'not_called');
    for (const value of [null, undefined, {}, 'text', 5]) assert.equal(queueGroupOf(value, TODAY), 'not_called', 'never throws');
    assert.ok(QUEUE_GROUPS.includes(queueGroupOf(row())), 'today defaults to the India day');
});

test('the badge says the group in the caller\'s words', () => {
    const badge = (extra) => rowBadge(row(extra), TODAY);
    assert.deepEqual(badge({}), { label: 'Not called yet', tone: 'neutral' });
    assert.deepEqual(badge({ call_status: 'payment_promised', follow_up_date: '2026-10-01', latest_event_id: 9 }), { label: 'Promised 01-Oct · due', tone: 'warning' });
    assert.deepEqual(badge({ call_status: 'follow_up', follow_up_date: '2026-10-02', latest_event_id: 9 }), { label: 'Callback 02-Oct · due', tone: 'warning' });
    assert.deepEqual(badge({ carried_call_status: 'follow_up', carried_follow_up_date: '2026-10-01' }), { label: 'Callback 01-Oct · due', tone: 'warning' });
    assert.deepEqual(badge({ call_status: 'payment_promised', follow_up_date: '2026-10-10', latest_event_id: 9 }), { label: 'Promised 10-Oct', tone: 'info' });
    assert.deepEqual(badge({ call_status: 'follow_up', follow_up_date: '2026-10-12', latest_event_id: 9 }), { label: 'Callback 12-Oct', tone: 'info' });
    assert.deepEqual(badge({ call_status: 'no_answer', call_result: 'no_answer', latest_event_id: 9 }), { label: 'No answer', tone: 'neutral' });
    assert.deepEqual(badge({ call_status: 'busy', call_result: 'busy', latest_event_id: 9 }), { label: 'Busy', tone: 'neutral' });
    /* Switched off is stored with the register status no_answer. */
    assert.deepEqual(badge({ call_status: 'no_answer', call_result: 'switched_off', latest_event_id: 9 }), { label: 'Switched off', tone: 'neutral' });
    assert.deepEqual(badge({ call_status: 'no_answer', latest_event_id: 9 }), { label: 'No answer', tone: 'neutral' }, 'a row without the split');
    assert.deepEqual(badge({ call_status: 'payment_promised', follow_up_date: null, latest_event_id: 9 }), { label: 'Kitty payment promised · no date', tone: 'neutral' });
    assert.deepEqual(badge({ call_status: 'paid_resolved', customer_outcome: 'paid_resolved', latest_event_id: 9 }), { label: 'Paid / resolved', tone: 'success' });
    assert.deepEqual(badge({ call_status: 'refused', call_result: 'connected', customer_outcome: 'refused', latest_event_id: 9 }), { label: 'Not interested', tone: 'neutral' });
    assert.deepEqual(badge({ call_status: 'wrong_number', call_result: 'wrong_number', latest_event_id: 9 }), { label: 'Wrong number', tone: 'danger' });
    assert.deepEqual(badge({ call_status: 'refused', call_result: 'connected', customer_outcome: 'do_not_contact', latest_event_id: 9 }), { label: 'Do not contact', tone: 'danger' });
    assert.deepEqual(badge({ ...RESTRICTED }), { label: 'Do not contact', tone: 'danger' }, 'a do-not-contact customer never reads Not called yet');
    assert.deepEqual(badge({ queue_group: 'closed', ...RESTRICTED }), { label: 'Do not contact', tone: 'danger' });
    /* The server's group is used as sent. */
    assert.deepEqual(badge({ queue_group: 'retry', call_status: 'no_answer', call_result: 'switched_off', latest_event_id: 9 }), { label: 'Switched off', tone: 'neutral' });
    /* Nothing pending: no badge, unless a callback is due. */
    assert.equal(badge({ pending_installments: 0 }), null);
    assert.equal(badge({ pending_installments: null }), null);
    assert.equal(badge({ pending_installments: 0, call_status: 'paid_resolved', latest_event_id: 9 }), null);
    assert.deepEqual(badge({ pending_installments: 0, call_status: 'follow_up', follow_up_date: '2026-10-01', latest_event_id: 9 }), { label: 'Callback 01-Oct · due', tone: 'warning' });
    assert.equal(/pending/i.test(JSON.stringify([badge({}), badge({ call_status: 'no_answer', latest_event_id: 9 })])), false);
});

/* ---------- A row of the calling list ---------- */

test('the meta lines say who, which account, how much is pending and when the draw is', () => {
    const lines = rowMetaLines(row(), { today: TODAY });
    assert.deepEqual(lines, [
        { key: 'contact', text: '98765 43210 · A/C 1234 · group 12' },
        { key: 'account', text: '2 installments pending · draw 10-Oct-2026 · last paid 12-Aug-2026' },
    ]);
    assert.equal(rowMetaLines(row(), { showShowroom: true, today: TODAY })[0].text, '98765 43210 · A/C 1234 · group 12 · CHK',
        'the showroom shows only when the viewer has more than one');
    assert.equal(rowMetaLines(row({ draw_date: '2026-10-01', pending_installments: 1 }), { today: TODAY })[1].text,
        '1 installment pending · draw 01-Oct-2026 · draw date passed · last paid 12-Aug-2026');
    assert.equal(rowMetaLines(row({ draw_date: TODAY }), { today: TODAY })[1].text.includes('draw date passed'), false, 'the draw day itself has not passed');
    assert.equal(drawDatePassed(row({ draw_date: '2026-10-01', pending_installments: 0 }), TODAY), false, 'nothing pending, nothing passed');
    assert.equal(rowMetaLines(row({ mobile: null, scheme_group_id: null, draw_date: null, last_payment_date: null }), { today: TODAY })[0].text, 'No mobile · A/C 1234');
    assert.equal(rowMetaLines(row({ draw_date: null, last_payment_date: null }), { today: TODAY })[1].text, '2 installments pending');
    assert.equal(rowMetaLines(row({ pending_installments: 0 }), { today: TODAY })[1].text.startsWith('No installment pending'), true);
    assert.equal(rowMetaLines(row({ pending_installments: null }), { today: TODAY })[1].text.startsWith('Pending installments not available'), true);
    const carried = rowMetaLines(row({ carried_call_status: 'follow_up', carried_follow_up_date: '2026-10-02', carried_from_cycle: '2026-09', ...RESTRICTED }), { today: TODAY });
    assert.deepEqual(carried.slice(2), [
        { key: 'carried', text: 'Callback 02-Oct-2026 · promised in Sep 2026' },
        { key: 'restricted', text: 'Do not contact', tone: 'danger' },
    ]);
    assert.equal(rowMetaLines(row({ carried_follow_up_date: '2026-10-02' }), { today: TODAY })[2].text, 'Callback 02-Oct-2026 · promised in last month');
    /* A payment promise carried from last month is not called a callback: the
       badge reads "Promised 01-Oct · due" and the card "Promised to pay". */
    const promised = row({ carried_call_status: 'payment_promised', carried_follow_up_date: '2026-10-01', carried_from_cycle: '2026-09' });
    assert.equal(rowMetaLines(promised, { today: TODAY })[2].text, 'Promised to pay 01-Oct-2026 · from Sep 2026');
    assert.equal(rowBadge(promised, TODAY).label, 'Promised 01-Oct · due');
    assert.equal(lastCall(promised).promise, 'Promised to pay 01-Oct-2026');
    assert.equal(rowMetaLines(row({ carried_call_status: 'payment_promised', carried_follow_up_date: '2026-10-01' }), { today: TODAY })[2].text,
        'Promised to pay 01-Oct-2026 · from last month');
    assert.equal(rowMetaLines(row(), { today: TODAY }).some((line) => /undefined|null/.test(line.text)), false);
});

test('the row figure is the server\'s pending amount in full rupees', () => {
    assert.equal(rowFigure(row()), '₹10,000');
    assert.equal(rowFigure(row({ pending_amount: 2579332 })), '₹25,79,332');
    assert.equal(rowFigure(row({ pending_amount: null })), 'Not available', 'no installment amount: it cannot be calculated');
    assert.equal(rowFigure(row({ pending_amount: undefined })), 'Not available', 'an older mock without the column is never ₹0');
    assert.equal(rowFigure(row({ pending_installments: 0, pending_amount: 0 })), 'Nothing pending', 'a customer-focus row with no pending installment');
    assert.equal(customerLabel(row()), 'Asha Verma');
    assert.equal(customerLabel(row({ customer_name: null })), 'Customer 00041');
});

test('a saved call goes into the list row with its new group', () => {
    const result = {
        task: { task_id: 11, call_status: 'no_answer', call_result: 'switched_off', customer_outcome: null, remark: 'phone off',
            follow_up_date: null, latest_event_id: 77, last_called_at: '2026-10-02T04:45:00Z', last_called_by: 'Meena' },
        event: { event_id: 77 }, replayed: false,
    };
    const saved = applySavedCall(row({ queue_group: 'not_called' }), result, TODAY);
    assert.equal(saved.queue_group, 'retry');
    assert.equal(saved.latest_event_id, 77);
    assert.equal(saved.remark, 'phone off');
    assert.equal(saved.last_called_by, 'Meena');
    assert.deepEqual(rowBadge(saved, TODAY), { label: 'Switched off', tone: 'neutral' });
    assert.equal(saved.contact_restriction.restricted, false, 'the restriction is untouched unless the save changed it');
    const optedOut = applySavedCall(row({ queue_group: 'not_called' }), {
        task: { call_status: 'refused', call_result: 'connected', customer_outcome: 'do_not_contact', remark: 'asked to stop', latest_event_id: 78 },
        contact_restriction_changed: true,
    }, TODAY);
    assert.equal(optedOut.contact_restriction.restricted, true);
    assert.equal(optedOut.contact_restriction.reason, 'asked to stop');
    assert.equal(optedOut.queue_group, 'closed');
    const promised = applySavedCall(row(), { task: { call_status: 'follow_up', call_result: 'connected', customer_outcome: 'follow_up', follow_up_date: '2026-10-12', latest_event_id: 79 } }, TODAY);
    assert.equal(promised.queue_group, 'waiting');
    assert.deepEqual(rowBadge(promised, TODAY), { label: 'Callback 12-Oct', tone: 'info' });
    /* This month's call replaces the promise carried from last month: the
       server stops sending it, so the saved row drops it too and its third
       line goes with it. */
    const carried = row({ carried_call_status: 'follow_up', carried_follow_up_date: '2026-10-02', carried_remark: 'call after 6 pm', carried_from_cycle: '2026-09' });
    assert.equal(rowMetaLines(carried, { today: TODAY }).length, 3);
    const called = applySavedCall(carried, result, TODAY);
    assert.deepEqual([called.carried_call_status, called.carried_follow_up_date, called.carried_remark, called.carried_from_cycle], [null, null, null, null]);
    assert.deepEqual(rowMetaLines(called, { today: TODAY }).map((line) => line.key), ['contact', 'account'], 'no carried line beside the new badge');
    assert.deepEqual(rowBadge(called, TODAY), { label: 'Switched off', tone: 'neutral' });
    /* A reset to not called is a call entry too: the row is not called yet, not a callback again. */
    const reset = applySavedCall(carried, { task: { call_status: 'pending', call_result: null, customer_outcome: null, latest_event_id: 80 } }, TODAY);
    assert.equal(reset.queue_group, 'not_called');
    assert.equal(lastCall(called).line.startsWith('Last call: Switched off'), true);
});

/* ---------- An opened account ---------- */

test('the last call comes from the list row, with its remark and promise', () => {
    assert.equal(lastCall(row()), null, 'nothing when there is no call');
    assert.deepEqual(lastCall(row({
        call_status: 'follow_up', call_result: 'connected', customer_outcome: 'follow_up', follow_up_date: '2026-10-12',
        remark: 'call after 6 pm', latest_event_id: 31, last_called_at: '2026-10-02T04:45:00Z', last_called_by: 'Meena',
    })), {
        line: 'Last call: Connected · Callback requested · 02-Oct-2026 · 10:15 IST · Meena',
        remark: 'call after 6 pm',
        promise: 'Call back on 12-Oct-2026',
    });
    assert.equal(lastCall(row({ call_status: 'payment_promised', call_result: 'connected', customer_outcome: 'payment_promised', follow_up_date: '2026-10-10', latest_event_id: 3 })).promise,
        'Promised to pay 10-Oct-2026');
    assert.equal(lastCall(row({ call_status: 'no_answer', latest_event_id: 3 })).line, 'Last call: No answer');
    /* A payment at the showroom or a reset is an entry, not a call. */
    assert.equal(lastCall(row({ call_status: 'paid_resolved', customer_outcome: 'paid_resolved', latest_event_id: 3 })).line, 'Last entry: Paid / resolved · no call');
    assert.equal(lastCall(row({ call_status: 'pending', latest_event_id: 3 })).line, 'Last entry: Reset to not called');
    assert.deepEqual(lastCall(row({ carried_call_status: 'payment_promised', carried_follow_up_date: '2026-10-05', carried_remark: 'salary on the 5th', carried_from_cycle: '2026-09' })), {
        line: 'Promised in Sep 2026: Kitty payment promised', remark: 'salary on the 5th', promise: 'Promised to pay 05-Oct-2026',
    });
});

test('the account facts are one line each, and the RSO is left out for an RSO login', () => {
    assert.deepEqual(accountFacts(row()), [
        { key: 'pending', label: 'Pending', value: '2 × ₹5,000 = ₹10,000' },
        { key: 'paid', label: 'Installments paid', value: '5 of 8' },
        { key: 'lastPayment', label: 'Last payment', value: '12-Aug-2026' },
        { key: 'draw', label: 'Draw date', value: '10-Oct-2026 · draw 8' },
        { key: 'scheme', label: 'Scheme', value: 'YGS 8 · group 12' },
        { key: 'rso', label: 'RSO', value: 'Ravi Kumar · EMP 153' },
        { key: 'customerId', label: 'Customer ID', value: '00041' },
    ]);
    assert.equal(accountFacts(row(), { showRso: false }).some((fact) => fact.key === 'rso'), false);
    /* The call sheet's task carries no pending_amount: the product is worked out. */
    assert.equal(accountFacts(row({ pending_amount: undefined, pending_installments: 3, installment_amount: 2500 }))[0].value, '3 × ₹2,500 = ₹7,500');
    const bare = accountFacts(row({ pending_installments: null, paid_installments: null, total_installments: null, last_payment_date: null,
        draw_date: null, draw_no: null, scheme_type: null, scheme_group_id: null, rso_name: null, rso_emp_code: null, customer_id: null }));
    assert.deepEqual(bare.map((fact) => fact.value),
        ['Not available', 'Not available', 'Not available', 'Not available', 'Not available', 'No RSO on the account', 'Not available']);
    assert.equal(pendingSumText(2, null, null), '2 installments · amount not available');
    assert.equal(pendingSumText(0, 5000, 0), 'Nothing pending');
    assert.equal(customer360Path(row()), '/crm/customer/7/00041');
    assert.equal(NOT_EDITABLE_TEXT, "This account is no longer in this month's list. Refresh the list.");
});

test('other pending accounts of the customer are listed with one total', () => {
    const siblings = [
        { task_id: 12, account_number: '1300', scheme_group_id: '12', installment_amount: 2500, pending_installments: 2, pending_amount: 5000, draw_date: '2026-10-10' },
        { task_id: 13, account_number: '1400', scheme_group_id: '14', installment_amount: null, pending_installments: 1, pending_amount: null, draw_date: null },
    ];
    assert.equal(siblingLine(siblings[0]), 'A/C 1300 · group 12 · 2 × ₹2,500 = ₹5,000 · draw 10-Oct-2026');
    assert.equal(siblingLine(siblings[1]), 'A/C 1400 · group 14 · 1 installment · amount not available');
    assert.equal(siblingBlock(row(), []), null, 'no block when there are none');
    assert.equal(siblingBlock(row(), null), null);
    assert.deepEqual(siblingBlock(row(), [siblings[0]]), {
        lines: [{ key: '12', text: 'A/C 1300 · group 12 · 2 × ₹2,500 = ₹5,000 · draw 10-Oct-2026' }],
        total: 'This customer: 2 accounts · ₹15,000 pending',
        note: 'Save the call on each account.',
        action: "Show this customer's 2 accounts",
    });
    const partial = siblingBlock(row(), siblings);
    assert.equal(partial.total, 'This customer: 3 accounts · ₹15,000 pending · 2 of 3 accounts', 'a partial sum says how many accounts it covers');
    assert.equal(partial.action, "Show this customer's 3 accounts");
    assert.equal(siblingBlock(row({ pending_installments: 0, pending_amount: 0 }), [siblings[0]]).total, 'This customer: 1 account · ₹5,000 pending');
});

test('earlier calls are the customer\'s, newest first, five until Show all', () => {
    const events = Array.from({ length: 7 }, (_, index) => ({
        event_id: index + 1, account_number: index % 2 ? '1300' : '1234', call_status: 'no_answer', call_result: 'no_answer',
        created_at: `2026-10-0${index + 1}T04:45:00Z`, actor_name: 'Meena', remark: index === 6 ? 'no reply' : null, follow_up_date: null,
    }));
    const preview = callHistory(events);
    assert.equal(preview.entries.length, 5);
    assert.equal(preview.total, 7);
    assert.equal(preview.moreLabel, 'Show all 7');
    assert.equal(preview.entries[0].line, 'A/C 1234 · No answer · 07-Oct-2026 · 10:15 IST · Meena', 'each line names its account');
    assert.equal(preview.entries[0].remark, 'no reply');
    assert.deepEqual(preview.entries.map((entry) => entry.key), ['7', '6', '5', '4', '3'], 'newest first, whatever order the rows came in');
    const all = callHistory(events, true);
    assert.equal(all.entries.length, 7);
    assert.equal(all.moreLabel, null);
    assert.equal(callHistory(events.slice(0, 5)).moreLabel, null);
    assert.deepEqual(callHistory(null), { entries: [], total: 0, moreLabel: null, emptyText: 'No call has been recorded for this customer yet.' });
    const promised = callHistory([{ event_id: 9, account_number: '1234', call_status: 'follow_up', call_result: 'connected', customer_outcome: 'follow_up',
        follow_up_date: '2026-10-12', created_at: '2026-10-01T19:30:00Z', actor_name: null }]).entries[0];
    assert.equal(promised.line, 'A/C 1234 · Connected · Callback requested · 02-Oct-2026 · 01:00 IST · Team member');
    assert.equal(promised.promise, 'Call back on 12-Oct-2026');
});

test('the discard dialog names the note and what is about to happen', () => {
    assert.equal(draftSubject(['Asha Verma']), 'The call note for Asha Verma has not been saved.');
    assert.equal(draftSubject([]), 'The call note for this account has not been saved.');
    assert.equal(draftSubject(['Asha', 'Bina', 'Chitra']), 'Call notes for Asha and 2 more accounts have not been saved.');
    assert.equal(draftSubject(['Asha', 'Bina']), 'Call notes for Asha and 1 more account have not been saved.');
    assert.equal(DISCARD_CONSEQUENCE.filters(false), 'Changing the filters closes the account and discards the note.');
    assert.equal(DISCARD_CONSEQUENCE.page(true), 'Changing the page closes these accounts and discards the notes.');
    assert.equal(DISCARD_CONSEQUENCE.collapse(), 'Hiding the account discards the note.');
    assert.equal(DISCARD_CONSEQUENCE.leave(false), 'Leaving this page discards the note.');
    assert.match(DISCARD_CONSEQUENCE.refresh(false), /^Refreshing the list /);
});

/* ---------- Tabs and keyboard ---------- */

test('arrows, Home and End move one tab stop and wrap', () => {
    assert.equal(rovingIndex('ArrowRight', 0, 3), 1);
    assert.equal(rovingIndex('ArrowDown', 2, 3), 0, 'wraps forward');
    assert.equal(rovingIndex('ArrowLeft', 0, 3), 2, 'wraps back');
    assert.equal(rovingIndex('ArrowUp', 1, 3), 0);
    assert.equal(rovingIndex('Home', 2, 3), 0);
    assert.equal(rovingIndex('End', 0, 3), 2);
    assert.equal(rovingIndex('ArrowRight', -1, 3), 0, 'nothing selected: forward lands on the first');
    assert.equal(rovingIndex('ArrowLeft', -1, 3), 2, 'nothing selected: back lands on the last');
    assert.equal(rovingIndex('Enter', 0, 3), null);
    assert.equal(rovingIndex('ArrowRight', 0, 0), null);
});

test('an RSO login gets Calling list and My summary; everyone else three tabs', () => {
    assert.deepEqual(tabsFor({ role: 'admin' }).map((item) => item.label), ['Calling list', 'Showroom-wise', 'RSO-wise']);
    assert.deepEqual(tabsFor({ role: 'branch_manager' }).map((item) => item.value), ['list', 'showrooms', 'rsos']);
    assert.deepEqual(tabsFor({ role: 'user' }).map((item) => [item.value, item.label]), [['list', 'Calling list'], ['rsos', 'My summary']]);
    assert.deepEqual(tabsFor({ role: 'admin' })[1], {
        value: 'showrooms', label: 'Showroom-wise', id: 'scheme-calling-tab-showrooms', panelId: 'scheme-calling-panel-showrooms',
    });
});

/* ---------- Filters, params and links ---------- */

const OPTIONS = {
    showrooms: [
        { branch_id: 7, showroom_code: 'CHK', name: 'Chowk', coverage_state: 'covered' },
        { branch_id: 9, showroom_code: 'GBA', name: 'Gomti', coverage_state: 'missing' },
    ],
    rsos: [
        { branch_id: 7, showroom_code: 'CHK', rso_emp_code: 153, rso_name: 'Ravi Kumar' },
        { branch_id: 9, showroom_code: 'GBA', rso_emp_code: 153, rso_name: 'Ravi Kumar' },
        { branch_id: 9, showroom_code: 'GBA', rso_emp_code: 201, rso_name: 'Sunita' },
    ],
};

/* A list response's drawDates: seven draw dates, one with a single account. */
const DRAW_DATES = {
    dates: [
        { draw_date: '2026-08-20', accounts: 3 }, { draw_date: '2026-09-18', accounts: 212 }, { draw_date: '2026-10-10', accounts: 312 },
        { draw_date: '2026-10-13', accounts: 1 }, { draw_date: '2026-10-16', accounts: 40 }, { draw_date: '2026-11-05', accounts: 1234 },
        { draw_date: '2026-12-01', accounts: 7 },
    ],
    undated: 4,
};

/* Values that are not a YYYY-MM-DD date: another order or shape, a date with a
   time or a space, a month or a day that does not exist, and no string at all. */
const NOT_A_DATE = ['10-10-2026', '10-Oct-2026', '2026-10-1', '2026/10/10', '2026-10-10T00:00:00.000Z', ' 2026-10-10', '2026-10-10 ',
    '2026-13-01', '2026-00-10', '2026-02-30', '2027-02-29', 'soon', 20261010, true, null, undefined, ['2026-10-10'],
    new Date('2026-10-10T00:00:00Z')];

test('the screen always asks for the pending list in calling order; the export never sends order or page', () => {
    assert.deepEqual(DEFAULT_FILTERS, { branchId: '', rso: '', queue: '', drawDate: '', q: '', customerId: '' });
    assert.equal(Object.values(DEFAULT_FILTERS).every((value) => value === ''), true, 'every filter is a string and starts empty');
    assert.equal(Object.isFrozen(DEFAULT_FILTERS), true);
    assert.deepEqual(listParams(DEFAULT_FILTERS, 1),
        { branchId: '', rso: '', queue: '', drawDate: '', q: '', customerId: '', dueStatus: 'pending', order: 'queue', withDrawDates: 1, page: 1 });
    assert.deepEqual(listParams({ branchId: '7', rso: '153', queue: 'retry', q: ' asha ', customerId: '' }, 3),
        { branchId: '7', rso: '153', queue: 'retry', drawDate: '', q: 'asha', customerId: '', dueStatus: 'pending', order: 'queue', withDrawDates: 1, page: 3 });
    /* A customer focus lists every open account of the customer. */
    const focus = { ...DEFAULT_FILTERS, branchId: '7', customerId: '00041' };
    assert.equal(listParams(focus).dueStatus, 'all');
    assert.equal(listParams(focus).order, 'queue');
    assert.equal(listParams(focus).customerId, '00041');
    assert.equal(listParams({ ...DEFAULT_FILTERS, customerId: '00041' }).customerId, '', 'a customer without a showroom is not sent');
    assert.equal(listParams({ ...DEFAULT_FILTERS, customerId: '00041' }).dueStatus, 'pending');
    assert.equal(listParams({ ...DEFAULT_FILTERS, queue: 'bogus' }).queue, '', 'an unknown call status is not sent');
    const exported = exportParams({ branchId: '7', rso: 'unassigned', queue: 'callback_due', q: '98765 43210', customerId: '' });
    assert.deepEqual(exported, { branchId: '7', rso: 'unassigned', queue: 'callback_due', drawDate: '', q: '9876543210', customerId: '', dueStatus: 'pending' });
    for (const params of [listParams(focus, 2), exported, exportParams(focus)]) {
        assert.equal('cycleMonth' in params, false, 'the page never sends cycleMonth');
        assert.equal('callStatus' in params || 'callbackStatus' in params, false);
    }
    assert.equal('order' in exportParams(focus) || 'page' in exportParams(focus), false);
    assert.equal(exportParams(focus).dueStatus, 'all');
});

test('a draw date narrows the screen and the export alike; only the screen asks for the draw dates', () => {
    const filters = { ...DEFAULT_FILTERS, branchId: '7', queue: 'retry', drawDate: '2026-10-10' };
    assert.deepEqual(listParams(filters, 2),
        { branchId: '7', rso: '', queue: 'retry', drawDate: '2026-10-10', q: '', customerId: '', dueStatus: 'pending', order: 'queue', withDrawDates: 1, page: 2 });
    assert.deepEqual(exportParams(filters),
        { branchId: '7', rso: '', queue: 'retry', drawDate: '2026-10-10', q: '', customerId: '', dueStatus: 'pending' });
    assert.equal(listParams(DEFAULT_FILTERS).withDrawDates, 1, 'the calendar is marked before a date is chosen');
    /* The export walks every page, so it never asks for the draw dates. */
    for (const value of [filters, DEFAULT_FILTERS, { ...DEFAULT_FILTERS, branchId: '7', customerId: '00041', drawDate: '2026-10-10' }]) {
        assert.equal('withDrawDates' in exportParams(value), false);
    }
    /* A draw date that has passed is a date like any other, and a customer focus keeps it. */
    assert.equal(listParams({ ...DEFAULT_FILTERS, drawDate: '2026-09-18' }).drawDate, '2026-09-18');
    assert.equal(listParams({ ...DEFAULT_FILTERS, drawDate: '2028-02-29' }).drawDate, '2028-02-29', 'a leap day exists');
    const focus = listParams({ ...DEFAULT_FILTERS, branchId: '7', customerId: '00041', drawDate: '2026-10-10' });
    assert.deepEqual([focus.customerId, focus.dueStatus, focus.drawDate], ['00041', 'all', '2026-10-10']);
    assert.equal(hasFilters({ ...DEFAULT_FILTERS, drawDate: '2026-10-10' }), true);
    /* Anything that is not a YYYY-MM-DD date is never sent and is no filter. */
    for (const value of NOT_A_DATE) {
        const bad = { ...DEFAULT_FILTERS, drawDate: value };
        assert.equal(listParams(bad).drawDate, '', `${inspect(value)} is not sent by the screen`);
        assert.equal(exportParams(bad).drawDate, '', `${inspect(value)} is not sent by the export`);
        assert.equal(hasFilters(bad), false, `${inspect(value)} narrows nothing`);
    }
    assert.equal(hasFilters({ ...DEFAULT_FILTERS, queue: 'retry', drawDate: 'soon' }), true, 'the other filters still count');
});

test('links keep working: customer focus, ?dueStatus=pending and the callback links', () => {
    assert.deepEqual(initialFilters('', null), DEFAULT_FILTERS);
    assert.deepEqual(initialFilters('?dueStatus=pending', null), DEFAULT_FILTERS, 'the default list');
    assert.deepEqual(initialFilters(new URLSearchParams('dueStatus=overdue&callStatus=busy&cycleMonth=2026-09&branchId=7'), undefined), DEFAULT_FILTERS,
        'any other or unknown value is ignored without an error');
    assert.equal(initialFilters('?callbackStatus=due_today', null).queue, 'callback_due');
    assert.equal(initialFilters('callbackStatus=overdue', null).queue, 'callback_due');
    assert.equal(initialFilters('?callbackStatus=tomorrow', null).queue, '');
    const state = { customerFocus: { customerId: '00041', branchId: 7 } };
    assert.deepEqual(initialFilters('', state), { branchId: '7', rso: '', queue: '', drawDate: '', q: '', customerId: '00041' });
    assert.equal(initialFilters('', { customerFocus: { customerId: '00041', branchId: 7, callbackStatus: 'overdue' } }).queue, 'callback_due');
    /* No link opens the page on a draw date: it is chosen on the page. */
    assert.deepEqual(initialFilters('?drawDate=2026-10-10', null), DEFAULT_FILTERS);
    assert.equal(initialFilters('', { customerFocus: { customerId: '00041', branchId: 7, drawDate: '2026-10-10' } }).drawDate, '');
    assert.deepEqual(customerFocusOf(state), { customerId: '00041', branchId: '7' });
    assert.equal(customerFocusOf({ customerFocus: { customerId: '00041' } }), null, 'a focus needs its showroom');
    assert.equal(customerFocusOf({ customerFocus: { customerId: '', branchId: 7 } }), null);
    assert.equal(customerFocusOf({ customerFocus: { customerId: '00041', branchId: 'abc' } }), null);
    assert.equal(customerFocusOf(null), null);
    assert.deepEqual(initialFilters('', { customerFocus: { customerId: '00041' } }), DEFAULT_FILTERS);
});

test('a customer focus is customer and showroom together', () => {
    const focus = { branchId: '7', rso: '153', queue: 'retry', q: 'asha', customerId: '00041' };
    assert.equal(isCustomerFocus(focus), true);
    assert.equal(isCustomerFocus({ ...focus, branchId: '' }), false);
    assert.deepEqual(clearFocus(focus), { branchId: '', rso: '', queue: 'retry', q: 'asha', customerId: '' });
    assert.deepEqual(withShowroom(focus, 9), { branchId: '9', rso: '', queue: 'retry', q: 'asha', customerId: '' }, 'changing the showroom leaves the focus');
    assert.deepEqual(drillFilters({ branchId: 9, rso: 201 }), { branchId: '9', rso: '201', queue: '', drawDate: '', q: '', customerId: '' });
    assert.equal(hasFilters(DEFAULT_FILTERS), false);
    assert.equal(hasFilters({ ...DEFAULT_FILTERS, q: '   ' }), false);
    assert.equal(hasFilters({ ...DEFAULT_FILTERS, queue: 'retry' }), true);
    assert.equal(hasFilters({ ...DEFAULT_FILTERS, customerId: '00041' }), false, 'a customer without a showroom filters nothing');
    /* Leaving the focus and changing the showroom keep the draw date; a drill-down starts without one. */
    const dated = { ...focus, drawDate: '2026-10-10' };
    assert.deepEqual(clearFocus(dated), { branchId: '', rso: '', queue: 'retry', drawDate: '2026-10-10', q: 'asha', customerId: '' });
    assert.deepEqual(withShowroom(dated, 9), { branchId: '9', rso: '', queue: 'retry', drawDate: '2026-10-10', q: 'asha', customerId: '' });
    assert.equal(drillFilters({ branchId: 9 }).drawDate, '');
});

test('a draw date is one of the filters the page compares, so Clear all removes it', () => {
    /* sameFilters is what the page compares with: two sets of filters are the
       same when every key of DEFAULT_FILTERS matches. A change to the same
       filters is not applied, and another page of the same filters keeps the
       list on screen. */
    const dated = { ...DEFAULT_FILTERS, drawDate: '2026-10-10' };
    /* Clear all, and Clear filters in the empty state, apply a copy of DEFAULT_FILTERS. */
    const cleared = { ...DEFAULT_FILTERS };
    assert.equal(sameFilters(cleared, dated), false, 'a list narrowed only by its draw date is cleared');
    assert.equal(sameFilters(cleared, DEFAULT_FILTERS), true);
    assert.equal(sameFilters(cleared, { ...DEFAULT_FILTERS, drawDate: undefined }), true, 'no draw date is the empty string');
    assert.equal(cleared.drawDate, '');
    assert.equal(hasFilters(cleared), false);
    assert.deepEqual(filterChips(cleared, { options: OPTIONS }), []);
    assert.equal(listParams(cleared).drawDate, '');
    /* Another draw date is a change of filters: it asks before it discards a call note. */
    assert.equal(sameFilters({ ...dated, drawDate: '2026-10-13' }, dated), false);
    assert.equal(sameFilters({ ...dated }, dated), true);
    /* The request parameters are compared the same way: the list of one draw
       date never stays on screen under another, and its own pages do. */
    assert.equal(sameFilters(listParams(dated, 1), listParams(dated, 2)), true);
    assert.equal(sameFilters(listParams(dated), listParams({ ...dated, drawDate: '2026-10-13' })), false);
    assert.equal(sameFilters(listParams(dated), listParams(cleared)), false);
});

test('the selects have an empty default and name a drilled value that is not in the options', () => {
    assert.equal(hasManyShowrooms(OPTIONS), true);
    assert.equal(hasManyShowrooms({ showrooms: [OPTIONS.showrooms[0]] }), false);
    assert.equal(hasManyShowrooms(undefined), false);
    assert.deepEqual(showroomOptions(OPTIONS, DEFAULT_FILTERS), [
        { value: '', label: 'All showrooms' }, { value: '7', label: 'CHK · Chowk' }, { value: '9', label: 'GBA · Gomti' },
    ]);
    assert.deepEqual(rsoOptions(OPTIONS, DEFAULT_FILTERS), [
        { value: '', label: 'All RSOs' }, { value: '153', label: 'Ravi Kumar · EMP 153' }, { value: '201', label: 'Sunita · EMP 201' },
        { value: 'unassigned', label: 'No RSO on the account' },
    ], 'one option per RSO across showrooms');
    assert.deepEqual(rsoOptions(OPTIONS, { ...DEFAULT_FILTERS, branchId: '7' }).map((item) => item.value), ['', '153', 'unassigned']);
    assert.deepEqual(callStatusOptions(DEFAULT_FILTERS).map((item) => item.label),
        ['All call statuses', 'Callbacks due', 'Not called yet', 'Try again', 'Call on a later date', 'Done for this month']);
    assert.equal(callStatusOptions({ ...DEFAULT_FILTERS, branchId: '7', customerId: '00041' })[0].label, 'All accounts of this customer');
    for (const list of [showroomOptions(OPTIONS, DEFAULT_FILTERS), rsoOptions(OPTIONS, DEFAULT_FILTERS), callStatusOptions(DEFAULT_FILTERS)]) {
        assert.equal(list[0].value, '');
        assert.equal(list.every((item) => typeof item.value === 'string'), true, 'SelectField matches by strict equality');
    }
    /* A drill-down from a summary row: the value is added with its name. */
    const summary = {
        showrooms: [{ branch_id: 12, showroom_code: 'MC3', name: 'Mall' }],
        rsos: [{ branch_id: 12, showroom_code: 'MC3', rso_emp_code: 310, rso_name: 'Kiran', unassigned: false }],
    };
    const drilled = drillFilters({ branchId: 12, rso: 310 });
    assert.deepEqual(showroomOptions(OPTIONS, drilled, summary).at(-1), { value: '12', label: 'MC3 · Mall' });
    assert.deepEqual(rsoOptions(OPTIONS, drilled, summary).at(-1), { value: '310', label: 'Kiran · EMP 310' });
    assert.deepEqual(showroomOptions(OPTIONS, drilled).at(-1), { value: '12', label: 'Showroom 12' }, 'without the summary it is still named');
    assert.deepEqual(rsoOptions(OPTIONS, drilled).at(-1), { value: '310', label: 'EMP 310' });
    assert.equal(rsoOptions(OPTIONS, { ...DEFAULT_FILTERS, rso: 'unassigned' }).filter((item) => item.value === 'unassigned').length, 1);
});

test('the Draw date calendar marks each date that has accounts with its count', () => {
    assert.equal(DRAW_DATE_ALL, 'All draw dates');
    assert.equal(DRAW_DATE_MARKS_LABEL, 'Marked dates have accounts in this list.');
    assert.deepEqual(drawDateMarks(DRAW_DATES), {
        '2026-08-20': '3 accounts', '2026-09-18': '212 accounts', '2026-10-10': '312 accounts', '2026-10-13': '1 account',
        '2026-10-16': '40 accounts', '2026-11-05': '1,234 accounts', '2026-12-01': '7 accounts',
    });
    assert.equal(drawDateMarks(DRAW_DATES)['2026-10-13'], '1 account', 'one account is singular');
    assert.equal('undated' in drawDateMarks(DRAW_DATES), false, 'accounts with no draw date have no day to mark');
    /* Not asked for, or the figures are not known: no day is marked. */
    assert.deepEqual(drawDateMarks(null), {});
    assert.deepEqual(drawDateMarks(undefined), {});
    assert.deepEqual(drawDateMarks(), {});
    for (const value of [{}, { dates: null, undated: 4 }, { dates: [], undated: 0 }, { dates: 'none' }, 'text', 5]) assert.deepEqual(drawDateMarks(value), {});
    /* A mark needs a real date and a count above zero: a count that is missing
       never reads "0 accounts", and only the calendar day of a date is read. */
    const odd = drawDateMarks({ dates: [
        { draw_date: '2026-10-10', accounts: null }, { draw_date: '2026-10-11' }, { draw_date: '2026-10-12', accounts: 0 },
        { draw_date: '2026-10-14', accounts: '' }, { draw_date: null, accounts: 4 }, { draw_date: '2026-02-30', accounts: 2 },
        { draw_date: 'soon', accounts: 2 }, null, { draw_date: '2026-10-13T00:00:00.000Z', accounts: '2' },
    ] });
    assert.deepEqual(odd, { '2026-10-13': '2 accounts' });
    assert.equal(Object.keys(drawDateMarks(DRAW_DATES)).every((key) => /^\d{4}-\d{2}-\d{2}$/.test(key)), true, 'the keys are the days the calendar draws');
});

test('the calendar opens on the next draw date, else on the last one', () => {
    /* A date on or after today exists: the first of them. */
    assert.equal(drawDateOpenTo(DRAW_DATES, TODAY), '2026-10-10');
    assert.equal(drawDateOpenTo(DRAW_DATES, '2026-10-11'), '2026-10-13');
    assert.equal(drawDateOpenTo(DRAW_DATES, '2026-07-01'), '2026-08-20');
    /* Today itself is a draw date: it has not passed. */
    assert.equal(drawDateOpenTo(DRAW_DATES, '2026-10-10'), '2026-10-10');
    assert.equal(drawDateOpenTo(DRAW_DATES, '2026-12-01'), '2026-12-01');
    /* Only past dates: the latest of them. */
    assert.equal(drawDateOpenTo(DRAW_DATES, '2026-12-02'), '2026-12-01');
    assert.equal(drawDateOpenTo({ dates: [{ draw_date: '2026-09-18', accounts: 212 }] }, TODAY), '2026-09-18');
    /* None: the calendar keeps its own month. */
    for (const value of [null, undefined, {}, { dates: [], undated: 4 }, { dates: [{ draw_date: '2026-10-10', accounts: 0 }] }]) {
        assert.equal(drawDateOpenTo(value, TODAY), null);
    }
    /* The order the dates arrive in does not matter. */
    const shuffled = { dates: [DRAW_DATES.dates[5], DRAW_DATES.dates[0], DRAW_DATES.dates[3], DRAW_DATES.dates[2]] };
    assert.equal(drawDateOpenTo(shuffled, TODAY), '2026-10-10');
    assert.equal(drawDateOpenTo(shuffled, '2027-01-01'), '2026-11-05');
    /* Today defaults to the India day. */
    assert.equal(drawDateOpenTo({ dates: [{ draw_date: '2000-01-01', accounts: 1 }, { draw_date: '2999-01-01', accounts: 1 }] }), '2999-01-01');
    assert.equal(drawDateOpenTo({ dates: [{ draw_date: '2000-01-01', accounts: 1 }] }), '2000-01-01');
});

test('the nearest draw dates are counted in days, the later one first on a tie', () => {
    /* From 12-Oct: 13-Oct is 1 day, 10-Oct 2, 16-Oct 4, 05-Nov and 18-Sep 24 each, 01-Dec 50, 20-Aug 53. */
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-10-12'), ['2026-09-18', '2026-10-10', '2026-10-13', '2026-10-16', '2026-11-05'],
        'five by default, earliest first');
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-10-12', 7), DRAW_DATES.dates.map((item) => item.draw_date), 'every date when the limit allows');
    assert.equal(nearestDrawDates(DRAW_DATES, '2026-10-12', 20).length, 7, 'never more than there are');
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-10-12', 3), ['2026-10-10', '2026-10-13', '2026-10-16']);
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-10-12', 1), ['2026-10-13']);
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-10-12', 0), []);
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-10-12', -2), [], 'a limit below zero is none, not all but two');
    /* 18-Sep and 05-Nov are both 24 days away: the limit keeps the later one. */
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-10-12', 4), ['2026-10-10', '2026-10-13', '2026-10-16', '2026-11-05']);
    const pair = { dates: [{ draw_date: '2026-10-07', accounts: 5 }, { draw_date: '2026-10-13', accounts: 5 }] };
    assert.deepEqual(nearestDrawDates(pair, '2026-10-10', 1), ['2026-10-13']);
    assert.deepEqual(nearestDrawDates(pair, '2026-10-10'), ['2026-10-07', '2026-10-13'], 'both, earliest first');
    /* Days, not the look of the text: 27-Feb is 2 days from 01-Mar, 04-Mar is 3; 01-Jan is 1 day from 31-Dec. */
    assert.deepEqual(nearestDrawDates({ dates: [{ draw_date: '2026-02-27', accounts: 1 }, { draw_date: '2026-03-04', accounts: 1 }] }, '2026-03-01', 1), ['2026-02-27']);
    assert.deepEqual(nearestDrawDates({ dates: [{ draw_date: '2026-12-20', accounts: 1 }, { draw_date: '2027-01-01', accounts: 1 }] }, '2026-12-31', 1), ['2027-01-01']);
    /* The date itself is not one of its nearest dates. */
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-10-10', 2), ['2026-10-13', '2026-10-16']);
    assert.deepEqual(nearestDrawDates({ dates: [{ draw_date: '2026-10-10', accounts: 312 }] }, '2026-10-10'), []);
    /* All before, all after, an unsorted list. */
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2027-03-01', 2), ['2026-11-05', '2026-12-01']);
    assert.deepEqual(nearestDrawDates(DRAW_DATES, '2026-01-01', 2), ['2026-08-20', '2026-09-18']);
    assert.deepEqual(nearestDrawDates({ dates: [...DRAW_DATES.dates].reverse() }, '2026-10-12', 3), ['2026-10-10', '2026-10-13', '2026-10-16']);
    /* No draw dates, or no date to measure from: none. */
    for (const value of [null, undefined, {}, { dates: [], undated: 0 }]) assert.deepEqual(nearestDrawDates(value, '2026-10-12'), []);
    for (const value of NOT_A_DATE) assert.deepEqual(nearestDrawDates(DRAW_DATES, value), [], `nothing is near ${inspect(value)}`);
    assert.equal(DRAW_DATES.dates[0].draw_date, '2026-08-20', 'the response is not changed');
});

test('the applied filters show as chips; a customer focus is one chip', () => {
    assert.deepEqual(filterChips(DEFAULT_FILTERS, { options: OPTIONS }), []);
    const filters = { branchId: '9', rso: '201', queue: 'retry', drawDate: '2026-10-10', q: ' asha ', customerId: '' };
    const chips = filterChips(filters, { options: OPTIONS });
    assert.deepEqual(chips.map((item) => [item.key, item.label]), [
        ['branchId', 'Showroom: GBA · Gomti'], ['rso', 'RSO: Sunita · EMP 201'], ['queue', 'Call status: Try again'],
        ['drawDate', 'Draw date: 10-Oct-2026'], ['q', 'Search: asha'],
    ]);
    assert.equal(chips[0].removeLabel, 'Remove Showroom: GBA · Gomti filter');
    assert.deepEqual(chips[0].next, { ...filters, branchId: '', rso: '' }, 'removing the showroom removes its RSO');
    assert.deepEqual(chips[1].next, { ...filters, rso: '' });
    assert.deepEqual(chips[2].next, { ...filters, queue: '' });
    assert.deepEqual(chips[3].next, { ...filters, drawDate: '' }, 'removing the draw date leaves the other filters');
    assert.equal(chips[3].removeLabel, 'Remove Draw date: 10-Oct-2026 filter');
    assert.deepEqual(chips[4].next, { ...filters, q: '' });
    assert.deepEqual(chips.filter((item) => item.key !== 'drawDate').map((item) => item.next.drawDate), Array(4).fill('2026-10-10'),
        'removing another chip keeps the draw date');
    /* The draw date alone is one chip, printed as stored; removing it clears the list's filters. */
    const dated = filterChips({ ...DEFAULT_FILTERS, drawDate: '2026-09-18' }, { options: OPTIONS });
    assert.deepEqual(dated.map((item) => [item.key, item.label]), [['drawDate', 'Draw date: 18-Sep-2026']]);
    assert.deepEqual(dated[0].next, DEFAULT_FILTERS);
    for (const value of NOT_A_DATE) {
        assert.deepEqual(filterChips({ ...DEFAULT_FILTERS, drawDate: value }, { options: OPTIONS }), [], `${inspect(value)} makes no chip`);
    }
    const focus = { ...DEFAULT_FILTERS, branchId: '7', customerId: '00041' };
    const focusChips = filterChips(focus, { options: OPTIONS, rows: [row()] });
    assert.deepEqual(focusChips.map((item) => item.label), ['Customer 00041 · CHK']);
    assert.deepEqual(focusChips[0].next, DEFAULT_FILTERS, 'removing it clears customer and showroom together');
    /* Under a customer focus the draw date is the second chip, and each chip leaves the other. */
    const datedFocus = filterChips({ ...focus, drawDate: '2026-10-13' }, { options: OPTIONS, rows: [row()] });
    assert.deepEqual(datedFocus.map((item) => [item.key, item.label]), [['customer', 'Customer 00041 · CHK'], ['drawDate', 'Draw date: 13-Oct-2026']]);
    assert.deepEqual(datedFocus[0].next, { ...DEFAULT_FILTERS, drawDate: '2026-10-13' });
    assert.deepEqual(datedFocus[1].next, focus);
    assert.equal(filterChips(focus, { options: OPTIONS, rows: [] })[0].label, 'Customer 00041 · CHK', 'the code comes from the options when no row is loaded');
    assert.equal(filterChips(focus, {})[0].label, 'Customer 00041', 'never undefined');
    assert.equal(focusBannerText(focus, [row()], OPTIONS),
        'Showing every open account of customer 00041 at CHK, including accounts with nothing pending.');
    assert.equal(focusBannerText(focus, [], {}),
        'Showing every open account of customer 00041 at this showroom, including accounts with nothing pending.');
    assert.equal(filterChips({ ...DEFAULT_FILTERS, rso: 'unassigned' }, { options: OPTIONS })[0].label, 'RSO: No RSO on the account');
});

/* ---------- Tiles, banners, empty state ---------- */

const LIST = {
    total: 120, cycleMonth: '2026-10',
    pending: { accounts: 120, customers: 96, installments: 150, amount: 2579332, amount_accounts: 120 },
    queue: { callback_due: 4, not_called: 80, retry: 12, waiting: 9, closed: 15 },
    register: { built: true }, scope: { kind: 'showrooms', rso_emp_code: null, resolved: true },
    coverage: { complete: true, coveredShowrooms: 2, eligibleShowrooms: 2, missingShowrooms: [] },
    sync: { status: 'success', finished_at: '2026-10-02T05:20:00Z', last_good_at: '2026-10-02T05:20:00Z' },
};

test('the four tiles: pending accounts, pending amount, not called yet, callbacks due', () => {
    assert.deepEqual(listTiles(LIST), [
        { key: 'accounts', label: 'Pending accounts', value: '120', caption: '96 customers', missing: null },
        { key: 'amount', label: 'Pending amount', value: '₹25.79 L', caption: '₹25,79,332 · calculated', missing: null },
        { key: 'notCalled', label: 'Not called yet', value: '80', caption: '12 to try again', missing: null },
        { key: 'callbacks', label: 'Callbacks due', value: '4', caption: '9 to call on a later date', missing: null },
    ]);
    const partial = listTiles({ ...LIST, pending: { ...LIST.pending, amount_accounts: 118 } });
    assert.equal(partial[1].caption, '₹25,79,332 · calculated · 118 of 120 accounts', 'a partial sum says how many accounts it covers');
    /* A real zero is a zero. */
    const zero = listTiles({ ...LIST, pending: { accounts: 0, customers: 0, installments: 0, amount: 0, amount_accounts: 0 }, queue: { callback_due: 0, not_called: 0, retry: 0, waiting: 0, closed: 0 } });
    assert.deepEqual(zero.map((tile) => tile.value), ['0', '₹0', '0', '0']);
    assert.equal(zero[0].caption, '0 customers');
    assert.equal(listTiles({ ...LIST, pending: { ...LIST.pending, customers: 1 } })[0].caption, '1 customer');
});

test('a tile never shows a made-up 0: Loading, No data or Not available', () => {
    assert.deepEqual(listTiles(undefined, { loading: true }).map((tile) => [tile.value, tile.caption, tile.missing]), Array(4).fill([null, null, 'Loading']));
    assert.deepEqual(listTiles(null).map((tile) => tile.missing), Array(4).fill('No data'));
    assert.deepEqual(listTiles({ ...LIST, pending: null, queue: null }).map((tile) => tile.missing), Array(4).fill('No data'));
    assert.deepEqual(listTiles({ ...LIST, scope: { kind: 'own', rso_emp_code: null, resolved: false }, pending: null, queue: null }).map((tile) => tile.missing),
        Array(4).fill('Not available'));
    /* An older response without the new keys. */
    assert.deepEqual(listTiles({ total: 3, kpis: { total: 3 } }).map((tile) => tile.missing), Array(4).fill('No data'));
    /* Accounts are pending but none has an installment amount. */
    const noAmount = listTiles({ ...LIST, pending: { accounts: 5, customers: 5, installments: 6, amount: null, amount_accounts: 0 } });
    assert.equal(noAmount[1].missing, 'Not available');
    assert.equal(noAmount[1].value, null);
    assert.equal(noAmount[0].value, '5');
    /* Previous data stays on screen during a refetch. */
    assert.equal(listTiles(LIST, { loading: true })[0].value, '120');
});

test('the banners use plain words, at most one each', () => {
    assert.deepEqual(listBanners(LIST), []);
    assert.deepEqual(listBanners({ ...LIST, sync: { status: 'failed' } }), [
        { key: 'sync', tone: 'warning', text: 'New data from the showroom software has not come in. This is the last saved list.' },
    ]);
    assert.equal(listBanners({ ...LIST, sync: { status: 'error' } })[0].key, 'sync');
    assert.equal(listBanners({ ...LIST, sync: { status: 'running' } }).length, 0, 'a refresh in progress is not announced');
    const coverage = { complete: false, coveredShowrooms: 0, eligibleShowrooms: 2, missingShowrooms: [{ id: 9, code: 'GBA' }, { id: 12, code: 'MC3' }] };
    /* A showroom the last refresh did not bring keeps its last-known accounts
       in the list (and on Showroom-wise, marked "Last refresh"), so the
       banner never says they are absent. */
    assert.equal(listBanners({ ...LIST, coverage })[0].text,
        'The last refresh had no scheme data for GBA, MC3. Their accounts here may be missing or out of date.');
    assert.equal(listBanners({ ...LIST, coverage: { ...coverage, missingShowrooms: [{ id: 9, code: 'GBA' }] } })[0].text,
        'The last refresh had no scheme data for GBA. Its accounts here may be missing or out of date.');
    assert.equal(listBanners({ ...LIST, coverage: { ...coverage, missingShowrooms: [] } })[0].text,
        'The last refresh had no scheme data for one or more showrooms. Their accounts here may be missing or out of date.');
    assert.equal(/not in this list/.test(JSON.stringify(listBanners({ ...LIST, coverage }))), false);
    assert.equal(listBanners({ ...LIST, register: { built: false } })[0].text, "This month's list is being prepared.");
    const own = listBanners({ ...LIST, scope: { kind: 'own', rso_emp_code: null, resolved: false } });
    assert.deepEqual(own, [{ key: 'scope', tone: 'warning', text: 'Your login has no employee code, so your Kitty accounts cannot be identified. Ask your manager to add it.' }]);
    assert.equal(own[0].text, NO_EMPLOYEE_CODE_TEXT);
    assert.deepEqual(listBanners(undefined), []);
});

test('the empty state never claims nothing is pending when it cannot know', () => {
    const empty = { ...LIST, total: 0 };
    assert.deepEqual(listEmpty(empty, DEFAULT_FILTERS), {
        title: 'No accounts to call', body: 'No open account has a pending installment right now.', action: null, actionLabel: null,
    });
    assert.deepEqual(listEmpty(empty, { ...DEFAULT_FILTERS, queue: 'retry' }), {
        title: 'No accounts to call', body: 'No pending account matches these filters.', action: 'clear', actionLabel: 'Clear filters',
    });
    assert.deepEqual(listEmpty(empty, { ...DEFAULT_FILTERS, branchId: '7', customerId: '00041' }), {
        title: 'No accounts to call', body: 'This customer has no open scheme account this month.', action: 'showAll', actionLabel: 'Show all pending accounts',
    });
    /* A list that is being prepared has its banner and nothing else: no
       "No accounts to call" title over the same sentence, with or without filters. */
    const notBuilt = { ...empty, register: { built: false } };
    assert.equal(listBanners(notBuilt)[0].text, "This month's list is being prepared.");
    assert.equal(listEmpty(notBuilt, DEFAULT_FILTERS), null);
    assert.equal(listEmpty(notBuilt, { ...DEFAULT_FILTERS, queue: 'retry' }), null);
    assert.equal(listEmpty(notBuilt, { ...DEFAULT_FILTERS, branchId: '7', customerId: '00041' }), null);
    const uncovered = listEmpty({ ...empty, coverage: { complete: false, missingShowrooms: [{ code: 'GBA' }] } }, DEFAULT_FILTERS);
    assert.equal(uncovered.body, 'No pending account in the showrooms that have sent data.');
    assert.equal(/No open account has a pending installment/.test(uncovered.body), false);
    assert.equal(listEmpty({ ...empty, scope: { kind: 'own', rso_emp_code: null, resolved: false } }, DEFAULT_FILTERS), null,
        'a login without an employee code gets its banner, not an empty state');
});

test('an empty draw date says so, and names the nearest draw dates that have accounts', () => {
    const CLEAR = { action: 'clear', actionLabel: 'Clear filters' };
    const empty = { ...LIST, total: 0, drawDate: '2026-10-12', drawDates: DRAW_DATES };
    const dated = { ...DEFAULT_FILTERS, drawDate: '2026-10-12' };
    /* The draw date alone: the body names it, then at most five dates around it. */
    assert.deepEqual(listEmpty(empty, dated), {
        title: 'No accounts to call',
        body: 'No pending account has its draw on 12-Oct-2026. Nearest draw dates: 18-Sep-2026, 10-Oct-2026, 13-Oct-2026, 16-Oct-2026, 05-Nov-2026.',
        ...CLEAR,
    });
    /* Two draw dates, one on each side of the chosen date; a date before both reads the same way. */
    const two = { dates: [{ draw_date: '2026-09-18', accounts: 212 }, { draw_date: '2026-10-13', accounts: 96 }], undated: 0 };
    assert.deepEqual(listEmpty({ ...empty, drawDates: two }, { ...DEFAULT_FILTERS, drawDate: '2026-10-10' }), {
        title: 'No accounts to call',
        body: 'No pending account has its draw on 10-Oct-2026. Nearest draw dates: 18-Sep-2026, 13-Oct-2026.',
        ...CLEAR,
    });
    assert.equal(listEmpty({ ...empty, drawDates: two }, { ...DEFAULT_FILTERS, drawDate: '2026-09-01' }).body,
        'No pending account has its draw on 01-Sep-2026. Nearest draw dates: 18-Sep-2026, 13-Oct-2026.');
    /* No hint when the response names no draw date, or has no drawDates at all. */
    const bare = { title: 'No accounts to call', body: 'No pending account has its draw on 12-Oct-2026.', ...CLEAR };
    assert.deepEqual(listEmpty({ ...empty, drawDates: { dates: [], undated: 4 } }, dated), bare);
    assert.deepEqual(listEmpty({ ...empty, drawDates: null }, dated), bare);
    assert.deepEqual(listEmpty({ ...LIST, total: 0 }, dated), bare, 'an older response without drawDates');
    assert.deepEqual(listEmpty({ ...empty, drawDates: { dates: [{ draw_date: '2026-10-13', accounts: null }], undated: 0 } }, dated), bare,
        'a date without a count is not named');
    /* With other filters the body is the filters' sentence, with the same hint and the same button. */
    for (const other of [{ queue: 'retry' }, { branchId: '7' }, { rso: '153' }, { q: 'asha' }]) {
        assert.deepEqual(listEmpty(empty, { ...dated, ...other }), {
            title: 'No accounts to call',
            body: 'No pending account matches these filters. Nearest draw dates: 18-Sep-2026, 10-Oct-2026, 13-Oct-2026, 16-Oct-2026, 05-Nov-2026.',
            ...CLEAR,
        }, JSON.stringify(other));
    }
    assert.deepEqual(listEmpty({ ...empty, drawDates: null }, { ...dated, queue: 'retry' }),
        { title: 'No accounts to call', body: 'No pending account matches these filters.', ...CLEAR });
    /* The draw dates are counted without the Call status, so the chosen date
       can be among them. The list is then empty because of the Call status:
       no other date is offered in its place, and the chosen date is never
       named as its own nearest date. */
    const chosen = { ...DEFAULT_FILTERS, queue: 'callback_due', drawDate: '2026-10-10' };
    assert.equal(listEmpty(empty, chosen).body, 'No pending account matches these filters.',
        'the chosen date has accounts of its own: no hint');
    assert.equal(listEmpty({ ...empty, drawDates: { dates: [{ draw_date: '2026-10-10', accounts: 312 }], undated: 0 } }, chosen).body,
        'No pending account matches these filters.', 'no other draw date: no hint');
    assert.equal(listEmpty(empty, { ...chosen, drawDate: '2026-10-12' }).body,
        'No pending account matches these filters. Nearest draw dates: 18-Sep-2026, 10-Oct-2026, 13-Oct-2026, 16-Oct-2026, 05-Nov-2026.',
        'a date with no account of its own still names the nearest');
    /* Under a customer focus a draw date is one of the filters: the same sentence and the same button. */
    const focus = { ...DEFAULT_FILTERS, branchId: '7', customerId: '00041' };
    assert.deepEqual(listEmpty({ ...empty, drawDates: two }, { ...focus, drawDate: '2026-10-10' }), {
        title: 'No accounts to call', body: 'No pending account matches these filters. Nearest draw dates: 18-Sep-2026, 13-Oct-2026.', ...CLEAR,
    });
    assert.deepEqual(listEmpty({ ...empty, drawDates: null }, { ...focus, drawDate: '2026-10-10' }),
        { title: 'No accounts to call', body: 'No pending account matches these filters.', ...CLEAR });
    /* Without a draw date nothing changes: the focus keeps its own words and
       button, and no body gains the hint. */
    assert.deepEqual(listEmpty(empty, focus), {
        title: 'No accounts to call', body: 'This customer has no open scheme account this month.', action: 'showAll', actionLabel: 'Show all pending accounts',
    });
    assert.equal(listEmpty(empty, { ...DEFAULT_FILTERS, queue: 'retry' }).body, 'No pending account matches these filters.');
    assert.equal(listEmpty(empty, DEFAULT_FILTERS).body, 'No open account has a pending installment right now.');
    for (const value of NOT_A_DATE) {
        assert.deepEqual(listEmpty(empty, { ...DEFAULT_FILTERS, drawDate: value }), listEmpty(empty, DEFAULT_FILTERS), `${inspect(value)} is no draw date`);
    }
    /* A list being prepared and a login that cannot be identified keep their banner only. */
    assert.equal(listEmpty({ ...empty, register: { built: false } }, dated), null);
    assert.equal(listEmpty({ ...empty, scope: { kind: 'own', rso_emp_code: null, resolved: false } }, dated), null);
    /* No body prints a missing value. */
    assert.equal(/undefined|null|NaN/.test(JSON.stringify([listEmpty(empty, dated), listEmpty({ ...empty, drawDates: null }, chosen)])), false);
});

/* ---------- CSV export of the calling list ---------- */

test('the list CSV keeps its columns and gains the calculated pending amount', () => {
    const labels = EXPORT_COLUMNS.map((column) => column.label);
    assert.equal(labels.length, 30);
    assert.equal(labels[labels.indexOf('Pending Installments') + 1], 'Pending Amount (INR, calculated)');
    for (const label of ['Calling Month', 'Customer ID', 'Mobile', 'Account Number', 'Latest Remark', 'Last Called · IST', 'Maturity Amount as recorded in JewelDB (INR)']) {
        assert.ok(labels.includes(label), label);
    }
    for (const key of ['cycle_month', 'customer_id', 'mobile', 'account_number', 'scheme_group_id', 'rso_emp_code']) {
        assert.equal(EXPORT_COLUMNS.find((column) => column.key === key).text, true, `${key} stays text`);
    }
    const csv = toCsv([
        row({ customer_id: '0012', call_status: 'no_answer', call_result: 'switched_off', last_called_at: '2026-10-02T05:00:00Z', latest_event_id: 4 }),
        row({ pending_amount: null, maturity_amount: null, installment_amount: null }),
    ], EXPORT_COLUMNS).split('\n');
    /* The new header holds a comma, so the lines are read as CSV, not split. */
    const head = csvCells(csv[0]);
    assert.equal(csv[0].includes('"Pending Amount (INR, calculated)"'), true);
    const cell = (line, label) => csvCells(csv[line], true)[head.indexOf(label)];
    assert.equal(cell(1, 'Pending Amount (INR, calculated)'), '10000', 'an exact number');
    assert.equal(cell(2, 'Pending Amount (INR, calculated)'), '', 'a missing figure stays blank, never 0');
    assert.equal(cell(2, 'Maturity Amount as recorded in JewelDB (INR)'), '');
    assert.equal(cell(1, 'Customer ID'), '"=""0012"""', 'the leading zeros survive');
    assert.equal(cell(1, 'Call Status'), 'No answer');
    assert.equal(cell(1, 'Call Result'), 'Switched off');
    assert.equal(cell(2, 'Call Status'), 'Not called yet');
    assert.equal(cell(1, 'Last Called · IST'), '2026-10-02 10:30 IST');
    assert.equal(dueMeta(row({ draw_date: '2026-10-01' }), TODAY).label, '2 overdue');
    assert.equal(dueMeta(row({ draw_date: '2026-10-09' }), TODAY).label, '2 due soon');
    assert.equal(dueMeta(row({ draw_date: '2026-10-10' }), TODAY).label, '2 pending');
    assert.equal(dueMeta(row({ pending_installments: 0 }), TODAY).label, 'No installment pending');
    assert.equal(dueMeta(row({ pending_installments: null }), TODAY).label, 'Pending data unavailable');
});

test('the list CSV preamble names the filters in order and the coverage', () => {
    assert.deepEqual(exportFilterLines(DEFAULT_FILTERS, { options: OPTIONS }), [
        ['Showroom', 'All showrooms'], ['RSO', 'All RSOs'], ['Call status', 'All call statuses'], ['Draw date', 'All draw dates'],
        ['Search', 'None'], ['Customer ID', null],
    ]);
    const applied = { branchId: '9', rso: 'unassigned', queue: 'callback_due', drawDate: '2026-10-10', q: '98765 43210', customerId: '' };
    assert.deepEqual(exportFilterLines(applied, { options: OPTIONS }), [
        ['Showroom', 'GBA · Gomti'], ['RSO', 'No RSO on the account'], ['Call status', 'Callbacks due'], ['Draw date', '10-Oct-2026'],
        ['Search', '9876543210'], ['Customer ID', null],
    ]);
    assert.deepEqual(exportFilterLines({ ...applied, drawDate: '' }, { options: OPTIONS })[3], ['Draw date', DRAW_DATE_ALL]);
    for (const value of NOT_A_DATE) {
        assert.deepEqual(exportFilterLines({ ...applied, drawDate: value }, { options: OPTIONS })[3], ['Draw date', 'All draw dates'],
            `${inspect(value)} is not sent, so the file names every draw date`);
    }
    const focusLines = exportFilterLines({ ...DEFAULT_FILTERS, branchId: '7', customerId: '00041' }, { options: OPTIONS });
    assert.deepEqual(focusLines[2], ['Call status', 'All accounts of this customer']);
    assert.deepEqual(focusLines[3], ['Draw date', 'All draw dates']);
    assert.deepEqual(focusLines[5], ['Customer ID', '00041']);
    const coverage = { complete: false, coveredShowrooms: 1, eligibleShowrooms: 2, missingShowrooms: [{ id: 2, code: 'QB' }] };
    assert.equal(coverageText(coverage), '1 of 2 eligible showrooms · no source data: QB · missing showrooms are not counted as zero');
    assert.equal(coverageText({ complete: true, coveredShowrooms: 2, eligibleShowrooms: 2 }), 'Complete · 2 of 2 eligible showrooms');
    assert.equal(coverageText(null), 'Not available');
    const meta = exportMeta(focusLines, { sync: { finished_at: '2026-10-02T06:00:00Z', last_good_at: '2026-10-02T05:20:00Z' }, coverage });
    assert.equal(meta.report, 'Scheme calling queue');
    assert.equal(meta.asOf, '2026-10-02T05:20:00Z', 'as-of is the last refresh that brought data');
    assert.equal(exportMeta(focusLines, { sync: { finished_at: '2026-10-02T06:00:00Z' } }).asOf, '2026-10-02T06:00:00Z');
    assert.equal(exportMeta(focusLines, {}).asOf, 'Last source refresh not available');
    const text = toReportCsv(meta, [row()], EXPORT_COLUMNS);
    const lines = text.split('\n');
    const at = (key) => lines.findIndex((line) => line.startsWith(`# ${key},`));
    assert.ok(at('Filter: Showroom') >= 0 && at('Filter: Showroom') < at('Filter: RSO') && at('Filter: RSO') < at('Filter: Call status')
        && at('Filter: Call status') < at('Filter: Draw date') && at('Filter: Draw date') < at('Filter: Search')
        && at('Filter: Search') < at('Filter: Customer ID'));
    assert.ok(lines.includes('# Filter: Draw date,All draw dates'), 'an unfiltered draw date still reads as a choice');
    assert.ok(lines.includes('# As of,2026-10-02 10:50:00 IST'));
    assert.ok(lines.includes('# Rows,1'));
    assert.equal(/Installment status|Callbacks|Calling month/.test(lines.filter((line) => line.startsWith('# Filter')).join('\n')), false,
        'the removed filters are not named');
    assert.ok(toReportCsv(exportMeta(exportFilterLines(applied, { options: OPTIONS }), {}), [row()], EXPORT_COLUMNS).split('\n')
        .includes('# Filter: Draw date,10-Oct-2026'), 'the applied draw date is printed as stored');
    /* The file name: the call status and the draw date, each only when applied. */
    assert.equal(exportFileName('2026-10', DEFAULT_FILTERS, TODAY), 'scheme-calling-2026-10-2026-10-02.csv');
    assert.equal(exportFileName('2026-10', { ...DEFAULT_FILTERS, queue: 'callback_due' }, TODAY), 'scheme-calling-2026-10-callback_due-2026-10-02.csv');
    assert.equal(exportFileName('2026-10', { ...DEFAULT_FILTERS, drawDate: '2026-10-10' }, TODAY), 'scheme-calling-2026-10-draw-2026-10-10-2026-10-02.csv');
    assert.equal(exportFileName('2026-10', { ...DEFAULT_FILTERS, queue: 'callback_due', drawDate: '2026-10-10' }, TODAY),
        'scheme-calling-2026-10-callback_due-draw-2026-10-10-2026-10-02.csv', 'the draw date comes after the call status');
    assert.equal(exportFileName('2026-10', { ...DEFAULT_FILTERS, drawDate: TODAY }, TODAY), 'scheme-calling-2026-10-draw-2026-10-02-2026-10-02.csv',
        'a draw today is still named apart from the day of the download');
    assert.equal(exportFileName(undefined, { ...DEFAULT_FILTERS, drawDate: '2026-10-10' }, TODAY), 'scheme-calling-draw-2026-10-10-2026-10-02.csv');
    for (const value of NOT_A_DATE) {
        assert.equal(exportFileName('2026-10', { ...DEFAULT_FILTERS, queue: 'retry', drawDate: value }, TODAY), 'scheme-calling-2026-10-retry-2026-10-02.csv');
    }
});

/* ---------- Summary tabs ---------- */

const cell = (state, value = null) => ({ state, value });
const pending = (accounts, amount, called, amountAccounts = accounts) => ({
    accounts, customers: accounts, installments: accounts, amount, amount_accounts: amountAccounts, called,
});

/* A summary() response: three months, a covered showroom, a stale one, one
   opened in October, one with no data, a closed one and rows without a showroom. */
const SUMMARY = {
    cycleMonth: '2026-10', businessDate: TODAY, timezone: 'Asia/Kolkata',
    months: [{ month: '2026-10', so_far: true }, { month: '2026-09', so_far: false }, { month: '2026-08', so_far: false }],
    scope: { kind: 'all', rso_emp_code: null, resolved: true },
    register: { built: true },
    sync: { status: 'success', last_good_at: '2026-10-02T05:20:00Z' },
    coverage: { complete: false, coveredShowrooms: 2, eligibleShowrooms: 4, missingShowrooms: [{ id: 9, code: 'GBA' }, { id: 14, code: 'QB' }] },
    collection: { status: 'ok', synced_at: '2026-10-02T05:00:00Z' },
    showrooms: [
        { branch_id: 7, showroom_code: 'CHK', name: 'Chowk', sells: true, on_roster: true, closed: false, state: 'covered', stale: false,
            pending: pending(40, 250000, 12, 38),
            collection: { '2026-10': cell('ok', 120000), '2026-09': cell('ok', 900000), '2026-08': cell('ok', 850000) } },
        { branch_id: 9, showroom_code: 'GBA', name: 'Gomti', sells: true, on_roster: true, closed: false, state: 'missing', stale: true,
            pending: pending(25, 400000, 3),
            collection: { '2026-10': cell('no_rows'), '2026-09': cell('ok', null), '2026-08': cell('ok', 0) } },
        { branch_id: 12, showroom_code: 'N18', name: 'Noida 18', sells: true, on_roster: true, closed: false, state: 'covered', stale: false,
            pending: pending(0, 0, 0),
            collection: { '2026-10': cell('ok', 5000), '2026-09': cell('not_open'), '2026-08': cell('not_open') } },
        { branch_id: 14, showroom_code: 'QB', name: 'Quila', sells: true, on_roster: true, closed: false, state: 'missing', stale: false,
            pending: null, collection: { '2026-10': cell('no_rows'), '2026-09': cell('no_rows'), '2026-08': cell('no_rows') } },
        { branch_id: 3, showroom_code: 'OLD', name: 'Old City', sells: true, on_roster: false, closed: true, state: null, stale: false,
            pending: null, collection: { '2026-10': cell('no_rows'), '2026-09': cell('no_rows'), '2026-08': cell('ok', 90000) } },
        { branch_id: null, showroom_code: null, name: 'Rows without a showroom', on_roster: false, closed: false, state: null, stale: false,
            pending: null, collection: { '2026-10': cell('no_rows'), '2026-09': cell('ok', 116), '2026-08': cell('no_rows') } },
    ],
    rsos: [
        { branch_id: 7, showroom_code: 'CHK', showroom_name: 'Chowk', rso_emp_code: 153, rso_name: 'Ravi Kumar', unassigned: false, on_roster: true,
            pending: pending(30, 200000, 10, 28), collection: { '2026-10': cell('ok', 100000), '2026-09': cell('ok', 700000), '2026-08': cell('ok', 600000) } },
        { branch_id: 7, showroom_code: 'CHK', showroom_name: 'Chowk', rso_emp_code: null, rso_name: null, unassigned: true, on_roster: true,
            pending: pending(10, 50000, 2), collection: { '2026-10': cell('ok', 20000), '2026-09': cell('ok', 200000), '2026-08': cell('ok', 250000) } },
        { branch_id: 9, showroom_code: 'GBA', showroom_name: 'Gomti', rso_emp_code: 201, rso_name: 'Sunita', unassigned: false, on_roster: true,
            pending: pending(25, 400000, 3), collection: { '2026-10': cell('no_rows'), '2026-09': cell('ok', null), '2026-08': cell('ok', 0) } },
        { branch_id: 12, showroom_code: 'N18', showroom_name: 'Noida 18', rso_emp_code: 310, rso_name: 'Emp 310', unassigned: false, on_roster: true,
            pending: null, collection: { '2026-10': cell('ok', 5000), '2026-09': cell('not_open'), '2026-08': cell('not_open') } },
        { branch_id: 3, showroom_code: 'OLD', showroom_name: 'Old City', rso_emp_code: 88, rso_name: 'Asha', unassigned: false, on_roster: false,
            pending: null, collection: { '2026-10': cell('no_rows'), '2026-09': cell('no_rows'), '2026-08': cell('ok', 90000) } },
    ],
    totals: {
        pending: pending(65, 650000, 15, 63),
        collection: {
            '2026-10': { value: 125000, observed_showrooms: 2, eligible_showrooms: 4 },
            '2026-09': { value: null, observed_showrooms: 3, eligible_showrooms: 3 },
            '2026-08': { value: 940000, observed_showrooms: 3, eligible_showrooms: 3 },
        },
    },
    basis: { pending_amount: 'pending_installments_times_installment_amount', collection: 'collection_value_month_total' },
};
const cellsOf = (source, summary = SUMMARY) => summaryColumns(summary).columns.map((column) => summaryCell(source, column));
const texts = (source, summary = SUMMARY) => cellsOf(source, summary).map((item) => item.text);

test('the summary header: Pending and Collection (JewelDB), months newest first', () => {
    assert.deepEqual(summaryMonths(SUMMARY), [
        { month: '2026-10', label: 'Oct 2026', soFar: true },
        { month: '2026-09', label: 'Sep 2026', soFar: false },
        { month: '2026-08', label: 'Aug 2026', soFar: false },
    ]);
    const header = summaryColumns(SUMMARY, 'showrooms');
    assert.equal(header.nameLabel, 'Showroom');
    assert.equal(summaryColumns(SUMMARY, 'rsos').nameLabel, 'RSO', 'the RSO table has no Showroom column');
    assert.deepEqual(header.groups, [{ key: 'pending', label: 'Pending', span: 3 }, { key: 'collection', label: 'Collection (JewelDB)', span: 3 }]);
    assert.deepEqual(header.columns.map((column) => column.label), ['Accounts', 'Amount', 'Called', 'Oct 2026', 'Sep 2026', 'Aug 2026']);
    assert.equal(header.columns[2].title, 'Pending accounts called this month');
    assert.deepEqual(header.columns.map((column) => column.note || null), [null, null, null, 'so far', null, null], 'so far is the second line of the current month');
    assert.equal(header.groups.reduce((total, group) => total + group.span, 0), header.columns.length);
    /* Not configured: the Collection columns are absent. Failed: the current month only, with No data. */
    const bare = summaryColumns({ ...SUMMARY, collection: { status: 'not_configured' }, months: [{ month: '2026-10', so_far: true }] });
    assert.deepEqual(bare.groups, [{ key: 'pending', label: 'Pending', span: 3 }]);
    assert.equal(bare.columns.length, 3);
    const failed = { ...SUMMARY, collection: { status: 'failed' }, months: [{ month: '2026-10', so_far: true }] };
    assert.equal(summaryColumns(failed).columns.length, 4);
    assert.equal(texts({ ...SUMMARY.showrooms[0], collection: null }, failed)[3], 'No data');
    assert.equal(summaryCaption('showrooms'), 'Showroom-wise · pending and collection');
    assert.equal(summaryCaption('rsos'), 'RSO-wise · pending and collection');
    assert.equal(summaryCaption('own'), 'My summary · pending and collection');
});

test('summary cells: full rupees, n of m, No data, — and never a made-up zero', () => {
    const [chk, gba, n18, qb, old] = SUMMARY.showrooms;
    /* ok: full rupees; an amount covering fewer accounts says so. */
    assert.deepEqual(texts(chk), ['40', '₹2,50,000 · 38 of 40', '12', '₹1,20,000', '₹9,00,000', '₹8,50,000']);
    /* stale figures print; no_rows and an ok cell with no value are No data; a real 0 is ₹0. */
    assert.deepEqual(texts(gba), ['25', '₹4,00,000', '3', 'No data', 'No data', '₹0']);
    /* covered with nothing pending: real zeros; not open in that month: —. */
    assert.deepEqual(texts(n18), ['0', '₹0', '0', '₹5,000', '—', '—']);
    /* pending null: No data in every pending cell. */
    assert.deepEqual(texts(qb), ['No data', 'No data', 'No data', 'No data', 'No data', 'No data']);
    assert.deepEqual(texts(old), ['No data', 'No data', 'No data', 'No data', 'No data', '₹90,000']);
    const notOpen = cellsOf(n18)[4];
    assert.deepEqual(notOpen, { text: NOT_OPEN, missing: false, notOpen: true, srText: 'Not open in this month', title: null });
    assert.equal(notOpen.srText, NOT_OPEN_SR);
    assert.deepEqual(cellsOf(qb)[0], { text: 'No data', missing: true, notOpen: false, srText: null, title: null });
    assert.deepEqual(cellsOf(chk)[0], { text: '40', missing: false, notOpen: false, srText: null, title: null });
    assert.equal(cellsOf(gba)[4].missing, true, 'an ok month with no value is missing, not zero');
    /* collection null (the read failed or is not configured) and a month the row does not have. */
    assert.equal(summaryCell({ pending: null, collection: null }, { key: 'month_2026-10', month: '2026-10' }).text, 'No data');
    assert.equal(summaryCell({ collection: {} }, { key: 'month_2026-10', month: '2026-10' }).text, 'No data');
    /* Accounts pending but no installment amount on any of them: it cannot be calculated. */
    assert.equal(summaryCell({ pending: pending(4, null, 1, 0) }, { key: 'amount' }).text, 'Not available');
    assert.equal(summaryCell({ pending: pending(4, null, 1, 0) }, { key: 'amount' }).missing, true);
    assert.equal(summaryCell({ pending: pending(4, 20000, 1, 4) }, { key: 'amount' }).text, '₹20,000', 'no "n of m" when every account is covered');
    assert.equal(summaryCell({ pending: pending(4, 20000, 1, 4) }, { key: 'amount' }).title, null);
    /* "38 of 40" says what it counts in the cell's title. */
    assert.equal(cellsOf(chk)[1].title, 'The amount covers 38 of 40 pending accounts; the others have no installment amount');
    assert.equal(summaryCell({ pending: pending(1356, 2140500, 22, 1351) }, { key: 'amount' }).title,
        'The amount covers 1,351 of 1,356 pending accounts; the others have no installment amount');
    assert.equal(summaryCell({ collection: { '2026-09': cell('ok', -18500) } }, { month: '2026-09' }).text, '−₹18,500');
    assert.equal(summaryCell(undefined, { key: 'accounts' }).text, 'No data');
});

test('showroom rows: pending amount high to low, rows without figures last, ties by code', () => {
    const sorted = sortShowroomRows(SUMMARY.showrooms);
    assert.deepEqual(sorted.map((item) => item.showroom_code), ['GBA', 'CHK', 'N18', 'OLD', 'QB', null]);
    assert.equal(SUMMARY.showrooms[0].showroom_code, 'CHK', 'the input is not changed');
    const tied = sortShowroomRows([
        { branch_id: 2, showroom_code: 'B', pending: pending(1, 500, 0) },
        { branch_id: 1, showroom_code: 'A', pending: pending(9, 500, 0) },
        { branch_id: 4, showroom_code: 'D', pending: pending(3, null, 0, 0) },
        { branch_id: 3, showroom_code: 'C', pending: pending(1, 0, 0) },
    ]);
    assert.deepEqual(tied.map((item) => item.showroom_code), ['A', 'B', 'C', 'D'], 'a real zero ranks above a missing amount');
    assert.deepEqual(sortShowroomRows(undefined), []);
});

test('showroom names: code and name, closed or other showroom, not identified, Last refresh', () => {
    const [chk, gba, , , old, none] = SUMMARY.showrooms;
    assert.deepEqual(showroomRowName(chk), { text: 'CHK · Chowk', badge: null });
    assert.deepEqual(showroomRowName(gba), { text: 'GBA · Gomti', badge: 'Last refresh' }, 'a stale showroom carries a visible badge');
    assert.equal(LAST_REFRESH, 'Last refresh');
    /* The RSO rows of that showroom carry the same mark, when they have pending figures. */
    const staleIds = staleShowroomIds(SUMMARY);
    assert.deepEqual([...staleIds], ['9']);
    assert.deepEqual(SUMMARY.rsos.map((item) => rsoRowStale(item, staleIds)), [false, false, true, false, false]);
    assert.equal(rsoRowStale({ ...SUMMARY.rsos[2], pending: null }, staleIds), false, 'collection only: no pending figure to mark');
    assert.deepEqual([...staleShowroomIds(undefined)], []);
    assert.equal(rsoRowStale(SUMMARY.rsos[2], undefined), false);
    assert.deepEqual(showroomRowName(old), { text: 'OLD · Old City · Closed showroom', badge: null });
    assert.equal(showroomRowName({ ...old, closed: false }).text, 'OLD · Old City · Other showroom');
    assert.deepEqual(showroomRowName(none), { text: 'Showroom not identified', badge: null });
    /* A name is a button only with pending accounts and on the roster. */
    assert.equal(canDrill(chk), true);
    assert.equal(canDrill(gba), true);
    assert.equal(canDrill(SUMMARY.showrooms[2]), false, 'nothing pending');
    assert.equal(canDrill(SUMMARY.showrooms[3]), false, 'no figures');
    assert.equal(canDrill({ ...old, pending: pending(3, 100, 0) }), false, 'off the roster');
    assert.equal(canDrill({ ...none, pending: pending(3, 100, 0) }), false);
    assert.equal(showroomDrill(chk), '7');
    assert.deepEqual(SUMMARY.showrooms.map(summaryRowKey), ['7', '9', '12', '14', '3', 'none']);
});

test('the showroom footer uses the server totals and says when a month is partial', () => {
    const rows = sortShowroomRows(SUMMARY.showrooms);
    const footer = showroomFooter(SUMMARY, rows);
    /* n counts the showrooms that have pending figures; m the roster
       showrooms that should have them. The closed showroom and the row for
       collection without a showroom are not gaps: only QB is missing. */
    assert.equal(footer.label, 'Total · 3 of 4 showrooms');
    const unopened = { branch_id: 20, showroom_code: 'NEW', name: 'New', on_roster: true, state: 'not_yet_open', stale: false, pending: null, collection: null };
    const idle = { ...unopened, branch_id: 21, showroom_code: 'IDL', state: 'not_trading' };
    assert.equal(showroomFooter(SUMMARY, [...rows, unopened, idle]).label, 'Total · 3 of 4 showrooms', 'a showroom that is not open or not trading is not expected');
    assert.equal(showroomFooter(SUMMARY, [...rows, { ...unopened, state: 'register_not_built' }]).label, 'Total · 3 of 5 showrooms');
    /* m is never less than n: a showroom that is not trading can still have accounts in the register. */
    assert.equal(showroomFooter(SUMMARY, [{ ...idle, pending: pending(2, 100, 0) }, { ...unopened, pending: pending(1, 50, 0) }]).label, 'Total · 2 of 2 showrooms');
    assert.deepEqual(texts(footer), ['65', '₹6,50,000 · 63 of 65', '15', '₹1,25,000', 'No data', '₹9,40,000']);
    const cells = cellsOf(footer);
    assert.equal(cells[3].title, 'From 2 of 4 showrooms');
    assert.equal(cells[4].title, null);
    assert.equal(cells[4].missing, true, 'a strict month total that is null is No data, never ₹0');
    assert.equal(cells[5].title, null, 'no title when every open showroom is in the total');
    /* No footer when there is one row. */
    assert.equal(showroomFooter(SUMMARY, [rows[0]]), null);
    assert.equal(showroomFooter(SUMMARY, []), null);
    /* No totals from the server: every footer cell is No data. */
    assert.deepEqual(texts(showroomFooter({ ...SUMMARY, totals: null }, rows)), Array(6).fill('No data'));
    assert.deepEqual(texts(showroomFooter({ ...SUMMARY, totals: { pending: null, collection: null } }, rows)), Array(6).fill('No data'));
});

test('RSO rows: order, names, drill-down and the showroom filter', () => {
    const sorted = sortRsoRows(SUMMARY.rsos);
    assert.deepEqual(sorted.map((item) => rsoRowName(item).text), ['Sunita · EMP 201', 'Ravi Kumar · EMP 153', 'Unassigned', 'Asha · EMP 88', 'EMP 310']);
    assert.deepEqual(rsoRowName(SUMMARY.rsos[0]), { text: 'Ravi Kumar · EMP 153', second: 'CHK' }, 'the showroom code is the second line');
    assert.deepEqual(rsoRowName(SUMMARY.rsos[1]), { text: 'Unassigned', second: 'CHK' });
    assert.equal(rsoRowName({ branch_id: null, rso_emp_code: 42, rso_name: 'Ravi', unassigned: false }).second, 'Showroom not identified');
    const tied = sortRsoRows([
        { branch_id: 9, showroom_code: 'GBA', rso_emp_code: 5, rso_name: 'Bina', pending: pending(1, 100, 0) },
        { branch_id: 7, showroom_code: 'CHK', rso_emp_code: 5, rso_name: 'Bina', pending: pending(1, 100, 0) },
        { branch_id: 7, showroom_code: 'CHK', rso_emp_code: 4, rso_name: 'asha', pending: pending(1, 100, 0) },
    ]);
    assert.deepEqual(tied.map((item) => `${item.rso_name}/${item.showroom_code}`), ['asha/CHK', 'Bina/CHK', 'Bina/GBA'], 'ties by name, then showroom');
    assert.deepEqual(rsoDrill(SUMMARY.rsos[0]), { branchId: '7', rso: '153', queue: '', drawDate: '', q: '', customerId: '' });
    assert.deepEqual(rsoDrill(SUMMARY.rsos[1]), { branchId: '7', rso: 'unassigned', queue: '', drawDate: '', q: '', customerId: '' }, 'Unassigned drills with rso=unassigned');
    assert.equal(canDrill(SUMMARY.rsos[1]), true);
    assert.equal(canDrill(SUMMARY.rsos[3]), false, 'collection only');
    assert.equal(canDrill(SUMMARY.rsos[4]), false, 'off the roster');
    assert.deepEqual(SUMMARY.rsos.map(summaryRowKey), ['7:153', '7:unassigned', '9:201', '12:310', '3:88']);
    assert.deepEqual(filterRsoRows(SUMMARY.rsos, '7').map(summaryRowKey), ['7:153', '7:unassigned']);
    assert.equal(filterRsoRows(SUMMARY.rsos, '').length, 5);
    assert.equal(rsoRowMatches(SUMMARY.rsos[0], 'ravi'), true);
    assert.equal(rsoRowMatches(SUMMARY.rsos[0], '153'), true);
    assert.equal(rsoRowMatches(SUMMARY.rsos[0], 'sunita'), false);
    assert.equal(rsoRowMatches(SUMMARY.rsos[1], 'unassigned'), true);
    const select = summaryShowroomOptions(SUMMARY);
    assert.deepEqual(select.options, [
        { value: '', label: 'All showrooms' }, { value: '7', label: 'CHK · Chowk' }, { value: '9', label: 'GBA · Gomti' },
        { value: '12', label: 'N18 · Noida 18' }, { value: '3', label: 'OLD · Old City' },
    ]);
    assert.equal(select.hasChoice, true);
    assert.equal(summaryShowroomOptions({ ...SUMMARY, rsos: SUMMARY.rsos.slice(0, 2) }).hasChoice, false, 'one showroom: no select');
});

test('the RSO footer: server totals, one showroom\'s row, or the sum of the rows found', () => {
    const all = sortRsoRows(SUMMARY.rsos);
    const unfiltered = rsoFooter(SUMMARY, all);
    assert.equal(unfiltered.label, 'Total · 5 RSOs');
    assert.deepEqual(texts(unfiltered), ['65', '₹6,50,000 · 63 of 65', '15', '₹1,25,000', 'No data', '₹9,40,000'], 'no filter: the server totals');
    /* Filtered to one showroom: that showroom's row from `showrooms`. */
    const chk = rsoFooter(SUMMARY, filterRsoRows(all, '7'), { branchId: '7' });
    assert.equal(chk.label, 'Total · 2 RSOs');
    assert.deepEqual(texts(chk), ['40', '₹2,50,000 · 38 of 40', '12', '₹1,20,000', '₹9,00,000', '₹8,50,000']);
    /* With a search: the sum of the cells that have a figure. */
    const found = [SUMMARY.rsos[0], SUMMARY.rsos[1], SUMMARY.rsos[3]];
    const summed = rsoFooter(SUMMARY, found, { search: 'a' });
    assert.equal(summed.label, 'Total · 3 RSOs');
    assert.deepEqual(texts(summed), ['40', '₹2,50,000 · 38 of 40', '12', '₹1,25,000', '₹9,00,000', '₹8,50,000']);
    assert.equal('customers' in summed.pending, false, 'customers are not additive across rows');
    /* Any ok cell without a value makes the month No data; no ok cell at all does too. */
    const withNull = rsoFooter(SUMMARY, [SUMMARY.rsos[0], SUMMARY.rsos[2]], { search: 'r' });
    assert.deepEqual(texts(withNull), ['55', '₹6,00,000 · 53 of 55', '13', '₹1,00,000', 'No data', '₹6,00,000']);
    const none = rsoFooter(SUMMARY, [SUMMARY.rsos[3], SUMMARY.rsos[4]], { search: 'e' });
    assert.deepEqual(texts(none), ['No data', 'No data', 'No data', '₹5,000', 'No data', '₹90,000'], 'no row has pending figures');
    /* A search inside one showroom still sums the rows found. */
    assert.deepEqual(texts(rsoFooter(SUMMARY, filterRsoRows(all, '7'), { branchId: '7', search: 'r' }))[0], '40');
    /* No footer when there is one row. */
    assert.equal(rsoFooter(SUMMARY, [SUMMARY.rsos[0]]), null);
    assert.equal(rsoFooter(SUMMARY, []), null);
});

test('the summary CSV: screen order, exact numbers, a blank cell for a missing figure', () => {
    const rows = sortShowroomRows(SUMMARY.showrooms);
    const table = summaryCsv('showrooms', SUMMARY, rows);
    assert.deepEqual(table.columns.map((column) => column.label), [
        'Showroom', 'Showroom Name', 'Note', 'Pending Accounts', 'Pending Amount (INR, calculated)', 'Accounts In Pending Amount',
        'Pending Accounts Called This Month', 'Collection Oct 2026 so far (INR)', 'Collection Sep 2026 (INR)', 'Collection Aug 2026 (INR)',
    ]);
    const lines = toCsv(table.rows, table.columns).split('\n');
    assert.deepEqual(lines.slice(1), [
        'GBA,Gomti,Last refresh,25,400000,25,3,,,0',
        'CHK,Chowk,,40,250000,38,12,120000,900000,850000',
        'N18,Noida 18,,0,0,0,0,5000,,',
        'OLD,Old City,Closed showroom,,,,,,,90000',
        'QB,Quila,,,,,,,,',
        ',Showroom not identified,,,,,,,116,',
    ]);
    assert.equal(lines.length - 1, rows.length, 'one line per row on screen, no total line');
    /* Blank is never 0: a not-open month, no rows and an ok cell with no value are all blank; a real 0 is 0. */
    assert.equal(lines[1].endsWith(',,,0'), true);
    const rsoTable = summaryCsv('rsos', SUMMARY, sortRsoRows(SUMMARY.rsos));
    assert.deepEqual(rsoTable.columns.slice(0, 3).map((column) => column.label), ['Showroom', 'RSO', 'RSO Emp Code']);
    const rsoLines = toCsv(rsoTable.rows, rsoTable.columns).split('\n');
    assert.equal(rsoLines[1], 'GBA,Sunita,"=""201""",Last refresh,25,400000,25,3,,,0', "an RSO of a stale showroom is noted as the showroom's row is");
    assert.equal(rsoLines[2], 'CHK,Ravi Kumar,"=""153""",,30,200000,28,10,100000,700000,600000', 'an RSO of a covered showroom has no note');
    assert.equal(rsoLines[3], 'CHK,Unassigned,,,10,50000,10,2,20000,200000,250000');
    assert.equal(rsoLines[5], 'N18,,"=""310""",,,,,,5000,,');
    /* Not configured: no Collection columns. */
    assert.equal(summaryCsv('showrooms', { ...SUMMARY, collection: { status: 'not_configured' } }, rows).columns.length, 7);
    const meta = summaryExportMeta('showrooms', SUMMARY, [['Showroom', 'All showrooms']]);
    assert.equal(meta.report, 'Scheme calling · showroom summary');
    assert.equal(summaryExportMeta('rsos', SUMMARY).report, 'Scheme calling · RSO summary');
    assert.equal(meta.scope, 'All showrooms');
    assert.equal(summaryExportMeta('rsos', { ...SUMMARY, scope: { kind: 'own' } }).scope, 'Your own Kitty accounts');
    assert.equal(meta.asOf, '2026-10-02T05:20:00Z');
    assert.equal(meta.coverage, '2 of 4 eligible showrooms · no source data: GBA QB · missing showrooms are not counted as zero');
    const preamble = toReportCsv(meta, table.rows, table.columns).split('\n');
    assert.ok(preamble.includes('# Report,Scheme calling · showroom summary'));
    assert.ok(preamble.includes('# Filter: Showroom,All showrooms'));
    assert.ok(preamble.includes('# As of,2026-10-02 10:50:00 IST'));
    assert.ok(preamble.includes('# Blank cells,"A blank cell is no data, not zero"'));
    assert.ok(preamble.includes('# Rows,6'));
    assert.equal(summaryFileName('showrooms', SUMMARY, TODAY), 'scheme-calling-showrooms-2026-10-2026-10-02.csv');
    assert.equal(summaryFileName('rsos', SUMMARY, TODAY), 'scheme-calling-rsos-2026-10-2026-10-02.csv');
});

test('My summary is transposed: one row per figure, one column per own line', () => {
    const own = {
        ...SUMMARY, scope: { kind: 'own', rso_emp_code: 153, resolved: true },
        rsos: [SUMMARY.rsos[0]],
        totals: { pending: SUMMARY.rsos[0].pending, collection: null },
    };
    const table = mySummary(own);
    assert.deepEqual(table.columns, [{ key: '7:153', label: 'CHK' }]);
    assert.deepEqual(table.rows.map((item) => [item.group, item.label, item.note, item.cells.map((entry) => entry.text)]), [
        ['Pending', 'Pending accounts', null, ['30']],
        ['Pending', 'Pending amount', null, ['₹2,00,000 · 28 of 30']],
        ['Pending', 'Called', null, ['10']],
        ['Collection (JewelDB)', 'Oct 2026', 'so far', ['₹1,00,000']],
        ['Collection (JewelDB)', 'Sep 2026', null, ['₹7,00,000']],
        ['Collection (JewelDB)', 'Aug 2026', null, ['₹6,00,000']],
    ]);
    assert.equal(table.rows[2].title, 'Pending accounts called this month');
    /* An RSO with accounts at two showrooms gets two value columns. */
    const two = mySummary({ ...own, rsos: [SUMMARY.rsos[0], { ...SUMMARY.rsos[2], rso_emp_code: 153 }] });
    assert.deepEqual(two.columns.map((column) => column.label), ['GBA', 'CHK']);
    assert.deepEqual(two.rows[0].cells.map((entry) => entry.text), ['25', '30']);
    assert.equal(two.rows.every((item) => item.cells.length === 2), true);
    /* No own line: the RSO's own total, never zeros. */
    const empty = mySummary({ ...own, rsos: [], totals: null });
    assert.deepEqual(empty.columns, [{ key: 'total', label: 'My figures' }]);
    assert.deepEqual(empty.rows.map((item) => item.cells[0].text), Array(6).fill('No data'));
});

test('the summary note and banners', () => {
    const CALCULATED = 'Pending amount is calculated: pending installments × installment amount.';
    const COLLECTION = 'Collection is collection_value as recorded in JewelDB (collection less new enrolment), the figure the Sales dashboard shows per showroom.';
    const STALE = 'Last refresh = figures from the last refresh that had this showroom.';
    /* The table has an amount with "38 of 40" under it (CHK) and a stale showroom (GBA): both are explained. */
    assert.equal(summaryNote(SUMMARY),
        `${CALCULATED} Under an amount, a line such as 38 of 40 means the amount covers 38 of the 40 pending accounts; the others have no installment amount. ${COLLECTION} Oct 2026 is so far. ${STALE}`);
    assert.equal(summaryNote(SUMMARY, 'showrooms'), summaryNote(SUMMARY));
    /* RSO-wise takes its example from an RSO row. */
    assert.equal(summaryNote(SUMMARY, 'rsos'),
        `${CALCULATED} Under an amount, a line such as 28 of 30 means the amount covers 28 of the 30 pending accounts; the others have no installment amount. ${COLLECTION} Oct 2026 is so far. ${STALE}`);
    assert.equal(summaryNote({ ...SUMMARY, collection: { status: 'not_configured' } }),
        `${CALCULATED} Under an amount, a line such as 38 of 40 means the amount covers 38 of the 40 pending accounts; the others have no installment amount. ${STALE}`);
    /* Nothing partial and nothing stale: neither is explained. */
    const whole = {
        ...SUMMARY,
        showrooms: [{ ...SUMMARY.showrooms[0], pending: pending(40, 250000, 12) }, SUMMARY.showrooms[2]],
        rsos: [{ ...SUMMARY.rsos[0], pending: pending(30, 200000, 10) }],
        totals: { ...SUMMARY.totals, pending: pending(40, 250000, 12) },
    };
    assert.equal(summaryNote(whole), `${CALCULATED} ${COLLECTION} Oct 2026 is so far.`);
    assert.equal(summaryNote(whole, 'rsos'), `${CALCULATED} ${COLLECTION} Oct 2026 is so far.`);
    /* Only the total is partial: the footer shows "n of m", so the note explains it. */
    assert.match(summaryNote({ ...whole, totals: SUMMARY.totals }), /a line such as 63 of 65 means the amount covers 63 of the 65 pending accounts/);
    /* My summary: an RSO's own line is not the Sales dashboard's showroom
       figure (decision D4) and its table has no "Last refresh" badge. */
    const mine = { ...SUMMARY, scope: { kind: 'own', rso_emp_code: 153, resolved: true }, rsos: [SUMMARY.rsos[0]] };
    assert.equal(summaryNote(mine, 'own'),
        `${CALCULATED} Under an amount, a line such as 28 of 30 means the amount covers 28 of the 30 pending accounts; the others have no installment amount. Collection is collection_value as recorded in JewelDB (collection less new enrolment). Oct 2026 is so far.`);
    assert.equal(/Sales dashboard|Last refresh/.test(summaryNote(mine, 'own')), false);
    assert.deepEqual(summaryBanners(SUMMARY), []);
    assert.deepEqual(summaryBanners({ ...SUMMARY, register: { built: false } }), [
        { key: 'register', tone: 'info', text: "This month's list is being prepared. Pending figures appear after the first refresh today." },
    ]);
    assert.deepEqual(summaryBanners({ ...SUMMARY, collection: { status: 'failed' } }), [
        { key: 'collection', tone: 'warning', text: 'Collection could not load. Pending figures are not affected.' },
    ]);
    assert.equal(summaryBanners({ ...SUMMARY, collection: { status: 'not_configured' } }).length, 0);
    /* No employee code: only that banner, whatever else is true. */
    assert.deepEqual(summaryBanners({ ...SUMMARY, register: { built: false }, scope: { kind: 'own', rso_emp_code: null, resolved: false } }), [
        { key: 'scope', tone: 'warning', text: NO_EMPLOYEE_CODE_TEXT },
    ]);
});

test('the RSO-wise screen and its CSV read the same rows: sorted, then the showroom, then the search', () => {
    assert.deepEqual(SUMMARY_FILTERS, { branchId: '', search: '' });
    const all = rsoView(SUMMARY, SUMMARY_FILTERS);
    assert.deepEqual(all.rows.map(summaryRowKey), ['9:201', '7:153', '7:unassigned', '3:88', '12:310']);
    assert.equal(all.select.hasChoice, true);
    assert.deepEqual(rsoView(SUMMARY, { branchId: '7', search: '' }).rows.map(summaryRowKey), ['7:153', '7:unassigned']);
    const found = rsoView(SUMMARY, { branchId: 7, search: '  RAVI ' });
    assert.deepEqual([found.branchId, found.search, found.rows.map(summaryRowKey)], ['7', 'RAVI', ['7:153']]);
    assert.deepEqual(rsoView(SUMMARY, { branchId: '', search: '201' }).rows.map(summaryRowKey), ['9:201'], 'the employee code finds the RSO');
    assert.deepEqual(rsoView(SUMMARY, { branchId: '9', search: 'ravi' }).rows, []);
    /* A showroom with no RSO row is not applied: the select would read "Choose" over an empty table. */
    const unknown = rsoView(SUMMARY, { branchId: '14', search: '' });
    assert.equal(unknown.branchId, '');
    assert.equal(unknown.rows.length, 5);
    assert.deepEqual(rsoView(undefined, undefined), {
        rows: [], branchId: '', search: '', select: { options: [{ value: '', label: 'All showrooms' }], hasChoice: false },
    });

    assert.deepEqual(summaryFilterLines('showrooms', SUMMARY, SUMMARY_FILTERS), [['Showroom', 'All showrooms']]);
    assert.deepEqual(summaryFilterLines('rsos', SUMMARY, SUMMARY_FILTERS), [['Showroom', 'All showrooms'], ['Search', 'None']]);
    assert.deepEqual(summaryFilterLines('rsos', SUMMARY, { branchId: '7', search: ' ravi ' }), [['Showroom', 'CHK · Chowk'], ['Search', 'ravi']]);

    const showrooms = summaryExport('showrooms', SUMMARY, SUMMARY_FILTERS, TODAY);
    assert.equal(showrooms.fileName, 'scheme-calling-showrooms-2026-10-2026-10-02.csv');
    assert.deepEqual(showrooms.rows.map((item) => item.showroom_code), ['GBA', 'CHK', 'N18', 'OLD', 'QB', ''], 'the order of the screen');
    assert.equal(showrooms.meta.report, 'Scheme calling · showroom summary');
    const filtered = summaryExport('rsos', SUMMARY, { branchId: '7', search: 'ravi' }, TODAY);
    assert.equal(filtered.fileName, 'scheme-calling-rsos-2026-10-2026-10-02.csv');
    const lines = toReportCsv(filtered.meta, filtered.rows, filtered.columns).split('\n');
    assert.ok(lines.includes('# Report,Scheme calling · RSO summary'));
    assert.ok(lines.includes('# Filter: Showroom,CHK · Chowk'));
    assert.ok(lines.includes('# Filter: Search,ravi'));
    assert.ok(lines.includes('# Rows,1'), 'only the rows the screen shows');
    assert.equal(lines.at(-1), 'CHK,Ravi Kumar,"=""153""",,30,200000,28,10,100000,700000,600000');
    assert.equal(summaryExport('rsos', SUMMARY).rows.length, 5, 'no filter: every RSO row, not one page of them');
    /* My summary has no filters: the RSO's own lines whatever the RSO-wise filters hold. */
    const own = { ...SUMMARY, scope: { kind: 'own', rso_emp_code: 153, resolved: true }, rsos: [SUMMARY.rsos[0]] };
    const mine = summaryExport('rsos', own, { branchId: '9', search: 'sunita' }, TODAY);
    assert.equal(mine.rows.length, 1);
    assert.deepEqual(mine.meta.filters, []);
    assert.equal(mine.meta.scope, 'Your own Kitty accounts');
    assert.ok(toReportCsv(mine.meta, mine.rows, mine.columns).split('\n').includes('# Filters,None'));
    /* Nothing to export: no summary yet, or a login that cannot be identified. */
    assert.equal(summaryExport('showrooms', null), null);
    assert.equal(summaryExport('rsos', { ...own, scope: { kind: 'own', rso_emp_code: null, resolved: false } }), null);
});

test('an empty summary table says why, and offers Clear filters only when filters found nothing', () => {
    assert.deepEqual(summaryEmpty('showrooms'), {
        title: 'No showroom to show', body: 'No showroom within your access has scheme figures.', action: null, actionLabel: null,
    });
    assert.deepEqual(summaryEmpty('rsos'), {
        title: 'No RSO to show', body: 'No RSO has a pending account or a collection in these months.', action: null, actionLabel: null,
    });
    assert.deepEqual(summaryEmpty('rsos', { filtered: true }), {
        title: 'No RSO found', body: 'No RSO matches this showroom and search.', action: 'clear', actionLabel: 'Clear filters',
    });
});

/* ---------- The list request as it leaves the browser ---------- */

test('the list request carries the draw date; only the screen asks for the draw dates', async () => {
    /* api/schemeCalling.js with a recorder in place of the axios client, as in
       norm-governance-api.test.mjs: no request leaves the process. */
    const source = readFileSync(new URL('../src/api/schemeCalling.js', import.meta.url), 'utf8');
    const clientImport = "import { api } from './client.js';";
    assert.ok(source.includes(clientImport));
    const stub = 'export const calls = []; const api = { get: async (url, options) => { calls.push({ url, options }); return { data: { ok: true } }; } };';
    const { schemeCallingApi, calls } = await import(`data:text/javascript;base64,${Buffer.from(source.replace(clientImport, stub)).toString('base64')}`);
    const sent = async (params) => {
        assert.deepEqual(await schemeCallingApi.list(params), { ok: true }, 'returns response.data');
        const url = new URL(calls.at(-1).url, 'http://fixture');
        assert.equal(url.pathname, '/crm/scheme-calling');
        return Object.fromEntries(url.searchParams);
    };
    const dated = { ...DEFAULT_FILTERS, queue: 'retry', drawDate: '2026-10-10' };
    assert.deepEqual(await sent(listParams(dated, 2)),
        { dueStatus: 'pending', queue: 'retry', order: 'queue', drawDate: '2026-10-10', withDrawDates: '1', page: '2' });
    /* No draw date: the parameter is left out, and the calendar's dates are still asked for. */
    assert.deepEqual(await sent(listParams(DEFAULT_FILTERS)), { dueStatus: 'pending', order: 'queue', withDrawDates: '1', page: '1' });
    assert.deepEqual(await sent(listParams({ ...DEFAULT_FILTERS, drawDate: 'soon' })), { dueStatus: 'pending', order: 'queue', withDrawDates: '1', page: '1' });
    /* The export's walk over every page: the draw date, never withDrawDates or order. */
    assert.deepEqual(await sent({ ...exportParams(dated), page: 3 }), { dueStatus: 'pending', queue: 'retry', drawDate: '2026-10-10', page: '3' });
    assert.deepEqual(await sent({ ...exportParams(DEFAULT_FILTERS), page: 1 }), { dueStatus: 'pending', page: '1' });
    /* Every other parameter still goes through. */
    assert.deepEqual(await sent({ cycleMonth: '2026-09', branchId: 7, rso: 153, callStatus: 'busy', callbackStatus: 'overdue', q: 'asha', customerId: '00041' }),
        { cycleMonth: '2026-09', branchId: '7', rso: '153', callStatus: 'busy', callbackStatus: 'overdue', q: 'asha', customerId: '00041' });
    assert.equal(calls.at(-1).options.timeout, 60_000);
    assert.deepEqual(await sent(), {});
});

test('the model imports only .js modules, so node can load it without a bundler', () => {
    const source = readFileSync(new URL('../src/pages/crm/schemeCallingModel.js', import.meta.url), 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]);
    assert.ok(imports.length >= 3);
    for (const path of imports) assert.match(path, /\.js$/, `${path} is a .js module`);
    assert.equal(/from 'react|\.css'|\.jsx'/.test(source), false);
    assert.equal(/window\.confirm/.test(source), false);
});
