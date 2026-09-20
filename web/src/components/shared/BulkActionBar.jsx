import { useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { IconX } from '../ui/Icons.jsx';
import { AppButton } from './AppButton.jsx';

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
 *                      }>. variant ∈ 'primary' | 'secondary' | 'danger' |
 *                      'ghost' (default 'secondary'). Every action renders
 *                      as the shared AppButton, so loading keeps the label
 *                      width, shows the spinner, sets aria-busy and disables
 *                      the button; mobile gets the 44px touch target.
 *   onClear          — () => void. Called when "Clear" is pressed.
 *   totalAvailable   — optional number. When provided we render
 *                      "X of Y selected" instead of "X selected".
 *   position         — 'bottom' (default) | 'top'.
 *   className        — extra class hook for page-specific overrides.
 *   children         — optional ReactNode rendered between the count and
 *                      the action buttons (e.g. inline summary).
 *
 * The bar exits cleanly via AnimatePresence; consumers don't need to
 * unmount it manually. The slide respects reduced motion through the
 * AppShell MotionConfig. Mobile (<640px) stacks actions vertically with
 * full-width buttons.
 */
const BUTTON_VARIANTS = new Set(['primary', 'secondary', 'danger', 'ghost']);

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
                                <AppButton
                                    variant="ghost"
                                    size="sm"
                                    className="bulk-action-bar__clear-button"
                                    icon={<IconX size={11} />}
                                    onClick={onClear}
                                    aria-label="Clear selection"
                                >
                                    Clear
                                </AppButton>
                            )}
                        </div>

                        {children && (
                            <div className="bulk-action-bar__slot">{children}</div>
                        )}

                        <div className="bulk-action-bar__actions">
                            {actions.map((a) => (
                                <AppButton
                                    key={a.key}
                                    variant={BUTTON_VARIANTS.has(a.variant) ? a.variant : 'secondary'}
                                    size="sm"
                                    className="bulk-action-bar__action"
                                    icon={a.icon}
                                    loading={Boolean(a.loading)}
                                    disabled={Boolean(a.disabled)}
                                    onClick={() => a.onClick?.(ids)}
                                    title={a.title || a.label}
                                >
                                    {a.label}
                                </AppButton>
                            ))}
                        </div>
                    </div>
                </motion.div>
            )}
        </AnimatePresence>
    );
};

export default BulkActionBar;
