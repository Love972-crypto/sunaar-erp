import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { IconX } from './Icons.jsx';

export const FormDrawer = ({ open, title, sub, onClose, children, footer, width = 460 }) => {
    useEffect(() => {
        if (!open) return;
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        window.addEventListener('keydown', onKey);
        document.body.style.overflow = 'hidden';
        return () => {
            window.removeEventListener('keydown', onKey);
            document.body.style.overflow = '';
        };
    }, [open, onClose]);

    return createPortal(
        <>
            <div className={`drawer-scrim ${open ? 'is-open' : ''}`} onClick={onClose} aria-hidden />
            <aside className={`drawer ${open ? 'is-open' : ''}`}
                   style={{ '--drawer-w': `${width}px` }}
                   role="dialog" aria-modal="true" aria-hidden={!open}>
                <header className="drawer-head">
                    <div>
                        <h3>{title}</h3>
                        {sub && <p>{sub}</p>}
                    </div>
                    <button className="drawer-x" onClick={onClose} aria-label="Close"><IconX size={16}/></button>
                </header>
                <div className="drawer-body">{children}</div>
                {footer && <footer className="drawer-foot">{footer}</footer>}
            </aside>
        </>,
        document.body,
    );
};
