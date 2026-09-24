import { Button, IconButton } from '../../anvatrix/Button.jsx';
import { useId, useRef } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import { createPortal } from 'react-dom';
import { IconTrash, IconCheck, IconX } from './Icons.jsx';
import { useCompactView } from '../shared/useCompactView.js';

/* secondaryAction: optional third control between Cancel and confirm — e.g.
   "Deactivate instead" on a delete that would destroy history. Shape
   { label, onClick, disabled? }. Ghost cancel, secondary tone for the
   alternative, danger/primary for confirm. Never opens a modal from a modal. */
export const ConfirmDialog = ({
    open,
    title,
    message,
    confirmLabel = 'Delete',
    cancelLabel = 'Cancel',
    tone = 'danger',
    busy = false,
    onConfirm,
    onCancel,
    fallbackFocusRef,
    secondaryAction = null,
}) => {
    const generatedId = useId();
    const titleId = `${generatedId}-title`;
    const messageId = `${generatedId}-message`;
    const dialogRef = useRef(null);
    const cancelButtonRef = useRef(null);
    const compact = useCompactView();
    useDialogFocus({
        open,
        containerRef: dialogRef,
        onClose: onCancel,
        initialFocusRef: cancelButtonRef,
        fallbackFocusRef,
        busy,
    });

    if (!open) return null;

    const ConfirmIcon = tone === 'danger' ? IconTrash : IconCheck;
    const sheet = compact;

    return createPortal(
        <div
            className={`ax-scrim ax-overlay${sheet ? ' ax-scrim-sheet' : ''}`}
            data-state="open"
            role="presentation"
            onClick={() => !busy && onCancel?.()}
        >
            <div
                ref={dialogRef}
                className={`ax-modal ax-confirm-modal${sheet ? ' ax-modal-sheet' : ''}`}
                onClick={(event) => event.stopPropagation()}
                role="alertdialog"
                aria-modal="true"
                aria-labelledby={titleId}
                aria-describedby={messageId}
                aria-busy={busy || undefined}
                tabIndex={-1}
            >
                {sheet ? <div className="ax-sheet-grip" aria-hidden="true" /> : null}
                <div className="ax-modal-head">
                    <h2 id={titleId} className="ax-modal-title">{title}</h2>
                    {sheet ? null : (
                        <IconButton
                            label="Close"
                            variant="outline"
                            disabled={busy}
                            onClick={() => onCancel?.()}
                            icon="close"
                        />
                    )}
                </div>
                <div id={messageId} className="ax-modal-body">{message}</div>
                <div className="ax-modal-foot">
                    <Button
                        label={cancelLabel}
                        ref={cancelButtonRef}
                        variant="ghost"
                        onClick={onCancel}
                        disabled={busy}
                        icon={<IconX size={13} />}
                    />
                    {secondaryAction?.label ? (
                        <Button
                            label={secondaryAction.label}
                            variant="secondary"
                            onClick={secondaryAction.onClick}
                            disabled={busy || secondaryAction.disabled}
                        />
                    ) : null}
                    <Button
                        label={confirmLabel}
                        variant={tone === 'danger' ? 'danger' : 'primary'}
                        onClick={onConfirm}
                        loading={busy}
                        icon={<ConfirmIcon size={13} />}
                    />
                </div>
            </div>
        </div>,
        document.body,
    );
};

export default ConfirmDialog;
