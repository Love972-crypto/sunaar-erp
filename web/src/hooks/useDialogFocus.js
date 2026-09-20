import { useEffect, useRef } from 'react';

const FOCUSABLE = 'button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])';
const dialogs = [];
const isolated = new Map();
let originalOverflow;
const usable = (element) => element?.isConnected && !element.disabled
    && !element.closest('[inert]') && element.getClientRects().length > 0
    && getComputedStyle(element).visibility !== 'hidden';

function isolateTopDialog() {
    for (const [element, original] of isolated) element.inert = original;
    isolated.clear();
    let branch = dialogs.at(-1);
    while (branch?.parentElement) {
        for (const sibling of branch.parentElement.children) {
            // Scrims remain pointer-operable; their dialog has a keyboard close.
            if (sibling === branch || sibling.getAttribute('aria-hidden') === 'true'
                || ['SCRIPT', 'STYLE', 'LINK'].includes(sibling.tagName)) continue;
            isolated.set(sibling, sibling.inert);
            sibling.inert = true;
        }
        if (branch.parentElement === document.body) break;
        branch = branch.parentElement;
    }
}

// One keyboard owner for nested drawers/dialogs. Hidden controls cannot become
// tab stops, and closing a nested dialog restores focus inside its parent.
export function useDialogFocus({ open, containerRef, onClose, initialFocusRef, fallbackFocusRef, busy = false }) {
    const options = useRef({ onClose, initialFocusRef, fallbackFocusRef, busy });
    options.current = { onClose, initialFocusRef, fallbackFocusRef, busy };
    useEffect(() => {
        if (!open || !containerRef.current) return undefined;
        const owner = containerRef.current;
        const captured = document.activeElement;
        if (!dialogs.length) {
            originalOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
        }
        dialogs.push(owner);
        isolateTopDialog();
        const candidates = () => [...owner.querySelectorAll(FOCUSABLE)].filter(usable);
        const frame = requestAnimationFrame(() => {
            if (dialogs.at(-1) !== owner) return;
            const requested = options.current.initialFocusRef?.current;
            (usable(requested) ? requested : candidates()[0] || owner).focus({ preventScroll: true });
        });
        const onKey = (event) => {
            if (dialogs.at(-1) !== owner || event.defaultPrevented || event.isComposing) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                if (!options.current.busy) options.current.onClose?.();
                return;
            }
            if (event.key !== 'Tab') return;
            const items = candidates();
            const first = items[0];
            const last = items.at(-1);
            if (!first) {
                event.preventDefault();
                owner.focus({ preventScroll: true });
            } else if (!owner.contains(document.activeElement)
                || (event.shiftKey && (document.activeElement === first || document.activeElement === owner))
                || (!event.shiftKey && document.activeElement === last)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus({ preventScroll: true });
            }
        };
        window.addEventListener('keydown', onKey);
        return () => {
            cancelAnimationFrame(frame);
            window.removeEventListener('keydown', onKey);
            const wasTop = dialogs.at(-1) === owner;
            const index = dialogs.lastIndexOf(owner);
            if (index >= 0) dialogs.splice(index, 1);
            isolateTopDialog();
            if (!dialogs.length) document.body.style.overflow = originalOverflow;
            requestAnimationFrame(() => {
                if (!wasTop) return;
                const target = usable(captured) ? captured : options.current.fallbackFocusRef?.current;
                if (usable(target) && (!dialogs.length || dialogs.at(-1).contains(target))) target.focus({ preventScroll: true });
            });
        };
    }, [open, containerRef]);
}
