import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { IconX } from './Icons.jsx';

const FOCUSABLE = [
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'a[href]',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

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
}) => {
    const drawerRef = useRef(null);
    const capturedFocusRef = useRef(null);
    const onCloseRef = useRef(onClose);

    useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

    useEffect(() => {
        if (drawerRef.current) drawerRef.current.inert = !open;
    }, [open]);

    useEffect(() => {
        if (!open) return undefined;
        capturedFocusRef.current = document.activeElement;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const frame = window.requestAnimationFrame(() => {
            const target = initialFocusRef?.current || drawerRef.current?.querySelector(FOCUSABLE);
            target?.focus({ preventScroll: true });
        });

        const onKey = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                onCloseRef.current?.();
                return;
            }
            if (event.key !== 'Tab' || !drawerRef.current) return;
            const focusable = [...drawerRef.current.querySelectorAll(FOCUSABLE)];
            if (!focusable.length) return;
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
            document.body.style.overflow = previousOverflow;
            window.requestAnimationFrame(() => {
                const captured = capturedFocusRef.current;
                const capturedIsUsable = captured?.isConnected
                    && !captured.disabled
                    && captured.matches?.(FOCUSABLE)
                    && captured.getClientRects?.().length > 0;
                const fallback = fallbackFocusRef?.current;
                const target = capturedIsUsable ? captured : fallback;
                if (target?.isConnected && !target.disabled) {
                    target.focus?.({ preventScroll: true });
                }
            });
        };
    }, [open, initialFocusRef, fallbackFocusRef]);

    const resolvedWidth = typeof width === 'number' ? `${width}px` : width;

    return createPortal(
        <>
            <div className={`drawer-scrim ${open ? 'is-open' : ''}`} onClick={() => onCloseRef.current?.()} aria-hidden />
            <aside
                ref={drawerRef}
                className={['drawer', open ? 'is-open' : '', className].filter(Boolean).join(' ')}
                style={{ '--drawer-w': resolvedWidth }}
                role="dialog"
                aria-modal="true"
                aria-hidden={!open}
                aria-label={title || 'Form drawer'}
            >
                <header className="drawer-head">
                    <div>
                        <h3>{title}</h3>
                        {sub && <p>{sub}</p>}
                    </div>
                    <button type="button" className="drawer-x" onClick={() => onCloseRef.current?.()} aria-label="Close"><IconX size={14}/></button>
                </header>
                <div className="drawer-body">{children}</div>
                {footer && <footer className="drawer-foot">{footer}</footer>}
            </aside>
        </>,
        document.body,
    );
};
