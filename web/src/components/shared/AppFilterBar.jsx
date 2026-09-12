import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconX } from '../ui/Icons.jsx';
import { AppButton } from './AppButton.jsx';

const FOCUSABLE = [
    'button:not([disabled])',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    'a[href]',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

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
    className = '',
}) => {
    const [open, setOpen] = useState(false);
    const panelRef = useRef(null);
    const triggerRef = useRef(null);
    const rafRef = useRef(null);
    const count = activeCount ?? activeFilters.length;

    const chips = useMemo(
        () => activeFilters.filter((filter) => filter?.label),
        [activeFilters],
    );

    const close = () => {
        setOpen(false);
        window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
    };

    const openDrawer = () => setOpen(true);
    const apply = () => {
        onApply?.();
        close();
    };

    useLayoutEffect(() => {
        if (!open) return undefined;

        const previousInert = [];
        let branch = panelRef.current?.closest('.app-filter-drawer');
        // Keep the inline drawer active while isolating every background
        // branch. Refresh after renders to include newly added filter chips.
        while (branch && branch !== document.body) {
            const parent = branch.parentElement;
            if (!parent) break;
            [...parent.children].forEach((sibling) => {
                if (sibling === branch || !(sibling instanceof HTMLElement)) return;
                previousInert.push([sibling, sibling.inert]);
                sibling.inert = true;
            });
            branch = parent;
        }
        return () => {
            previousInert.forEach(([element, wasInert]) => { element.inert = wasInert; });
        };
    });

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
        if (!open) return undefined;

        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        rafRef.current = window.requestAnimationFrame(() => {
            const refTarget = shortcutFocusRef?.current;
            const selectorTarget = shortcutFocusSelector
                ? panelRef.current?.querySelector(shortcutFocusSelector)
                : null;
            const preferredTarget = selectorTarget
                || (refTarget && panelRef.current?.contains(refTarget) ? refTarget : null);
            const target = preferredTarget || panelRef.current?.querySelector(FOCUSABLE);
            target?.focus({ preventScroll: true });
        });

        const onKeyDown = (event) => {
            if (event.key === 'Escape') {
                if (event.defaultPrevented) return;
                event.preventDefault();
                close();
                return;
            }
            if (event.key !== 'Tab' || !panelRef.current) return;
            const focusable = [...panelRef.current.querySelectorAll(FOCUSABLE)];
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

        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.cancelAnimationFrame(rafRef.current);
            window.removeEventListener('keydown', onKeyDown);
            document.body.style.overflow = previousOverflow;
        };
    }, [open, shortcutFocusRef, shortcutFocusSelector]);

    return (
        <section className={['app-filter-bar', className].filter(Boolean).join(' ')}>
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
                    <button type="button" className="app-filter-drawer__backdrop" onClick={close} aria-label="Close filters" />
                    <div className="app-filter-drawer__panel" ref={panelRef}>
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
