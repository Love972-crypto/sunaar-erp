import { useEffect, useState } from 'react';

/* The one compact-view breakpoint, shared.
 *
 * Under 768px the app switches from tables and grids to cards and tab groups:
 * AppDataTable's card view, the Main Dashboard's three period cards as one tab
 * group, ShowroomTargetTable's expanded showroom as one compact card, and the
 * Kitty section as one card instead of four (D-Main-Dashboard-mobile-39-15,
 * -39-6). It was written out three times; the owner's 20-Sep answer says one
 * shared viewport hook serves them all
 * (docs/implementation/OWNER_DECISIONS_2026-09-14.md:164).
 *
 * 47.9375rem is 767px at the 16px root, so it is the inclusive twin of the
 * `@media (max-width: 767px)` blocks the stylesheets use. Server rendering and
 * a browser without matchMedia read as NOT compact, which is the desktop
 * layout — the same default the three copies had. */
export const COMPACT_QUERY = '(max-width: 47.9375rem)';

export const useCompactView = () => {
    const [compact, setCompact] = useState(() => (
        typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia(COMPACT_QUERY).matches
    ));
    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
        const media = window.matchMedia(COMPACT_QUERY);
        const onChange = (event) => setCompact(event.matches);
        setCompact(media.matches);
        if (typeof media.addEventListener === 'function') {
            media.addEventListener('change', onChange);
            return () => media.removeEventListener('change', onChange);
        }
        media.addListener?.(onChange);
        return () => media.removeListener?.(onChange);
    }, []);
    return compact;
};
