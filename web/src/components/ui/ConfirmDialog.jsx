import { useId, useRef } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { createPortal } from 'react-dom';
import { IconX, IconTrash, IconCheck } from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';

/* secondaryAction (CLEANUP-R1-G8-FU2, owner answer U151): an optional third
   control between Cancel and the confirm button, for a safer alternative the
   message already names — "Deactivate instead" on a delete that would destroy
   history. Shape { label, onClick, disabled? }; it is left out entirely when
   the prop is absent, so every existing caller keeps two buttons. It is
   rendered as a plain secondary AppButton, never the confirm tone, and it is
   disabled while the dialog is busy like the other controls. */
export const ConfirmDialog = ({
    open, title, message,
    confirmLabel = 'Delete', cancelLabel = 'Cancel',
    tone = 'danger', busy = false,
    onConfirm, onCancel, fallbackFocusRef,
    secondaryAction = null,
}) => {
    const generatedId = useId();
    const titleId = `${generatedId}-title`;
    const messageId = `${generatedId}-message`;
    const dialogRef = useRef(null);
    const cancelButtonRef = useRef(null);
    useDialogFocus({ open, containerRef: dialogRef, onClose: onCancel,
        initialFocusRef: cancelButtonRef, fallbackFocusRef, busy });

    if (!open) return null;

    const ConfirmIcon = tone === 'danger' ? IconTrash : IconCheck;

    return createPortal(
        <div className="modal-scrim modal-scrim--confirm" onClick={() => !busy && onCancel?.()}>
            <div
                ref={dialogRef}
                className="modal-card glass"
                onClick={(event) => event.stopPropagation()}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={titleId}
                aria-describedby={messageId}
                aria-busy={busy || undefined}
                tabIndex={-1}
            >
                <AppButton variant="secondary" className="modal-x" icon={<IconX size={16}/>} disabled={busy} onClick={() => onCancel?.()} aria-label="Close" />
                <h3 id={titleId} className="modal-title">{title}</h3>
                <p id={messageId} className="modal-body">{message}</p>
                <div className="modal-actions">
                    <AppButton
                        ref={cancelButtonRef}
                        variant="ghost"
                        onClick={onCancel}
                        disabled={busy}
                        icon={<IconX size={13}/>}
                    >
                        {cancelLabel}
                    </AppButton>
                    {secondaryAction?.label && (
                        <AppButton
                            variant="secondary"
                            onClick={secondaryAction.onClick}
                            disabled={busy || secondaryAction.disabled}
                        >
                            {secondaryAction.label}
                        </AppButton>
                    )}
                    <AppButton
                        variant={tone === 'danger' ? 'danger' : 'primary'}
                        onClick={onConfirm}
                        loading={busy}
                        icon={<ConfirmIcon size={13}/>}
                    >
                        {confirmLabel}
                    </AppButton>
                </div>
            </div>
        </div>,
        document.body,
    );
};
