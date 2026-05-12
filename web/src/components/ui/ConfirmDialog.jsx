import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { IconX, IconTrash, IconCheck } from './Icons.jsx';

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
                    <button className="btn btn-ghost" onClick={onCancel} disabled={busy}
                            style={{ padding: '11px 22px', fontSize: 12 }}>
                        <IconX size={13}/> {cancelLabel}
                    </button>
                    <button className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
                            onClick={onConfirm} disabled={busy}
                            style={{ padding: '11px 22px', fontSize: 12 }}>
                        <ConfirmIcon size={13}/> {busy ? 'Working...' : confirmLabel}
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    );
};
