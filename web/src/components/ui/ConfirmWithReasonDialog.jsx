import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconX, IconTrash, IconCheck } from './Icons.jsx';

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
    onConfirm,
    onCancel,
}) => {
    const [reason, setReason] = useState(initialReason);
    const [activePreset, setActivePreset] = useState(null);
    const textareaRef = useRef(null);

    /* Reset state every time the dialog opens. We deliberately do NOT
       persist the previous reason — each invocation is its own act. */
    useEffect(() => {
        if (open) {
            setReason(initialReason || '');
            setActivePreset(null);
            const t = setTimeout(() => textareaRef.current?.focus(), 80);
            return () => clearTimeout(t);
        }
        return undefined;
    }, [open, initialReason]);

    useEffect(() => {
        if (!open) return undefined;
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel?.(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, busy, onCancel]);

    if (!open) return null;

    const trimmed = (reason || '').trim();
    const charCount = (reason || '').length;
    const tooShort = trimmed.length < MIN_REASON;
    const tooLong = charCount > MAX_REASON;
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
                className="modal-card glass confirm-reason-card"
                onClick={(e) => e.stopPropagation()}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby="confirm-reason-title"
            >
                <button
                    className="modal-x"
                    onClick={() => !busy && onCancel?.()}
                    aria-label="Close"
                    type="button"
                >
                    <IconX size={16} />
                </button>
                <h3 className="modal-title" id="confirm-reason-title">{title}</h3>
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

                <label className="confirm-reason-label" htmlFor="confirm-reason-text">
                    {reasonLabel}
                </label>
                <textarea
                    ref={textareaRef}
                    id="confirm-reason-text"
                    className={`confirm-reason-textarea${tooLong ? ' is-error' : ''}`}
                    value={reason}
                    onChange={(e) => {
                        setReason(e.target.value);
                        if (activePreset && e.target.value !== activePreset) {
                            setActivePreset(null);
                        }
                    }}
                    placeholder={placeholder}
                    rows={4}
                    maxLength={MAX_REASON}
                    disabled={busy}
                    aria-invalid={tooLong || undefined}
                    aria-describedby="confirm-reason-counter"
                />
                <div
                    className={`confirm-reason-counter${tooLong ? ' is-error' : ''}`}
                    id="confirm-reason-counter"
                >
                    <span>
                        {tooShort && trimmed.length > 0 && `Min ${MIN_REASON} characters · `}
                        {tooShort && trimmed.length === 0 && 'Reason required · '}
                    </span>
                    <span>{charCount} / {MAX_REASON}</span>
                </div>

                <div className="modal-actions">
                    <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={onCancel}
                        disabled={busy}
                        style={{ padding: '11px 22px', fontSize: 12 }}
                    >
                        <IconX size={13} /> {cancelLabel}
                    </button>
                    <button
                        type="button"
                        className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
                        onClick={handleConfirm}
                        disabled={!canSubmit}
                        style={{ padding: '11px 22px', fontSize: 12 }}
                    >
                        <ConfirmIcon size={13} /> {busy ? 'Working…' : confirmLabel}
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default ConfirmWithReasonDialog;
