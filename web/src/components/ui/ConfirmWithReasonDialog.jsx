import { useEffect, useId, useRef, useState } from 'react';
import AppTextarea from '../shared/AppTextarea.jsx';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { createPortal } from 'react-dom';
import { IconX, IconTrash, IconCheck } from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';

const MIN_REASON = 3;
const MAX_REASON = 1000;

/* ConfirmWithReasonDialog — superset of <ConfirmDialog/> for actions that
 * take a typed note: a REQUIRED justification (rejections, deletes-with-
 * reason, manual overrides) or OPTIONAL remarks (send, approve, confirm,
 * complete, cancel), so every note in the app is written in one labelled,
 * counted, tokenised field instead of a raw textarea per screen.
 *
 * Drop-in replacement: same Portal / scrim / Escape behaviour, identical
 * prop names where they overlap, plus:
 *
 *   message        — body copy rendered above the textarea.
 *   presets        — optional Array<string>. Renders single-select chips
 *                    above the textarea; selecting one prefills the field
 *                    but the actor remains free to edit.
 *   reasonRequired — default true. false makes the note optional: the
 *                    minimum length drops to 0, confirm is enabled on an
 *                    empty field and the label reads "Remarks (optional)".
 *   reasonLabel    — field label (defaults follow reasonRequired).
 *   placeholder    — textarea placeholder.
 *   initialReason  — controlled-ish starting value (reset when `open`
 *                    transitions false → true).
 *   maxLength      — optional; default 1000. Match the server's limit
 *                    where it is lower (target changes allow 500).
 *   error          — optional; a server refusal of the reason (e.g. 422
 *                    REASON_REQUIRED) shown on the field itself. The caller
 *                    keeps the dialog open so the typed reason survives.
 *
 * Validation: with a required reason confirm is disabled until trim length
 * ≥ 3; either way it is disabled above maxLength characters. The char
 * counter renders below the textarea.
 *
 * onConfirm receives the trimmed reason string ('' when optional and left
 * blank — callers send null rather than an empty remark).
 */
export const ConfirmWithReasonDialog = ({
    open,
    title,
    message,
    presets = [],
    reasonRequired = true,
    reasonLabel = reasonRequired ? 'Reason (required)' : 'Remarks (optional)',
    placeholder = reasonRequired
        ? 'Add a short note so the recipient understands…'
        : 'Optional — the other side will see this.',
    initialReason = '',
    maxLength = MAX_REASON,
    error,
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    tone = 'primary',
    busy = false,
    onConfirm,
    onCancel,
}) => {
    const [reason, setReason] = useState(initialReason);
    const [activePreset, setActivePreset] = useState(null);
    const textareaRef = useRef(null);
    const dialogRef = useRef(null);
    const generatedId = useId();
    const titleId = `${generatedId}-title`;
    const counterId = `${generatedId}-counter`;
    useDialogFocus({ open, containerRef: dialogRef, onClose: onCancel, initialFocusRef: textareaRef, busy });

    /* Reset state every time the dialog opens. We deliberately do NOT
       persist the previous reason — each invocation is its own act. */
    useEffect(() => {
        if (open) {
            setReason(initialReason || '');
            setActivePreset(null);

        }
        return undefined;
    }, [open, initialReason]);

    if (!open) return null;

    const trimmed = (reason || '').trim();
    const charCount = (reason || '').length;
    /* An optional remark has no floor: blank is a valid answer. */
    const tooShort = reasonRequired && trimmed.length < MIN_REASON;
    const tooLong = charCount > maxLength;
    const canSubmit = !tooShort && !tooLong && !busy;

    const handleConfirm = () => {
        if (!canSubmit) return;
        onConfirm?.(trimmed);
    };

    const pickPreset = (text) => {
        setActivePreset(text);
        setReason(text);
        setTimeout(() => {
            textareaRef.current?.focus();
            try {
                const len = text.length;
                textareaRef.current?.setSelectionRange(len, len);
            } catch { /* noop — older browsers */ }
        }, 0);
    };

    const ConfirmIcon = tone === 'danger' ? IconTrash : IconCheck;

    return createPortal(
        <div
            className="modal-scrim"
            onClick={() => !busy && onCancel?.()}
        >
            <div
                ref={dialogRef}
                tabIndex={-1}
                className="modal-card glass confirm-reason-card"
                onClick={(e) => e.stopPropagation()}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={titleId}
            >
                <AppButton variant="secondary" disabled={busy}
                    className="modal-x"
                    icon={<IconX size={16} />}
                    onClick={() => !busy && onCancel?.()}
                    aria-label="Close"
                    type="button"
                />
                <h3 className="modal-title" id={titleId}>{title}</h3>
                {message && <p className="modal-body">{message}</p>}

                {presets.length > 0 && (
                    <div className="confirm-reason-presets" role="group" aria-label="Common reasons">
                        {presets.map((p) => {
                            const active = activePreset === p;
                            return (
                                <button
                                    key={p}
                                    type="button"
                                    className={`confirm-reason-chip${active ? ' is-active' : ''}`}
                                    onClick={() => pickPreset(p)}
                                    aria-pressed={active}
                                    disabled={busy}
                                >
                                    {p}
                                </button>
                            );
                        })}
                    </div>
                )}

                <AppTextarea
                    ref={textareaRef}
                    label={reasonLabel}
                    value={reason}
                    onChange={(value) => { setReason(value); if (activePreset && value !== activePreset) setActivePreset(null); }}
                    placeholder={placeholder}
                    rows={4}
                    maxLength={maxLength}
                    required={reasonRequired}
                    disabled={busy}
                    error={tooLong ? `Use no more than ${maxLength} characters.` : (error || undefined)}
                    aria-describedby={counterId}
                />
                <div
                    className={`confirm-reason-counter${tooLong ? ' is-error' : ''}`}
                    id={counterId}
                >
                    <span>
                        {tooShort && trimmed.length > 0 && `Min ${MIN_REASON} characters · `}
                        {tooShort && trimmed.length === 0 && 'Reason required · '}
                    </span>
                    <span>{charCount} / {maxLength}</span>
                </div>

                <div className="modal-actions">
                    <AppButton
                        variant="ghost"
                        onClick={onCancel}
                        disabled={busy}
                        icon={<IconX size={13} />}
                    >
                        {cancelLabel}
                    </AppButton>
                    <AppButton
                        variant={tone === 'danger' ? 'danger' : 'primary'}
                        onClick={handleConfirm}
                        disabled={!canSubmit}
                        loading={busy}
                        icon={<ConfirmIcon size={13} />}
                    >
                        {confirmLabel}
                    </AppButton>
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default ConfirmWithReasonDialog;
