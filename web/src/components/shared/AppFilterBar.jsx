import { useEffect, useMemo, useRef, useState } from 'react';
import { IconX } from '../ui/Icons.jsx';
import { AppButton } from './AppButton.jsx';

import { useDialogFocus } from '../../hooks/useDialogFocus.js';

export const AppFilterBar = ({
    children,
    actions,
    onApply,
    onReset,
    activeFilters = [],
    activeCount,
    applyLabel = 'Apply filters',
    resetLabel = 'Reset filters',
    mobileTitle = 'Filters',
    keyboardShortcut,
    shortcutFocusRef,
    shortcutFocusSelector,
    labelPlacement = 'above',
    className = '',
}) => {
    const [open, setOpen] = useState(false);
    const panelRef = useRef(null);
    const triggerRef = useRef(null);
    const preferredFocusRef = useRef(null);
    const count = activeCount ?? activeFilters.length;

    const chips = useMemo(
        () => activeFilters.filter((filter) => filter?.label),
        [activeFilters],
    );

    const close = () => setOpen(false);

    const openDrawer = () => setOpen(true);
    const apply = () => {
        // A validated owner may keep the drawer open and focus its error.
        if (onApply?.() === false) return;
        close();
    };

    useEffect(() => {
        if (!keyboardShortcut) return undefined;

        const onShortcut = (event) => {
            if (
                event.key !== keyboardShortcut
                || event.ctrlKey
                || event.metaKey
                || event.altKey
            ) return;

            const active = document.activeElement;
            const tag = active?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || active?.isContentEditable) return;

            const mobileTriggerVisible = triggerRef.current?.offsetParent !== null;
            const selectedTargets = shortcutFocusSelector
                ? [...document.querySelectorAll(shortcutFocusSelector)]
                : [];
            const visibleSelectedTarget = selectedTargets.find((target) => target.offsetParent !== null);
            const panelSelectedTarget = shortcutFocusSelector
                ? panelRef.current?.querySelector(shortcutFocusSelector)
                : null;
            const preferredTarget = mobileTriggerVisible
                ? panelSelectedTarget || shortcutFocusRef?.current
                : visibleSelectedTarget || shortcutFocusRef?.current;
            if (mobileTriggerVisible) {
                event.preventDefault();
                if (open && preferredTarget) {
                    window.requestAnimationFrame(() => preferredTarget.focus({ preventScroll: true }));
                } else {
                    setOpen(true);
                }
                return;
            }

            if (preferredTarget?.offsetParent !== null) {
                event.preventDefault();
                preferredTarget.focus({ preventScroll: true });
            }
        };

        window.addEventListener('keydown', onShortcut);
        return () => window.removeEventListener('keydown', onShortcut);
    }, [keyboardShortcut, open, shortcutFocusRef, shortcutFocusSelector]);

    useEffect(() => {
        if (!open) return;
        const requested = shortcutFocusSelector
            ? panelRef.current?.querySelector(shortcutFocusSelector)
            : shortcutFocusRef?.current;
        preferredFocusRef.current = panelRef.current?.contains(requested) ? requested : null;
    }, [open, shortcutFocusRef, shortcutFocusSelector]);
    useDialogFocus({ open, containerRef: panelRef, onClose: close,
        initialFocusRef: preferredFocusRef, fallbackFocusRef: triggerRef });

    return (
        <section className={['app-filter-bar app-filter-bar--aligned', labelPlacement === 'inline' ? 'app-filter-bar--inline-labels' : '', className].filter(Boolean).join(' ')}>
            <div className="app-filter-bar__desktop">
                <div className="app-filter-bar__fields">{children}</div>
                {(actions || (onReset && count > 0)) && (
                    <div className="app-filter-bar__actions">
                        {onReset && count > 0 && (
                            <AppButton variant="ghost" size="sm" onClick={onReset}>{resetLabel}</AppButton>
                        )}
                        {actions}
                    </div>
                )}
            </div>

            <div className="app-filter-bar__mobile">
                <AppButton
                    ref={triggerRef}
                    variant="secondary"
                    size="sm"
                    onClick={openDrawer}
                    aria-haspopup="dialog"
                    aria-expanded={open}
                    aria-keyshortcuts={keyboardShortcut}
                >
                    {mobileTitle}{count > 0 ? ` (${count})` : ''}
                </AppButton>
                {actions && <div className="app-filter-bar__mobile-actions">{actions}</div>}
            </div>

            {chips.length > 0 && (
                <div className="app-filter-bar__chips" aria-label="Active filters">
                    {chips.map((filter) => (
                        <button
                            type="button"
                            className="app-filter-chip"
                            key={filter.key || filter.label}
                            onClick={filter.onRemove}
                            aria-label={`Remove ${filter.label} filter`}
                        >
                            <span>{filter.label}</span>
                            <IconX size={11} aria-hidden />
                        </button>
                    ))}
                    {onReset && count > 1 && (
                        <AppButton variant="ghost" size="sm" onClick={onReset}>Clear all</AppButton>
                    )}
                </div>
            )}

            {open && (
                <div className="app-filter-drawer" role="dialog" aria-modal="true" aria-label={mobileTitle}>
                    <button type="button" className="app-filter-drawer__backdrop" onClick={close} aria-hidden="true" tabIndex={-1} />
                    <div className="app-filter-drawer__panel" ref={panelRef} tabIndex={-1}>
                        <header className="app-filter-drawer__head">
                            <h2>{mobileTitle}</h2>
                            <AppButton variant="ghost" size="sm" icon={<IconX size={14} />} onClick={close}>
                                Close
                            </AppButton>
                        </header>
                        <div className="app-filter-drawer__body">{children}</div>
                        <footer className="app-filter-drawer__foot">
                            {onReset && <AppButton variant="ghost" size="sm" onClick={onReset}>{resetLabel}</AppButton>}
                            <AppButton variant="primary" size="sm" onClick={apply}>{applyLabel}</AppButton>
                        </footer>
                    </div>
                </div>
            )}
        </section>
    );
};

export default AppFilterBar;
