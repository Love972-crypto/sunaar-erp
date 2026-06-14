import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { IconX, IconTrash, IconCheck } from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';

export const ConfirmDialog = ({
    open, title, message,
    confirmLabel = 'Delete', cancelLabel = 'Cancel',
    tone = 'danger', busy = false,
    onConfirm, onCancel,
}) => {
    useEffect(() => {
        if (!open) return;
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel?.(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, busy, onCancel]);

    if (!open) return null;

    const ConfirmIcon = tone === 'danger' ? IconTrash : IconCheck;

    return createPortal(
        <div className="modal-scrim" onClick={() => !busy && onCancel?.()}>
            <div className="modal-card glass" onClick={(e) => e.stopPropagation()} role="alertdialog">
                <button className="modal-x" onClick={() => !busy && onCancel?.()} aria-label="Close">
                    <IconX size={16}/>
                </button>
                <h3 className="modal-title">{title}</h3>
                <p className="modal-body">{message}</p>
                <div className="modal-actions">
                    <AppButton
                        variant="secondary"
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

