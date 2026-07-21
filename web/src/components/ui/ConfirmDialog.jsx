import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { IconX, IconTrash, IconCheck } from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';

const FOCUSABLE = [
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'a[href]',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

export const ConfirmDialog = ({
    open, title, message,
    confirmLabel = 'Delete', cancelLabel = 'Cancel',
    tone = 'danger', busy = false,
    onConfirm, onCancel, fallbackFocusRef,
}) => {
    const generatedId = useId();
    const titleId = `${generatedId}-title`;
    const messageId = `${generatedId}-message`;
    const dialogRef = useRef(null);
    const cancelButtonRef = useRef(null);
    const capturedFocusRef = useRef(null);
    const onCancelRef = useRef(onCancel);
    const busyRef = useRef(busy);

    useEffect(() => { onCancelRef.current = onCancel; }, [onCancel]);
    useEffect(() => { busyRef.current = busy; }, [busy]);

    useEffect(() => {
        if (!open) return undefined;
        capturedFocusRef.current = document.activeElement;
        const frame = window.requestAnimationFrame(() => cancelButtonRef.current?.focus({ preventScroll: true }));

        const onKey = (event) => {
            if (event.key === 'Escape' && !busyRef.current) {
                event.preventDefault();
                onCancelRef.current?.();
                return;
            }
            if (event.key !== 'Tab' || !dialogRef.current) return;
            const focusable = [...dialogRef.current.querySelectorAll(FOCUSABLE)];
            if (!focusable.length) {
                event.preventDefault();
                dialogRef.current.focus({ preventScroll: true });
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };

        window.addEventListener('keydown', onKey);
        return () => {
            window.cancelAnimationFrame(frame);
            window.removeEventListener('keydown', onKey);
            const captured = capturedFocusRef.current;
            const capturedIsUsable = captured?.isConnected
                && !captured.disabled
                && captured.getClientRects?.().length > 0;
            const target = capturedIsUsable ? captured : fallbackFocusRef?.current;
            if (target?.isConnected && !target.disabled) {
                window.requestAnimationFrame(() => target.focus?.({ preventScroll: true }));
            }
        };
    }, [open, fallbackFocusRef]);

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
                <button type="button" className="modal-x" onClick={() => !busy && onCancel?.()} aria-label="Close">
                    <IconX size={16}/>
                </button>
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
