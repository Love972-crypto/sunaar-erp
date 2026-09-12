import { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { IconX, IconTrash, IconCheck } from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';
import { useModalFocus } from '../../hooks/useModalFocus.js';
import './form-overlays.css';

export const ConfirmDialog = ({
    open, title, message,
    confirmLabel = 'Delete', cancelLabel = 'Cancel',
    tone = 'danger', busy = false,
    onConfirm, onCancel, fallbackFocusRef, error,
}) => {
    const generatedId = useId();
    const titleId = `${generatedId}-title`;
    const messageId = `${generatedId}-message`;
    const dialogRef = useRef(null);
    const cancelButtonRef = useRef(null);
    useModalFocus({ open, surfaceRef: dialogRef, onClose: onCancel, busy,
        initialFocusRef: cancelButtonRef, fallbackFocusRef });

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
                <AppButton variant="ghost" className="modal-x" onClick={onCancel} disabled={busy}
                    aria-label="Close" icon={<IconX size={16}/>} />
                <h3 id={titleId} className="modal-title">{title}</h3>
                <div id={messageId} className="modal-body">{message}</div>
                {error && <p className="form-operation-error" role="alert">{error}</p>}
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
