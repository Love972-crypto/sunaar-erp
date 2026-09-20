import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconX } from './Icons.jsx';

import { useDialogFocus } from '../../hooks/useDialogFocus.js';
import AppButton from '../shared/AppButton.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';

/* FormDrawer — the one side drawer for create and edit forms.
 *
 * Unsaved-changes guard
 *   isDirty            true while the form holds edits that closing would lose.
 *                      Escape, the scrim and the header close button then open a
 *                      nested ConfirmDialog (tone danger) instead of closing.
 *                      "Keep editing" returns to the drawer with every input
 *                      intact; "Discard" closes it through onClose.
 *   discardTitle       dialog title   (default 'Discard unsaved changes?')
 *   discardMessage     dialog message
 *   discardConfirmLabel / discardCancelLabel   button copy
 *   busy               blocks every close path while a save is in flight.
 *
 * window.confirm is forbidden in this app: pages pass isDirty instead of
 * writing their own close prompt.
 *
 * footer may be a node or a render function ({ requestClose }) so a Cancel
 * button goes through the same guard as Escape and the scrim.
 */
export const FormDrawer = ({
    open,
    title,
    sub,
    onClose,
    children,
    footer,
    width = 460,
    className = '',
    initialFocusRef,
    fallbackFocusRef,
    isDirty = false,
    busy = false,
    discardTitle = 'Discard unsaved changes?',
    discardMessage = 'Changes in this form have not been saved. Discard them and close the form?',
    discardConfirmLabel = 'Discard',
    discardCancelLabel = 'Keep editing',
    ariaLabel,
}) => {
    const drawerRef = useRef(null);
    const titleId = `${useId()}-drawer-title`;
    const onCloseRef = useRef(onClose);
    const guardRef = useRef({ isDirty, busy });
    const pendingDiscardRef = useRef(false);
    const [confirmOpen, setConfirmOpen] = useState(false);

    guardRef.current = { isDirty, busy };

    useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

    useEffect(() => {
        if (drawerRef.current) drawerRef.current.inert = !open;
        if (!open) {
            pendingDiscardRef.current = false;
            setConfirmOpen(false);
        }
    }, [open]);

    /* Discard closes the confirmation first and the drawer one commit later.
     * The dialog focus stack then unwinds top-down, so focus returns to the
     * control that opened the drawer instead of being lost with the dialog. */
    useEffect(() => {
        if (confirmOpen || !pendingDiscardRef.current) return;
        pendingDiscardRef.current = false;
        onCloseRef.current?.();
    }, [confirmOpen]);

    const requestClose = useCallback(() => {
        if (guardRef.current.busy) return;
        if (guardRef.current.isDirty) {
            setConfirmOpen(true);
            return;
        }
        onCloseRef.current?.();
    }, []);

    const keepEditing = useCallback(() => {
        pendingDiscardRef.current = false;
        setConfirmOpen(false);
    }, []);

    const discard = useCallback(() => {
        pendingDiscardRef.current = true;
        setConfirmOpen(false);
    }, []);

    useDialogFocus({ open, containerRef: drawerRef, onClose: requestClose, initialFocusRef, fallbackFocusRef, busy });

    const resolvedWidth = typeof width === 'number' ? `${width}px` : width;
    const hasTitle = title !== undefined && title !== null && title !== false && title !== '';
    const renderedFooter = typeof footer === 'function' ? footer({ requestClose, busy }) : footer;

    return createPortal(
        <>
            <div className={`drawer-scrim ${open ? 'is-open' : ''}`} onClick={requestClose} aria-hidden />
            <aside
                ref={drawerRef}
                className={['drawer', open ? 'is-open' : '', className].filter(Boolean).join(' ')}
                style={{ '--drawer-w': resolvedWidth }}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-hidden={!open}
                aria-busy={busy || undefined}
                aria-label={ariaLabel || (hasTitle ? undefined : 'Form drawer')}
                aria-labelledby={!ariaLabel && hasTitle ? titleId : undefined}
            >
                <header className="drawer-head">
                    <div>
                        <h3 id={titleId}>{title}</h3>
                        {sub && <p>{sub}</p>}
                    </div>
                    <AppButton variant="secondary" className="drawer-x" icon={<IconX size={16}/>} onClick={requestClose} disabled={busy} aria-label="Close" />
                </header>
                <div className="drawer-body">{children}</div>
                {renderedFooter && <footer className="drawer-foot">{renderedFooter}</footer>}
            </aside>
            <ConfirmDialog
                open={Boolean(open && confirmOpen)}
                title={discardTitle}
                message={discardMessage}
                confirmLabel={discardConfirmLabel}
                cancelLabel={discardCancelLabel}
                tone="danger"
                onConfirm={discard}
                onCancel={keepEditing}
            />
        </>,
        document.body,
    );
};
