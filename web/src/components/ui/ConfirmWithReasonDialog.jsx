import { Button, IconButton } from '../../anvatrix/Button.jsx';
import { TextField } from '../../anvatrix/Fields.jsx';
import { useEffect, useId, useRef, useState } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { createPortal } from 'react-dom';
import { IconTrash, IconCheck, IconX } from './Icons.jsx';
import { useCompactView } from '../shared/useCompactView.js';

const MIN_REASON = 3;
const MAX_REASON = 1000;

/* ConfirmWithReasonDialog — superset of ConfirmDialog for actions that take a
 * typed note: required justification or optional remarks. Same portal / scrim
 * / Escape behaviour; Anvatrix ax-modal chrome (sheet under 768px).
 *
 * onConfirm receives the trimmed reason string ('' when optional and blank —
 * callers send null rather than an empty remark). */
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
    fallbackFocusRef,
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
    const compact = useCompactView();
    useDialogFocus({
        open,
        containerRef: dialogRef,
        onClose: onCancel,
        initialFocusRef: textareaRef,
        fallbackFocusRef,
        busy,
    });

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
    const tooShort = reasonRequired && trimmed.length < MIN_REASON;
    const tooLong = charCount > maxLength;
    const canSubmit = !tooShort && !tooLong && !busy;
    const sheet = compact;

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
            className={`ax-scrim ax-overlay${sheet ? ' ax-scrim-sheet' : ''}`}
            data-state="open"
            role="presentation"
            onClick={() => !busy && onCancel?.()}
        >
            <div
                ref={dialogRef}
                tabIndex={-1}
                className={`ax-modal ax-confirm-modal ax-confirm-reason${sheet ? ' ax-modal-sheet' : ''}`}
                onClick={(e) => e.stopPropagation()}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={titleId}
            >
                {sheet ? <div className="ax-sheet-grip" aria-hidden="true" /> : null}
                <div className="ax-modal-head">
                    <h2 className="ax-modal-title" id={titleId}>{title}</h2>
                    {sheet ? null : (
                        <IconButton
                            label="Close"
                            variant="outline"
                            disabled={busy}
                            onClick={() => !busy && onCancel?.()}
                            type="button"
                            icon="close"
                        />
                    )}
                </div>
                <div className="ax-modal-body">
                    {message ? <div className="ax-confirm-message">{message}</div> : null}

                    {presets.length > 0 ? (
                        <div className="ax-confirm-presets" role="group" aria-label="Common reasons">
                            {presets.map((p) => {
                                const active = activePreset === p;
                                return (
                                    <button
                                        key={p}
                                        type="button"
                                        className={`ax-confirm-chip${active ? ' is-active' : ''}`}
                                        onClick={() => pickPreset(p)}
                                        aria-pressed={active}
                                        disabled={busy}
                                    >
                                        {p}
                                    </button>
                                );
                            })}
                        </div>
                    ) : null}

                    <TextField
                        multiline
                        inputRef={textareaRef}
                        label={reasonLabel}
                        value={reason}
                        onChange={(value) => {
                            setReason(value);
                            if (activePreset && value !== activePreset) setActivePreset(null);
                        }}
                        placeholder={placeholder}
                        rows={4}
                        maxLength={maxLength}
                        required={reasonRequired}
                        disabled={busy}
                        error={tooLong ? `Use no more than ${maxLength} characters.` : error || undefined}
                        aria-describedby={counterId}
                    />
                    <div
                        className={`ax-confirm-counter${tooLong ? ' is-error' : ''}`}
                        id={counterId}
                    >
                        <span>
                            {tooShort && trimmed.length > 0 && `Min ${MIN_REASON} characters · `}
                            {tooShort && trimmed.length === 0 && 'Reason required · '}
                        </span>
                        <span>{charCount} / {maxLength}</span>
                    </div>
                </div>
                <div className="ax-modal-foot">
                    <Button
                        label={cancelLabel}
                        variant="ghost"
                        onClick={onCancel}
                        disabled={busy}
                        icon={<IconX size={13} />}
                    />
                    <Button
                        label={confirmLabel}
                        variant={tone === 'danger' ? 'danger' : 'primary'}
                        onClick={handleConfirm}
                        disabled={!canSubmit}
                        loading={busy}
                        icon={<ConfirmIcon size={13} />}
                    />
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default ConfirmWithReasonDialog;
