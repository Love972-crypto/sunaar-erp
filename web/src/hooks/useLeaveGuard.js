import React from 'react';

/* The shared in-app leave guard. The target editors (Set Showroom Targets,
   Set RSO Targets, Set RSO Incentive, Kitty Schemes, Set Staff Incentive, Set
   Scoring) reach it through the re-export in pages/targets/targetEditorModel.js;
   other pages (Scheme Calling) import it from here. */

/** While `active` (a dirty draft), warn on tab close/reload and route in-app
 *  link clicks through `onNavigate(path)` so the page can ask first. With
 *  nothing unsaved, links are never held — not even while a sync, import or
 *  backfill runs, because that job keeps running on the server. */
export const useLeaveGuard = ({ active, onNavigate }) => {
    const navigateRef = React.useRef(onNavigate);
    navigateRef.current = onNavigate;
    React.useEffect(() => {
        const unload = (event) => {
            if (!active) return;
            event.preventDefault();
            event.returnValue = '';
        };
        const link = (event) => {
            if (!active || event.defaultPrevented || event.button !== 0
                || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            const anchor = event.target.closest?.('a[href]');
            if (!anchor || anchor.hasAttribute('download') || anchor.target === '_blank') return;
            const destination = new URL(anchor.href, window.location.href);
            if (!['http:', 'https:'].includes(destination.protocol) || destination.origin !== window.location.origin
                || (destination.pathname === window.location.pathname && destination.search === window.location.search)) return;
            event.preventDefault();
            event.stopPropagation();
            navigateRef.current?.(`${destination.pathname}${destination.search}${destination.hash}`);
        };
        window.addEventListener('beforeunload', unload);
        document.addEventListener('click', link, true);
        return () => {
            window.removeEventListener('beforeunload', unload);
            document.removeEventListener('click', link, true);
        };
    }, [active]);
};
