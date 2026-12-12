/* An opened account of the Scheme Calling list (owner request 2-Oct-2026):
 * the call form first, then what the caller needs while the customer is on
 * the line.
 *
 * The form renders at once from the list row and never waits for a request.
 * The call sheet (schemeCallingApi.callSheet, one lean read per opened card)
 * fills "Other pending accounts" and "Earlier calls", and brings the fresher
 * copy of the account the form is based on.
 *
 * The page owns the list. After a successful save this panel clears its
 * draft, empties its form and removes its call-sheet cache entry, then calls
 * onSaved(taskId, result); the page writes the saved call into the list row,
 * closes the card and refetches.
 *
 * Props: row (the list row), user, listEditable (the list response's
 * `editable`), onSaved(taskId, result), onDraftChange(taskId, draft | null),
 * getDraft(taskId), onShowCustomer({ customerId, branchId }). The page leaves
 * onShowCustomer out when the list already shows that customer's accounts;
 * the button is then not offered.
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';

import { Button } from '../../../anvatrix/Button.jsx';
import { VerifiedDial } from './VerifiedDial.jsx';
import { SkeletonRows, keepDates } from '../../../anvatrix/Data.jsx';
import { DateField, TextField } from '../../../anvatrix/Fields.jsx';
import { schemeCallingApi } from '../../../api/schemeCalling.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { cleanUiText, getApiErrorMessage } from '../../../utils/errorText.js';
import {
    EMPTY_FORM, NOT_EDITABLE_TEXT, accountFacts, answerGroupFor, callControl, callHistory, chooseAnswer, chooseResult,
    customer360Path, customerLabel, dateFieldFor, formError, hasValue, isDirty, isDoNotContactChoice, isOlderBasis,
    isOwnLogin, isRestricted, lastCall, remarkFieldFor, requestBody, resultOptionsFor, rovingIndex, saveBody,
    saveToast, siblingBlock, staleNotice, taskBasis, todayIso,
} from '../schemeCallingModel.js';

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

/** Single-choice options shown as buttons: a radio group with one tab stop;
 *  arrows, Home and End move and select. A page-local copy of the Follow-ups
 *  ChoiceGroup (CustomerFollowUps.jsx:302-362, which does not export it) with
 *  the same classes: every option is an outline chip with an empty radio dot,
 *  the checked one the pressed chip with a filled brand dot
 *  (.customer360-choice, crm-bridge.css). */
function ChoiceGroup({ label, value, options, onChange }) {
    const refs = useRef([]);
    const labelId = useId();
    const current = options.findIndex((option) => option.value === value);
    const onKeyDown = (event) => {
        const next = rovingIndex(event.key, current, options.length);
        if (next === null) return;
        event.preventDefault();
        onChange(options[next].value);
        refs.current[next]?.focus();
    };
    return (
        <div className="ax-field">
            <span id={labelId} className="ax-field-label">{label}</span>
            <div role="radiogroup" aria-labelledby={labelId} className="customer360-choices" onKeyDown={onKeyDown}>
                {options.map((option, index) => {
                    const checked = option.value === value;
                    /* The ref is the radio itself, so the arrow keys can move focus to it. */
                    return (
                        <Button
                            key={option.value}
                            ref={(node) => { refs.current[index] = node; }}
                            label={option.label}
                            role="radio"
                            aria-checked={checked}
                            tabIndex={checked || (current < 0 && index === 0) ? 0 : -1}
                            variant={checked ? 'secondary' : 'outline'}
                            className="customer360-choice"
                            onClick={() => onChange(option.value)}
                        />
                    );
                })}
            </div>
        </div>
    );
}

export default function SchemeCallPanel({ row, user, listEditable, onSaved, onDraftChange, getDraft, onShowCustomer }) {
    const queryClient = useQueryClient();
    const taskId = row.task_id;
    const sheetKey = ['crm', 'scheme-calling', 'calls', { taskId }];
    const sheetQ = useApiQuery(sheetKey, () => schemeCallingApi.callSheet(taskId), { staleTime: 30_000 });
    const sheet = sheetQ.data;

    /* A remount (a tab switch, or reopening the account) resumes the unsaved
       note the page kept for this task: what was chosen and typed, the call it
       was based on, an unresolved 409 conflict and the request key of its last
       save attempt. So saving the note again still shows what the other
       person saved, and a retry after a lost response replays the stored call
       instead of being refused as stale. */
    const [initialDraft] = useState(() => getDraft?.(taskId) || null);
    const [form, setForm] = useState(() => (initialDraft ? {
        result: initialDraft.result ?? '',
        answer: initialDraft.answer ?? '',
        followUpDate: initialDraft.followUpDate ?? '',
        remark: initialDraft.remark ?? '',
    } : EMPTY_FORM));
    const [basis, setBasis] = useState(() => initialDraft?.basis || taskBasis(row));
    const [conflict, setConflict] = useState(() => initialDraft?.conflict ?? null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [dateError, setDateError] = useState('');
    const [notice, setNotice] = useState('');
    const [showAllCalls, setShowAllCalls] = useState(false);
    const savingRef = useRef(false);
    const requestRef = useRef(initialDraft?.request ?? null);
    /* Mirrors requestRef so the page's draft registry keeps the key. */
    const [pendingRequest, setPendingRequest] = useState(() => initialDraft?.request ?? null);
    /* The control a choice has just revealed ('answer' or 'date'). */
    const [reveal, setReveal] = useState(null);
    const answerRef = useRef(null);
    const dateRef = useRef(null);
    const callNoteId = useId();
    const siblingsId = useId();
    const callsId = useId();

    /* The call sheet's task is the fresher copy of the account, unless the
       list row already carries a later call (the page writes a save into the
       row before the sheet is read again). The sheet's task has no promise
       carried from last month and no pending amount (the list adds those):
       the row's carried promise stays, and the amount is worked out from the
       task's own installments. */
    const task = useMemo(() => (
        sheet?.task && !isOlderBasis(taskBasis(sheet.task), taskBasis(row))
            ? { ...row, ...sheet.task, pending_amount: null }
            : row
    ), [row, sheet]);
    const restricted = isRestricted(task);
    /* The list's answer until the sheet has one of its own. */
    const editable = Boolean(sheet?.editable ?? listEditable);
    const liveBasis = taskBasis(task);
    const dirty = isDirty(form);
    const label = customerLabel(row);
    const today = todayIso();

    /* A clean form follows the account: its basis advances to a newer call.
       A form with anything chosen or typed keeps the call it was based on, so
       saving it after someone else's call returns 409 instead of silently
       landing on top of their outcome. The basis never steps back either: a
       save sets it to its own event, and a list row or a cached call sheet
       older than that must not revert it. Nothing chosen or typed is ever
       written from server data. */
    useEffect(() => {
        if (dirty || isOlderBasis(liveBasis, basis)) return;
        if (basis.latestEventId !== liveBasis.latestEventId) setBasis(liveBasis);
        setConflict((current) => (
            current && hasValue(current.event_id) && Number(current.event_id) === liveBasis.latestEventId ? null : current
        ));
    }, [taskId, liveBasis.latestEventId, basis.latestEventId, dirty]);

    /* The page keeps the whole draft, not just a flag. Unmounting does not
       clear it: only a clean form, a successful save or Discard does. An
       account that can no longer be edited has no form, so it holds no draft. */
    useEffect(() => {
        onDraftChange?.(taskId, dirty && editable ? {
            label,
            result: form.result,
            answer: form.answer,
            remark: form.remark,
            followUpDate: form.followUpDate,
            basis,
            conflict,
            request: pendingRequest,
        } : null);
    }, [taskId, dirty, editable, label, form.result, form.answer, form.remark, form.followUpDate, basis, conflict, pendingRequest, onDraftChange]);

    /* A choice that reveals the second group or the date brings it into view. */
    useEffect(() => {
        if (!reveal) return;
        const node = reveal.target === 'date' ? dateRef.current : answerRef.current;
        node?.scrollIntoView?.({ block: 'nearest' });
    }, [reveal]);

    const clearMessages = () => {
        setSaveError('');
        setDateError('');
        setNotice('');
    };

    const pickResult = (value) => {
        const next = chooseResult(form, value);
        if (next === form) return;
        setForm(next);
        clearMessages();
        if (answerGroupFor(next.result)) setReveal({ target: 'answer' });
    };

    const pickAnswer = (value) => {
        const next = chooseAnswer(form, value);
        if (next === form) return;
        setForm(next);
        clearMessages();
        if (dateFieldFor(next.result, next.answer)) setReveal({ target: 'date' });
    };

    const changeFollowUpDate = (value) => {
        setForm((current) => ({ ...current, followUpDate: value || '' }));
        setDateError('');
        setNotice('');
    };

    const changeRemark = (value) => {
        setForm((current) => ({ ...current, remark: value }));
        setSaveError('');
        setNotice('');
    };

    const reviewLatest = async () => {
        setSaveError('');
        const refreshed = await sheetQ.refetch();
        const latestTask = refreshed?.data?.task;
        if (refreshed?.isError || !latestTask) {
            setSaveError('Could not load the latest call. Try again.');
            return;
        }
        /* The other person's call is now the basis. This note stays, and the
           next save gets a fresh request key. */
        const latest = taskBasis(latestTask);
        setBasis((current) => (isOlderBasis(latest, current) ? current : latest));
        setConflict(null);
        setNotice('Latest call loaded. Your note is kept; save again when ready.');
        requestRef.current = null;
        setPendingRequest(null);
    };

    const saveCall = async (event) => {
        event.preventDefault();
        if (savingRef.current || conflict) return;
        const problem = formError({ ...form, restricted }, today);
        if (problem) {
            /* A date problem is the date field's own error text. */
            const onDate = problem.field === 'followUpDate';
            setDateError(onDate ? problem.message : '');
            setSaveError(onDate ? '' : problem.message);
            return;
        }

        savingRef.current = true;
        setSaving(true);
        clearMessages();
        let result;
        try {
            const body = requestBody(requestRef, saveBody({ ...form, latestEventId: basis.latestEventId }));
            /* The page's draft registry keeps this key until the save settles. */
            setPendingRequest(requestRef.current);
            result = await schemeCallingApi.recordCall(taskId, body);
        } catch (error) {
            const response = error?.response;
            if (response?.status === 409 && response.data?.code === 'stale_call_state') {
                /* The key stays: the same note saved again is the same request. */
                setConflict(response.data.latest_event || {});
                toast.error('Someone else just saved a call for this account.');
            } else if (response?.status === 409 && response.data?.code === 'contact_restricted') {
                requestRef.current = null;
                setPendingRequest(null);
                const message = 'This customer asked not to be contacted, so the call was not saved. A payment or a reset can still be recorded.';
                setSaveError(message);
                toast.error(message);
                /* The call sheet brings the do-not-contact state the list row does not have yet. */
                sheetQ.refetch();
            } else {
                if (response?.status === 409) {
                    requestRef.current = null;
                    setPendingRequest(null);
                }
                const message = apiErrorDetail(error, 'Could not save this call update.');
                if (response?.data?.field === 'followUpDate') setDateError(message);
                else setSaveError(message);
                toast.error(message);
            }
            return;
        } finally {
            savingRef.current = false;
            setSaving(false);
        }

        requestRef.current = null;
        setPendingRequest(null);
        const saved = taskBasis({
            call_status: result?.task?.call_status,
            call_result: result?.task?.call_result,
            customer_outcome: result?.task?.customer_outcome,
            follow_up_date: result?.task?.follow_up_date,
            latest_event_id: result?.task?.latest_event_id ?? result?.event?.event_id,
        });
        /* The form now stands on its own call. A replay can return an event
           older than the one it already stands on; the newer one is kept. */
        setBasis((current) => (isOlderBasis(saved, current) ? current : saved));
        setForm(EMPTY_FORM);
        setConflict(null);
        onDraftChange?.(taskId, null);
        toast.success(saveToast(result));
        /* The page writes the saved call into the list row, closes the card
           and refetches the list. The call sheet read before this save is
           dropped, so reopening the account reads the calls again. */
        onSaved?.(taskId, result);
        queryClient.removeQueries({ queryKey: sheetKey, exact: true });
    };

    const call = callControl(task, { contactMasked: (sheet?.contact_masked ?? task.contact_masked) === true });
    const last = lastCall(task);
    const resultOptions = resultOptionsFor(restricted);
    /* The second group and the date follow the chosen call result only. A
       result a do-not-contact customer can no longer take opens neither. */
    const resultOffered = resultOptions.some((option) => option.value === form.result);
    const answerGroup = resultOffered ? answerGroupFor(form.result) : null;
    const dateField = resultOffered ? dateFieldFor(form.result, form.answer) : null;
    const remarkField = remarkFieldFor(form.result, form.answer);
    const facts = accountFacts(task, { showRso: !isOwnLogin(user) });
    const siblings = siblingBlock(task, sheet?.siblings);
    const calls = callHistory(sheet?.call_history, showAllCalls);

    return (
        <div className="scheme-call-profile">
            <div className="scheme-call-profile__main">
                <div className="scheme-call-profile__call">
                    {call.href ? (
                        <VerifiedDial variant="secondary" className="ax-btn ax-btn-secondary" fallbackHref={call.href}
                            onUnavailable={() => { void sheetQ.refetch(); }} loadNumber={async signal => {
                                const current = await schemeCallingApi.callSheet(taskId, { signal });
                                if (!current.task || current.callable === false) return null;
                                return callControl(current.task, { contactMasked: Boolean(current.contact_masked || current.task.contact_masked) }).href?.slice(4);
                            }}>{call.label}</VerifiedDial>
                    ) : (
                        <>
                            <Button label={call.label} variant="secondary" disabled aria-describedby={callNoteId} />
                            <p id={callNoteId} className="scheme-call-profile__note">{call.reason}</p>
                        </>
                    )}
                </div>

                {last ? (
                    <div className="scheme-call-last">
                        <p className="scheme-call-last__line">{keepDates(last.line)}</p>
                        {last.remark ? <p className="scheme-call-last__remark" title={last.remark}>{last.remark}</p> : null}
                        {last.promise ? <p className="scheme-call-last__promise">{keepDates(last.promise)}</p> : null}
                    </div>
                ) : null}

                {editable ? (
                    <form
                        className="scheme-call-form"
                        aria-label={`Call result for ${label}`}
                        onSubmit={saveCall}
                        noValidate
                        aria-busy={saving || undefined}
                    >
                        <ChoiceGroup label="Call result" value={form.result} options={resultOptions} onChange={pickResult} />
                        {answerGroup ? (
                            <div ref={answerRef} className="scheme-call-form__step">
                                <ChoiceGroup label={answerGroup.label} value={form.answer} options={answerGroup.options} onChange={pickAnswer} />
                            </div>
                        ) : null}
                        {dateField ? (
                            <div ref={dateRef} className="scheme-call-form__step">
                                <DateField
                                    label={dateField.label}
                                    value={form.followUpDate}
                                    onChange={changeFollowUpDate}
                                    min={today}
                                    error={dateError || undefined}
                                />
                            </div>
                        ) : null}
                        <TextField
                            multiline
                            label={remarkField.label}
                            value={form.remark}
                            onChange={changeRemark}
                            maxLength={2000}
                            rows={2}
                            required={remarkField.required}
                        />
                        {conflict ? (
                            <div className="scheme-call-notice is-warning" role="alert">
                                {keepDates(staleNotice(conflict))}
                                {' '}
                                <Button label="Review latest" variant="secondary" size="sm" onClick={reviewLatest} disabled={sheetQ.isFetching} />
                            </div>
                        ) : null}
                        {notice ? <div className="scheme-call-notice is-info" role="status">{notice}</div> : null}
                        {saveError ? <p className="scheme-call-form__error" role="alert">{saveError}</p> : null}
                        <div className="scheme-call-form__actions">
                            <Button
                                label="Save call"
                                type="submit"
                                variant={isDoNotContactChoice(form.result, form.answer) ? 'danger' : 'primary'}
                                disabled={Boolean(conflict) || saving}
                            />
                        </div>
                    </form>
                ) : (
                    <div className="scheme-call-inline-empty" role="note">{NOT_EDITABLE_TEXT}</div>
                )}
            </div>

            <div className="scheme-call-profile__side">
                <dl className="scheme-call-facts">
                    {facts.map((fact) => (
                        <div key={fact.key}>
                            <dt>{fact.label}</dt>
                            <dd>{keepDates(fact.value)}</dd>
                        </div>
                    ))}
                </dl>

                {/* The three actions of this column are filled secondary buttons, as
                    Open Customer 360 is on Follow-ups (CustomerFollowUps.jsx,
                    D-Calling-workspace-deskto-8): a ghost button here reads as
                    one more line of grey text. */}
                {siblings ? (
                    <section className="scheme-call-profile__section" aria-labelledby={siblingsId}>
                        <h3 id={siblingsId} className="scheme-call-profile__title">Other pending accounts of this customer</h3>
                        <ul className="scheme-call-siblings">
                            {siblings.lines.map((line) => <li key={line.key}>{keepDates(line.text)}</li>)}
                        </ul>
                        <p className="scheme-call-profile__total">{siblings.total}</p>
                        <p className="scheme-call-profile__note">{siblings.note}</p>
                        {onShowCustomer ? (
                            <Button
                                label={siblings.action}
                                variant="secondary"
                                size="sm"
                                onClick={() => onShowCustomer({ customerId: task.customer_id, branchId: task.branch_id })}
                            />
                        ) : null}
                    </section>
                ) : null}

                <section className="scheme-call-profile__section" aria-labelledby={callsId}>
                    <h3 id={callsId} className="scheme-call-profile__title">Earlier calls to this customer</h3>
                    {sheetQ.loading ? (
                        <div role="status">
                            <span className="ax-sr">Loading earlier calls</span>
                            <SkeletonRows count={2} />
                        </div>
                    ) : null}
                    {!sheetQ.loading && sheetQ.error ? (
                        <div className="scheme-call-detail-state" role="alert">
                            <div>
                                <strong>Earlier calls could not be loaded.</strong>
                                <span>{sheetQ.error}</span>
                            </div>
                            <Button label="Try again" variant="secondary" size="sm" onClick={() => sheetQ.refetch()} />
                        </div>
                    ) : null}
                    {sheet && calls.total ? (
                        <ol className="scheme-call-history">
                            {calls.entries.map((entry) => (
                                <li key={entry.key}>
                                    <strong>{keepDates(entry.line)}</strong>
                                    {entry.remark ? <p>{entry.remark}</p> : null}
                                    {entry.promise ? <small>{keepDates(entry.promise)}</small> : null}
                                </li>
                            ))}
                        </ol>
                    ) : null}
                    {sheet && calls.moreLabel ? (
                        <Button label={calls.moreLabel} variant="secondary" size="sm" onClick={() => setShowAllCalls(true)} />
                    ) : null}
                    {sheet && !calls.total ? <div className="scheme-call-inline-empty">{calls.emptyText}</div> : null}
                </section>

                {sheet?.customer360 === true ? (
                    <Link className="ax-btn ax-btn-secondary ax-btn-sm" to={customer360Path(task)}>Open Customer 360</Link>
                ) : null}
            </div>
        </div>
    );
}
