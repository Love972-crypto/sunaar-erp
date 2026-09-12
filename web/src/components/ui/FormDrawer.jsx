import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconX } from './Icons.jsx';
import AppButton from '../shared/AppButton.jsx';
import { ConfirmDialog } from './ConfirmDialog.jsx';
import { useModalFocus } from '../../hooks/useModalFocus.js';
import './form-overlays.css';

/**
 * Side drawer for create / edit flows.
 *
 * UNSAVED-CHANGES GUARD
 * The drawer has three dismissal paths — the scrim, the header X, and Escape
 * (wired by useModalFocus). All three used to call `onClose` directly, so a
 * half-filled form was discarded silently and a page had no way to intervene
 * short of forking the component. Pass `isDirty` and every path is routed
 * through one `requestClose()`, which raises the shared app ConfirmDialog
 * instead (UX_RULES Law 7: recovery is a feature; STATE_PATTERNS: "Dirty +
 * closing → Confirm dialog").
 *
 * `isDirty` defaults to false, so drawers that have not opted in behave exactly
 * as before. Pass the same guard to your own Cancel button via the `footer` by
 * calling the `onRequestClose` render-prop argument, so Cancel and Escape agree.
 *
 * Nesting is safe: useModalFocus keeps a global layer stack and only the top
 * layer consumes Escape, so the confirm dialog takes Escape while it is open and
 * focus returns into the drawer when it closes.
 */
export const FormDrawer = ({
    open,
    title,
    sub,
    onClose,
    children,
    footer,
    width = 'var(--drawer-w-responsive)',
    className = '',
    initialFocusRef,
    fallbackFocusRef,
    isDirty = false,
    discardTitle = 'Discard unsaved changes?',
    discardMessage = 'The details you have entered have not been saved. Closing now will lose them.',
    discardConfirmLabel = 'Discard changes',
    discardCancelLabel = 'Keep editing',
}) => {
    const drawerRef = useRef(null);
    const onCloseRef = useRef(onClose);
    const dirtyRef = useRef(isDirty);
    const [confirmingDiscard, setConfirmingDiscard] = useState(false);

    useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
    useEffect(() => { dirtyRef.current = isDirty; }, [isDirty]);

    useEffect(() => {
        if (drawerRef.current) drawerRef.current.inert = !open;
    }, [open]);

    /* A reopened drawer must never inherit the previous session's prompt. */
    useEffect(() => { if (!open) setConfirmingDiscard(false); }, [open]);

    /* Read the flag from a ref so the identity stays stable for useModalFocus. */
    const requestClose = useCallback(() => {
        if (dirtyRef.current) { setConfirmingDiscard(true); return; }
        onCloseRef.current?.();
    }, []);

    const discardAndClose = () => {
        setConfirmingDiscard(false);
        onCloseRef.current?.();
    };

    useModalFocus({
        open,
        surfaceRef: drawerRef,
        onClose: requestClose,
        /* While the prompt is up the drawer is not the top layer anyway, but
           marking it busy keeps Escape from racing both layers. */
        busy: confirmingDiscard,
        initialFocusRef,
        fallbackFocusRef,
    });

    const resolvedWidth = typeof width === 'number' ? `${width}px` : width;

    return createPortal(
        <div data-modal-layer="form-drawer">
            <div className={`drawer-scrim ${open ? 'is-open' : ''}`} onClick={requestClose} aria-hidden />
            <aside
                ref={drawerRef}
                className={['drawer', 'drawer--foundation', open ? 'is-open' : '', className].filter(Boolean).join(' ')}
                style={{ '--drawer-w': resolvedWidth }}
                role="dialog"
                aria-modal="true"
                aria-hidden={!open}
                aria-label={title || 'Form drawer'}
                tabIndex={-1}
            >
                <header className="drawer-head">
                    <div>
                        <h3>{title}</h3>
                        {sub && <p>{sub}</p>}
                    </div>
                    <AppButton variant="ghost" className="drawer-x" onClick={requestClose} aria-label="Close" icon={<IconX size={16}/>} />
                </header>
                <div className="drawer-body">{children}</div>
                {footer && (
                    <footer className="drawer-foot">
                        {typeof footer === 'function' ? footer({ requestClose }) : footer}
                    </footer>
                )}
            </aside>

            <ConfirmDialog
                open={open && confirmingDiscard}
                title={discardTitle}
                message={discardMessage}
                confirmLabel={discardConfirmLabel}
                cancelLabel={discardCancelLabel}
                tone="danger"
                onConfirm={discardAndClose}
                onCancel={() => setConfirmingDiscard(false)}
                fallbackFocusRef={drawerRef}
            />
        </div>,
        document.body,
    );
};

export default FormDrawer;
