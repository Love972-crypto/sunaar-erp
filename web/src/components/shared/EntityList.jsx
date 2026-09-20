import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

import { IconChevD, IconSearch, IconX } from '../ui/Icons.jsx';
import { AppButton } from './AppButton.jsx';

const IconFilter = ({ size = 14 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24"
         fill="none" stroke="currentColor" strokeWidth="1.7"
         strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
    </svg>
);

const toggleInList = (list, value) => {
    const set = new Set(Array.isArray(list) ? list : []);
    if (set.has(value)) set.delete(value);
    else set.add(value);
    return [...set];
};

const selectedLabel = (section, value) => {
    if (typeof section.formatValue === 'function') return section.formatValue(value);
    return section.options?.find((option) => option.value === value)?.label || value;
};

const EntityFilterSection = ({ section, query }) => {
    const selected = Array.isArray(section.selected) ? section.selected : [];
    const selectedSet = useMemo(() => new Set(selected), [selected]);
    const visible = useMemo(() => {
        const options = section.options || [];
        if (!query) return options;
        const needle = query.toLowerCase();
        return options.filter((option) =>
            String(option.label || '').toLowerCase().includes(needle) ||
            String(option.value || '').toLowerCase().includes(needle)
        );
    }, [section.options, query]);

    if (!section.options?.length) return null;
    if (visible.length === 0 && selected.length === 0 && query) return null;

    return (
        <div className="entity-filter-section">
            <div className="entity-filter-section__head">
                <span className="entity-filter-section__label">{section.label}</span>
                <span className="entity-filter-section__count">
                    {query ? `${visible.length} / ${section.options.length}` : section.options.length}
                </span>
            </div>
            {visible.length === 0 ? (
                <span className="entity-filter-section__empty">No matches in this section.</span>
            ) : (
                <div className="entity-filter-chips" role="group" aria-label={section.label}>
                    {visible.map((option) => {
                        const active = selectedSet.has(option.value);
                        return (
                            <button
                                key={option.value}
                                type="button"
                                className={`entity-filter-chip${active ? ' is-active' : ''}`}
                                onClick={() => section.onChange?.(toggleInList(selected, option.value))}
                                aria-pressed={active}
                            >
                                {option.label}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export const EntityToolbar = ({
    search,
    actions,
    className = '',
    children,
}) => (
    <div className={['entity-toolbar', className].filter(Boolean).join(' ')}>
        {search && <div className="entity-toolbar__search">{search}</div>}
        <div className="entity-toolbar__actions">
            {children}
            {actions}
        </div>
    </div>
);

export const EntityFilterPopover = ({
    title = 'Filter records',
    triggerLabel = 'Filters',
    sections = [],
    className = '',
    closeOnSelect = false,
    hideFooter = false,
}) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const anchorRef = useRef(null);
    const triggerRef = useRef(null);
    const popoverRef = useRef(null);
    const searchRef = useRef(null);
    const activeCount = sections.reduce((sum, section) => (
        sum + (Array.isArray(section.selected) ? section.selected.length : 0)
    ), 0);
    const totalOptions = sections.reduce((sum, section) => sum + (section.options?.length || 0), 0);
    const showSearch = totalOptions > 12;

    useEffect(() => {
        if (!open) {
            setQuery('');
            return undefined;
        }
        if (!showSearch) return undefined;
        const timer = setTimeout(() => searchRef.current?.focus(), 60);
        return () => clearTimeout(timer);
    }, [open, showSearch]);

    useEffect(() => {
        if (!open) return undefined;
        const onDown = (event) => {
            if (
                anchorRef.current && !anchorRef.current.contains(event.target) &&
                popoverRef.current && !popoverRef.current.contains(event.target)
            ) {
                setOpen(false);
            }
        };
        /* Escape closes only this popover. This listener is on document, so it
           runs before useDialogFocus's window listener, which ignores a
           defaultPrevented event: an enclosing drawer (e.g. 'Order filters')
           stays open, and a second Escape closes it. Focus returns to the
           Filters trigger. */
        const onKey = (event) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return;
            event.preventDefault();
            setOpen(false);
            triggerRef.current?.focus({ preventScroll: true });
        };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [open]);

    const clearAll = () => {
        sections.forEach((section) => section.onChange?.([]));
    };

    return (
        <div className={['entity-filter', className].filter(Boolean).join(' ')} ref={anchorRef}>
            <button
                ref={triggerRef}
                type="button"
                className={`entity-filter__trigger${activeCount > 0 ? ' is-active' : ''}`}
                onClick={() => setOpen((current) => !current)}
                aria-expanded={open}
                aria-haspopup="dialog"
            >
                <IconFilter size={13} />
                {triggerLabel}
                {activeCount > 0 && <span className="entity-filter__badge">{activeCount}</span>}
            </button>
            <AnimatePresence>
                {open && (
                    <>
                        <motion.div
                            className="entity-filter__scrim"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.15 }}
                            onClick={() => setOpen(false)}
                            aria-hidden
                        />
                        <motion.div
                            ref={popoverRef}
                            className="entity-filter__popover"
                            role="dialog"
                            aria-label={title}
                            initial={{ opacity: 0, y: -6, scale: 0.98 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: -6, scale: 0.98 }}
                            transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
                        >
                            <div className="entity-filter__head">
                                <h3>{title}</h3>
                                <button
                                    type="button"
                                    className="entity-filter__close"
                                    onClick={() => setOpen(false)}
                                    aria-label="Close filters"
                                >
                                    <IconX size={14} />
                                </button>
                            </div>
                            {showSearch && (
                                <div className="entity-filter__search">
                                    <span className="entity-filter__search-icon" aria-hidden>
                                        <IconSearch size={13} />
                                    </span>
                                    <input
                                        ref={searchRef}
                                        type="text"
                                        value={query}
                                        onChange={(event) => setQuery(event.target.value)}
                                        placeholder="Search filter options..."
                                        aria-label="Search filter options"
                                    />
                                    {query && (
                                        <button
                                            type="button"
                                            className="entity-filter__search-clear"
                                            onClick={() => { setQuery(''); searchRef.current?.focus(); }}
                                            aria-label="Clear search"
                                        >
                                            <IconX size={12} />
                                        </button>
                                    )}
                                </div>
                            )}
                            <div className="entity-filter__body">
                                {sections.map((section) => (
                                    <EntityFilterSection
                                        key={section.key || section.label}
                                        section={{
                                            ...section,
                                            onChange: (next) => {
                                                section.onChange?.(next);
                                                if (closeOnSelect) setOpen(false);
                                            },
                                        }}
                                        query={query}
                                    />
                                ))}
                            </div>
                            {!hideFooter && (
                                <div className="entity-filter__foot">
                                    <button
                                        type="button"
                                        className="entity-filter__clear"
                                        onClick={clearAll}
                                        disabled={activeCount === 0}
                                    >
                                        Clear all
                                    </button>
                                    <AppButton variant="primary" size="sm" onClick={() => setOpen(false)}>
                                        Done
                                    </AppButton>
                                </div>
                            )}
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </div>
    );
};

export const EntityActiveFilters = ({
    groups = [],
    label = 'Active',
    className = '',
}) => {
    const total = groups.reduce((sum, group) => sum + (Array.isArray(group.selected) ? group.selected.length : 0), 0);
    if (total === 0) return null;

    const clearAll = () => groups.forEach((group) => group.onChange?.([]));

    return (
        <div className={['entity-active-filters', className].filter(Boolean).join(' ')}>
            <span className="entity-active-filters__label">{label}</span>
            {groups.flatMap((group) => (group.selected || []).map((value) => (
                <span key={`${group.key || group.label}-${value}`} className="entity-active-filters__chip">
                    <span className="entity-active-filters__kind">{group.shortLabel || group.label}</span>
                    {selectedLabel(group, value)}
                    <button
                        type="button"
                        onClick={() => group.onChange?.((group.selected || []).filter((item) => item !== value))}
                        aria-label={`Remove ${group.label} ${selectedLabel(group, value)}`}
                    >
                        <IconX size={10} />
                    </button>
                </span>
            )))}
            <button
                type="button"
                className="entity-active-filters__clear"
                onClick={clearAll}
            >
                Clear all
            </button>
        </div>
    );
};

export const EntityCard = ({
    id,
    isOpen,
    onToggle,
    eyebrow,
    title,
    subtitle,
    status,
    details = [],
    actions,
    tone,
    className = '',
    media,           // optional ReactNode (typically a thumbnail <img>)
}) => {
    const detailId = `entity-${id}-detail`;
    const cls = ['entity-card', isOpen ? 'is-open' : '', media ? 'entity-card--with-media' : '', className]
        .filter(Boolean).join(' ');
    return (
        <article
            className={cls}
            data-tone={tone || undefined}
            role="listitem"
        >
            <button
                type="button"
                className="entity-card__head"
                onClick={onToggle}
                aria-expanded={isOpen}
                aria-controls={detailId}
            >
                {media && <span className="entity-card__media" aria-hidden>{media}</span>}
                {eyebrow && <span className="entity-card__eyebrow">{eyebrow}</span>}
                <span className="entity-card__main">
                    <strong title={title}>{title || '-'}</strong>
                    {subtitle && <span>{subtitle}</span>}
                </span>
                {status && <span className="entity-card__status">{status}</span>}
                <span className="entity-card__chev" aria-hidden>
                    <IconChevD size={16} />
                </span>
            </button>
            <AnimatePresence initial={false}>
                {isOpen && (
                    <motion.div
                        key="body"
                        id={detailId}
                        className="entity-card__body"
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.24, ease: [0.32, 0.72, 0, 1] }}
                    >
                        <div className="entity-card__body-inner">
                            {details.length > 0 && (
                                <dl className="entity-card__meta">
                                    {details.map((detail) => (
                                        <div key={detail.label} className="entity-card__meta-row">
                                            <dt>{detail.label}</dt>
                                            <dd>{detail.value ?? '-'}</dd>
                                        </div>
                                    ))}
                                </dl>
                            )}
                            {actions && <div className="entity-card__actions">{actions}</div>}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </article>
    );
};

export const EntityEmptyState = ({
    title,
    hint,
    action,
    className = '',
}) => (
    <div className={['entity-empty', className].filter(Boolean).join(' ')}>
        <p className="entity-empty__title">{title}</p>
        {hint && <p className="entity-empty__hint">{hint}</p>}
        {action}
    </div>
);

export const EntitySkeletonList = ({
    count = 5,
    className = '',
}) => (
    <div className={['entity-skeleton', className].filter(Boolean).join(' ')} aria-hidden>
        {Array.from({ length: count }).map((_, index) => (
            <div key={index} className="entity-skeleton__card" />
        ))}
    </div>
);
