/* Shared CRM call editor.
 *
 * One conversation, one record. It is used by the general calling queue and by
 * Customer 360, so a call is logged the same way wherever it is answered.
 * Kitty/scheme lifecycle calls and occasion wishes keep their own editors —
 * this one never routes a generic reason into them.
 *
 * The server is the authority on versions, idempotency and suppression. Every
 * rule mirrored here is a courtesy to the operator, never the guard.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FormDrawer } from '../../../components/ui/FormDrawer.jsx';
import { AppButton, AppDropdown, AppInput, AppTextarea } from '../../../components/shared/index.js';
import { crmCallingApi, callingError } from '../../../api/crmCalling.js';

/* Mirrors CALL_TARGETS_BY_OUTCOME in customerCallDisposition.js. */
export const OUTCOME_TARGETS = {
    connected: ['open', 'follow_up_scheduled', 'completed'],
    no_answer: ['open', 'follow_up_scheduled'],
    busy: ['open', 'follow_up_scheduled'],
    wrong_number: ['suppressed'],
    declined: ['open', 'follow_up_scheduled', 'completed'],
    contact_stopped: ['suppressed'],
};
const OUTCOME_LABELS = {
    connected: 'Connected', no_answer: 'No answer', busy: 'Busy',
    wrong_number: 'Wrong number', declined: 'Declined', contact_stopped: 'Contact stopped',
};
const STATUS_LABELS = {
    open: 'Open', follow_up_scheduled: 'Follow-up scheduled',
    completed: 'Completed', suppressed: 'Suppressed',
};
export const REASON_LABELS = {
    purchase_thank_you: 'Purchase thank-you', new_kitty_thank_you: 'New kitty thank-you',
    draw_reminder: 'Kitty draw reminder', occasion: 'Birthday / anniversary',
    shopping_inactivity: 'No-shopping follow-up', kitty_collection: 'Kitty collection follow-up',
    maturity: 'Kitty maturity follow-up', callback: 'Scheduled callback',
    customer_requested_callback: 'Customer-requested callback',
    contact_stopped_followup: 'Wrong number / contact stopped', general: 'General call',
};

const DRAFT_PREFIX = 'sunaar.callDraft.';
const EMPTY = {
    outcome: '', targetStatus: '', remark: '', callbackAt: '',
    promiseAmount: '', promiseDate: '', visitIntent: '', serviceNote: '',
};
/* A key stays stable across retries so a resend replays instead of
   double-writing, and is renewed only after a save actually succeeds. */
const newIdempotencyKey = () => (
    globalThis.crypto?.randomUUID?.()
    ?? `call-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
);

const readDraft = (taskId) => {
    try {
        const raw = sessionStorage.getItem(`${DRAFT_PREFIX}${taskId}`);
        return raw ? { ...EMPTY, ...JSON.parse(raw) } : null;
    } catch { return null; }
};
const writeDraft = (taskId, draft) => {
    try { sessionStorage.setItem(`${DRAFT_PREFIX}${taskId}`, JSON.stringify(draft)); } catch { /* quota/private mode */ }
};
const clearDraft = (taskId) => {
    try { sessionStorage.removeItem(`${DRAFT_PREFIX}${taskId}`); } catch { /* ignore */ }
};

/** Local "now" as the datetime-local control spells it, for the min attribute. */
const localNowValue = () => {
    const now = new Date(Date.now() + 60_000);
    const pad = (value) => String(value).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
};
const todayValue = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export function CallEditor({
    open,
    task,
    reasons = [],
    customerLabel,
    onClose,
    onSaved,
    onNext,
    hasNext = false,
}) {
    const taskId = task ? String(task.id) : '';
    const [form, setForm] = useState(EMPTY);
    const [covered, setCovered] = useState([]);
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState(null);
    const [fieldErrors, setFieldErrors] = useState({});
    const [draftRestored, setDraftRestored] = useState(false);
    const idempotencyRef = useRef(newIdempotencyKey());
    const outcomeRef = useRef(null);
    const savingRef = useRef(false);

    /* Open / task change → load any preserved draft for THIS task only. */
    useEffect(() => {
        if (!open || !taskId) return;
        const draft = readDraft(taskId);
        setForm(draft || EMPTY);
        setDraftRestored(Boolean(draft));
        setCovered([taskId]);
        setProblem(null);
        setFieldErrors({});
        idempotencyRef.current = newIdempotencyKey();
    }, [open, taskId]);

    const dirty = useMemo(
        () => Object.keys(EMPTY).some((key) => form[key] !== EMPTY[key]) || covered.length > 1,
        [form, covered],
    );

    useEffect(() => {
        if (!open || !taskId || !dirty) return;
        writeDraft(taskId, form);
    }, [open, taskId, form, dirty]);

    /* Unsaved work must survive an accidental tab close or reload. */
    useEffect(() => {
        if (!open || !dirty) return undefined;
        const warn = (event) => { event.preventDefault(); event.returnValue = ''; };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [open, dirty]);

    const set = (key) => (value) => {
        setForm((previous) => {
            const next = { ...previous, [key]: value };
            if (key === 'outcome') {
                const allowed = OUTCOME_TARGETS[value] || [];
                /* Keep the chosen status only when the new outcome allows it. */
                next.targetStatus = allowed.includes(previous.targetStatus)
                    ? previous.targetStatus : allowed.length === 1 ? allowed[0] : '';
                if (value !== 'connected') { next.promiseAmount = ''; next.promiseDate = ''; next.visitIntent = ''; }
                if (['wrong_number', 'contact_stopped'].includes(value)) next.callbackAt = '';
            }
            if (key === 'targetStatus' && value !== 'follow_up_scheduled') next.callbackAt = '';
            return next;
        });
        setFieldErrors((previous) => ({ ...previous, [key]: undefined }));
    };

    const statusOptions = useMemo(
        () => (OUTCOME_TARGETS[form.outcome] || []).map((value) => ({ value, label: STATUS_LABELS[value] })),
        [form.outcome],
    );
    const reasonOptions = useMemo(() => reasons
        .filter((row) => ['open', 'follow_up_scheduled'].includes(row.status))
        .map((row) => ({
            value: String(row.id),
            label: `${row.reason_label || REASON_LABELS[row.reason_code] || row.reason_code}${row.due_date ? ` · due ${row.due_date}` : ''}`,
        })), [reasons]);

    const validate = () => {
        const errors = {};
        if (!form.outcome) errors.outcome = 'Choose what happened on the call.';
        if (!form.targetStatus) errors.targetStatus = 'Choose the status this call leaves behind.';
        if (form.targetStatus === 'follow_up_scheduled') {
            if (!form.callbackAt) errors.callbackAt = 'A future callback date and time is required.';
            else if (form.callbackAt <= localNowValue()) errors.callbackAt = 'Choose a future callback time.';
        }
        const amount = form.promiseAmount.trim();
        const promiseDate = form.promiseDate.trim();
        if (amount || promiseDate) {
            if (form.outcome !== 'connected') errors.promiseAmount = 'A payment promise needs a connected conversation.';
            else if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
                errors.promiseAmount = 'Enter the promised amount, up to two decimal places.';
            } else if (!promiseDate) errors.promiseDate = 'Enter the date the customer promised.';
            else if (promiseDate < todayValue()) errors.promiseDate = 'Choose today or a later date.';
        }
        if (form.visitIntent.trim() && form.outcome !== 'connected') {
            errors.visitIntent = 'A visit intent needs a connected conversation.';
        }
        if (!covered.includes(taskId)) errors.covered = 'This call must cover its own reason.';
        setFieldErrors(errors);
        return Object.keys(errors).length === 0;
    };

    const submit = useCallback(async ({ next = false } = {}) => {
        if (savingRef.current) return;                    // duplicate-submit guard
        if (!validate()) return;
        savingRef.current = true;
        setSaving(true);
        setProblem(null);
        const selected = covered.length ? covered : [taskId];
        const versions = {};
        for (const id of selected) {
            const row = id === taskId ? task : reasons.find((item) => String(item.id) === id);
            if (row) versions[id] = row.version;
        }
        const amount = form.promiseAmount.trim();
        try {
            const result = await crmCallingApi.saveCall({
                customerId: task.customer_key,
                taskId,
                expectedVersion: task.version,
                idempotencyKey: idempotencyRef.current,
                outcome: form.outcome,
                targetStatus: form.targetStatus,
                coveredReasonIds: selected,
                expectedReasonVersions: versions,
                remark: form.remark.trim() || null,
                callbackAt: form.targetStatus === 'follow_up_scheduled' ? form.callbackAt : null,
                promise: amount ? { amount, date: form.promiseDate.trim() } : null,
                visitIntent: form.visitIntent.trim() || null,
                serviceNote: form.serviceNote.trim() || null,
            });
            clearDraft(taskId);
            idempotencyRef.current = newIdempotencyKey();
            setForm(EMPTY);
            setCovered([]);
            onSaved?.(result, { next });
            if (next && hasNext) onNext?.();
            else onClose?.();
        } catch (error) {
            const failure = callingError(error);
            setProblem(failure);
            if (failure.field) setFieldErrors((previous) => ({ ...previous, [failure.field]: failure.message }));
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    }, [covered, form, hasNext, onClose, onNext, onSaved, reasons, task, taskId]);

    /* Native window.confirm is forbidden (ANTI_PATTERNS / owner rule): it is
       unstyled, inconsistently focus-trapped and browsers can suppress it.
       FormDrawer's shared `isDirty` guard raises the app ConfirmDialog on all
       three dismissal paths (scrim, X, Escape) instead. The copy is tailored
       because the draft IS already stored — closing loses nothing here. */
    const closeIfIdle = () => { if (!saving) onClose?.(); };

    if (!task) return null;
    const reasonName = task.reason_label || REASON_LABELS[task.reason_code] || task.reason_code;

    return (
        <FormDrawer
            open={open}
            title="Record call"
            sub={`${reasonName}${customerLabel ? ` · ${customerLabel}` : ''}`}
            onClose={closeIfIdle}
            isDirty={open && dirty && !saving}
            discardTitle="Close and keep the draft?"
            discardMessage="This call note is already saved as a draft, so closing will not lose it. Reopen the task whenever you want to finish."
            discardConfirmLabel="Close and keep draft"
            discardCancelLabel="Keep editing"
            initialFocusRef={outcomeRef}
            className="crm-call-editor"
            footer={({ requestClose }) => (
                <div className="crm-call-editor__foot">
                    <AppButton variant="ghost" onClick={requestClose} disabled={saving}>Cancel</AppButton>
                    {hasNext && (
                        <AppButton variant="secondary" onClick={() => submit({ next: true })} loading={saving} disabled={saving}>
                            Save and next
                        </AppButton>
                    )}
                    <AppButton variant="primary" onClick={() => submit()} loading={saving} disabled={saving}>
                        Save call
                    </AppButton>
                </div>
            )}
        >
            <div className="crm-call-editor__body">
                {draftRestored && (
                    <p className="crm-call-editor__note" role="status">
                        An unsaved draft for this call was restored.
                    </p>
                )}
                {problem && (
                    <div className={`crm-call-editor__alert${problem.stale ? ' is-stale' : ''}`} role="alert">
                        <strong>
                            {problem.stale ? 'This record changed elsewhere'
                                : problem.duplicate ? 'Already saved'
                                    : problem.contactStopped ? 'Contact is stopped'
                                        : 'Could not save this call'}
                        </strong>
                        <span>{problem.message}</span>
                        {problem.stale || problem.contactStopped ? (
                            <AppButton variant="secondary" size="sm" onClick={() => onSaved?.(null, { reload: true })}>
                                Reload record
                            </AppButton>
                        ) : (
                            <AppButton variant="secondary" size="sm" onClick={() => submit()} disabled={saving}>
                                Retry
                            </AppButton>
                        )}
                    </div>
                )}

                <AppDropdown
                    label="Call outcome"
                    required
                    searchable={false}
                    value={form.outcome}
                    onChange={set('outcome')}
                    options={Object.entries(OUTCOME_LABELS).map(([value, label]) => ({ value, label }))}
                    placeholder="What happened on the call?"
                    error={fieldErrors.outcome}
                />
                {['no_answer', 'busy'].includes(form.outcome) && (
                    <p className="crm-call-editor__note">
                        No answer and busy are attempts, not conversations. This is not recorded as a successful contact.
                    </p>
                )}
                {['wrong_number', 'contact_stopped'].includes(form.outcome) && (
                    <p className="crm-call-editor__note is-warning">
                        Saving this suppresses this customer&rsquo;s remaining follow-ups until a manager reopens them.
                    </p>
                )}

                <AppDropdown
                    label="Status after this call"
                    required
                    searchable={false}
                    value={form.targetStatus}
                    onChange={set('targetStatus')}
                    options={statusOptions}
                    disabled={!form.outcome}
                    placeholder={form.outcome ? 'Choose a status' : 'Choose an outcome first'}
                    error={fieldErrors.targetStatus}
                />

                {form.targetStatus === 'follow_up_scheduled' && (
                    <AppInput
                        label="Call back on"
                        required
                        type="datetime-local"
                        min={localNowValue()}
                        value={form.callbackAt}
                        onChange={set('callbackAt')}
                        hint="Asia/Kolkata. Must be in the future."
                        error={fieldErrors.callbackAt}
                    />
                )}

                <AppTextarea
                    label="Remark"
                    value={form.remark}
                    onChange={set('remark')}
                    rows={3}
                    maxLength={2000}
                    hint="What the customer said, in their words where it matters."
                    error={fieldErrors.remark}
                />

                {form.outcome === 'connected' && (
                    <>
                        <div className="crm-call-editor__row">
                            <AppInput
                                label="Payment promise amount"
                                value={form.promiseAmount}
                                onChange={set('promiseAmount')}
                                inputMode="decimal"
                                placeholder="0.00"
                                prefix="₹"
                                hint="What the customer promised. Not a receipt or a payment."
                                error={fieldErrors.promiseAmount}
                            />
                            <AppInput
                                label="Promised by"
                                type="date"
                                min={todayValue()}
                                value={form.promiseDate}
                                onChange={set('promiseDate')}
                                error={fieldErrors.promiseDate}
                            />
                        </div>
                        <AppInput
                            label="Visit intent"
                            value={form.visitIntent}
                            onChange={set('visitIntent')}
                            maxLength={500}
                            placeholder="e.g. Will visit this Saturday with family"
                            error={fieldErrors.visitIntent}
                        />
                    </>
                )}

                <AppTextarea
                    label="Service note"
                    value={form.serviceNote}
                    onChange={set('serviceNote')}
                    rows={2}
                    maxLength={2000}
                    hint="Anything the showroom must action — repair, size, delivery."
                    error={fieldErrors.serviceNote}
                />

                {reasonOptions.length > 1 && (
                    <AppDropdown
                        label="Reasons covered by this conversation"
                        multiple
                        value={covered}
                        onChange={setCovered}
                        options={reasonOptions}
                        hint="One call can close several reasons for this same customer."
                        error={fieldErrors.covered}
                    />
                )}

                <dl className="crm-call-editor__meta">
                    <div><dt>Customer</dt><dd>{task.customer_key}</dd></div>
                    <div><dt>Reason</dt><dd>{reasonName}</dd></div>
                    <div><dt>Due</dt><dd>{task.due_date || 'Not set'}</dd></div>
                    <div>
                        <dt>Assigned to</dt>
                        <dd>{task.assigned_rso_name || 'Not assigned'}</dd>
                    </div>
                </dl>
            </div>
        </FormDrawer>
    );
}

export default CallEditor;
