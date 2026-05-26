import { useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { IconX } from '../ui/Icons.jsx';

/* BulkActionBar — sticky action shelf that surfaces when ≥1 row is
 * selected. Used by vendor catalog bulk submit, approval bulk approve /
 * reject / delete, and any other multi-select flow.
 *
 * Props
 *   selected         — Set<id> | Array<id>. Component normalises both;
 *                      auto-hides when empty.
 *   actions          — Array<{
 *                          key, label, icon?, variant?, onClick(ids[]),
 *                          disabled?, loading?, title?
 *                      }>. variant ∈ 'primary' | 'secondary' | 'danger'
 *                      (default 'secondary').
 *   onClear          — () => void. Called when "Clear" link is pressed.
 *   totalAvailable   — optional number. When provided we render
 *                      "X of Y selected" instead of "X selected".
 *   position         — 'bottom' (default) | 'top'.
 *   className        — extra class hook for page-specific overrides.
 *   children         — optional ReactNode rendered between the count and
 *                      the action buttons (e.g. inline summary).
 *
 * The bar exits cleanly via AnimatePresence; consumers don't need to
 * unmount it manually. Mobile (<640px) stacks actions vertically with
 * full-width buttons.
 */
export const BulkActionBar = ({
    selected,
    actions = [],
    onClear,
    totalAvailable,
    position = 'bottom',
    className = '',
    children,
}) => {
    const ids = useMemo(() => {
        if (!selected) return [];
        if (selected instanceof Set) return [...selected];
        if (Array.isArray(selected)) return selected;
        return [];
    }, [selected]);

    const count = ids.length;
    const visible = count > 0;
    const cls = [
        'bulk-action-bar',
        `bulk-action-bar--${position}`,
        className,
    ].filter(Boolean).join(' ');

    return (
        <AnimatePresence>
            {visible && (
                <motion.div
                    className={cls}
                    role="region"
                    aria-label={`${count} selected`}
                    initial={{ opacity: 0, y: position === 'top' ? -16 : 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: position === 'top' ? -16 : 16 }}
                    transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
                >
                    <div className="bulk-action-bar__inner glass">
                        <div className="bulk-action-bar__lead">
                            <span className="bulk-action-bar__count">
                                <strong>{count}</strong>
                                {typeof totalAvailable === 'number'
                                    ? ` of ${totalAvailable} selected`
                                    : ' selected'}
                            </span>
                            {onClear && (
                                <button
                                    type="button"
                                    className="bulk-action-bar__clear"
                                    onClick={onClear}
                                    aria-label="Clear selection"
                                >
                                    <IconX size={11} /> Clear
                                </button>
                            )}
                        </div>

                        {children && (
                            <div className="bulk-action-bar__slot">{children}</div>
                        )}

                        <div className="bulk-action-bar__actions">
                            {actions.map((a) => {
                                const variant = a.variant || 'secondary';
                                return (
                                    <button
                                        key={a.key}
                                        type="button"
                                        className={`bulk-action-bar__btn is-${variant}`}
                                        onClick={() => a.onClick?.(ids)}
                                        disabled={a.disabled || a.loading}
                                        aria-busy={a.loading || undefined}
                                        title={a.title || a.label}
                                    >
                                        {a.icon && (
                                            <span className="bulk-action-bar__btn-icon" aria-hidden>
                                                {a.icon}
                                            </span>
                                        )}
                                        <span>{a.loading ? 'Working…' : a.label}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};

export default BulkActionBar;
