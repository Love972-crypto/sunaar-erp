import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconX, IconTrash, IconCheck } from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';
import AppTextarea from '../shared/AppTextarea.jsx';
import { useModalFocus } from '../../hooks/useModalFocus.js';
import './form-overlays.css';

const MIN_REASON = 3;
const MAX_REASON = 1000;

/* ConfirmWithReasonDialog — superset of <ConfirmDialog/> for destructive
 * or sensitive actions that REQUIRE the actor to type a justification
 * (rejections, deletes-with-reason, manual overrides).
 *
 * Drop-in replacement: same Portal / scrim / Escape behaviour, identical
 * prop names where they overlap, plus:
 *
 *   message       — body copy rendered above the textarea.
 *   presets       — optional Array<string>. Renders single-select chips
 *                   above the textarea; selecting one prefills the field
 *                   but the actor remains free to edit.
 *   reasonLabel   — field label (default "Reason (required)").
 *   placeholder   — textarea placeholder.
 *   initialReason — controlled-ish starting value (reset when `open`
 *                   transitions false → true).
 *
 * Validation: confirm is disabled until trim length ≥ 3 and ≤ 1000.
 * Char counter renders below the textarea.
 *
 * onConfirm receives the trimmed reason string.
 */
export const ConfirmWithReasonDialog = ({
    open,
    title,
    message,
    presets = [],
    reasonLabel = 'Reason (required)',
    placeholder = 'Add a short note so the recipient understands…',
    initialReason = '',
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    tone = 'primary',
    busy = false,
    confirmDisabled = false,
    fallbackFocusRef,
    onConfirm,
    onCancel,
}) => {
    const [reason, setReason] = useState(initialReason);
    const [activePreset, setActivePreset] = useState(null);
    const textareaRef = useRef(null);
    const dialogRef = useRef(null);
    const id = useId();
    useModalFocus({ open, surfaceRef: dialogRef, onClose: onCancel, busy, initialFocusRef: textareaRef, fallbackFocusRef });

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
    const tooShort = trimmed.length < MIN_REASON;
    const tooLong = charCount > MAX_REASON;
    const canSubmit = !tooShort && !tooLong && !busy && !confirmDisabled;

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
            className="modal-scrim modal-scrim--confirm"
            onClick={() => !busy && onCancel?.()}
        >
            <div
                ref={dialogRef}
                className="modal-card glass confirm-reason-card"
                onClick={(e) => e.stopPropagation()}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={`${id}-title`}
                aria-describedby={message ? `${id}-message` : undefined}
                aria-busy={busy || undefined}
                tabIndex={-1}
            >
                <AppButton variant="ghost"
                    className="modal-x"
                    onClick={() => !busy && onCancel?.()}
                    aria-label="Close"
                    type="button"
                    disabled={busy}
                >
                    <IconX size={16} />
                </AppButton>
                <h3 className="modal-title" id={`${id}-title`}>{title}</h3>
                {message && <p className="modal-body" id={`${id}-message`}>{message}</p>}

                {presets.length > 0 && (
                    <div className="confirm-reason-presets" role="group" aria-label="Common reasons">
                        {presets.map((p) => {
                            const active = activePreset === p;
                            return (
                                <AppButton variant="secondary" size="sm"
                                    key={p}
                                    type="button"
                                    className={`confirm-reason-chip${active ? ' is-active' : ''}`}
                                    onClick={() => pickPreset(p)}
                                    aria-pressed={active}
                                    disabled={busy}
                                >
                                    {p}
                                </AppButton>
                            );
                        })}
                    </div>
                )}

                <AppTextarea
                    ref={textareaRef}
                    id={`${id}-text`}
                    label={reasonLabel}
                    value={reason}
                    onChange={(value) => {
                        setReason(value);
                        if (activePreset && value !== activePreset) {
                            setActivePreset(null);
                        }
                    }}
                    placeholder={placeholder}
                    rows={4}
                    maxLength={MAX_REASON}
                    disabled={busy}
                    aria-invalid={tooLong || undefined}
                    aria-describedby={`${id}-counter`}
                />
                <div
                    className={`confirm-reason-counter${tooLong ? ' is-error' : ''}`}
                    id={`${id}-counter`}
                >
                    <span>
                        {tooShort && trimmed.length > 0 && `Min ${MIN_REASON} characters · `}
                        {tooShort && trimmed.length === 0 && 'Reason required · '}
                    </span>
                    <span>{charCount} / {MAX_REASON}</span>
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
