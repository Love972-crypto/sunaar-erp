import { useState } from 'react';
import { IconChevD, IconChevR } from '../ui/Icons.jsx';
import './section-card.css';

/* SectionCard — THE collapsible section wrapper for every report page.
 * One component everywhere ⇒ headers, padding and rhythm are identical
 * by construction (owner mandate). Paginated lists use the footer slot.
 *
 * Props: id (aria), title, sub (small uppercase note), right (header
 * actions only), footer (attached content below the body), defaultOpen,
 * children.
 */
export const SectionCard = ({
    id,
    title,
    sub,
    right,
    footer,
    defaultOpen = true,
    toggleRef,
    children,
}) => {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <section
            className={`sov-card${open ? '' : ' is-closed'}${footer ? ' has-footer' : ''}`}
            aria-label={title}
        >
            <header className="sov-card__head">
                <button
                    ref={toggleRef}
                    type="button"
                    className="sov-card__toggle"
                    onClick={() => setOpen((o) => !o)}
                    aria-expanded={open}
                    aria-controls={id}
                >
                    <span className="sov-card__chev">{open ? <IconChevD size={14} /> : <IconChevR size={14} />}</span>
                    <span className="sov-card__title">{title}</span>
                    {sub && <span className="sov-card__sub">{sub}</span>}
                </button>
                {right && <div className="sov-card__right">{right}</div>}
            </header>
            {open && (
                <>
                    <div className="sov-card__body" id={id}>{children}</div>
                    {footer && <div className="sov-card__footer">{footer}</div>}
                </>
            )}
        </section>
    );
};

export default SectionCard;
