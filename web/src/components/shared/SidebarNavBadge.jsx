/* SidebarNavBadge — tiny numeric overlay badge for sidebar nav items.
 *
 * Renders NOTHING when count <= 0 (so callers can pass dynamic counts
 * unconditionally without a wrapper guard). When count >= 99 the badge
 * displays "99+" to keep width bounded.
 *
 * Props
 *   count    — number; required. <=0 returns null.
 *   tone     — 'warn' | 'danger' | 'info' | 'success' (default 'warn').
 *   srLabel  — accessible string describing the count, e.g. "47 pending
 *              approvals". Falls back to "<count> items".
 *   className — optional extra class.
 *
 * Styling lives in globals.css under .sidebar-nav-badge[data-tone=...]
 * — keeps the component a pure CSS pill. The badge is `margin-left: auto`
 * so a flex parent (sb-link / sb-group-head) drops it on the right rail
 * without needing layout changes.
 */
export const SidebarNavBadge = ({
    count,
    tone = 'warn',
    srLabel,
    className = '',
}) => {
    const num = Number(count) || 0;
    if (num <= 0) return null;

    const display = num >= 99 ? '99+' : String(num);
    const label = srLabel || `${num} ${num === 1 ? 'item' : 'items'}`;
    const cls = ['sidebar-nav-badge', className].filter(Boolean).join(' ');

    return (
        <span
            className={cls}
            data-tone={tone}
            aria-label={label}
            role="status"
        >
            <span aria-hidden="true">{display}</span>
        </span>
    );
};

export default SidebarNavBadge;
