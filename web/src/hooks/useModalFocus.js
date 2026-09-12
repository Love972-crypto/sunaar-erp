import { useLayoutEffect, useRef } from 'react';

const FOCUSABLE = 'button, input:not([type="hidden"]), select, textarea, a[href], [tabindex]';
const layers = [];
const inertValues = new Map();
let previousOverflow;

const usable = (element) => element?.isConnected
    && !element.disabled && !element.closest('[inert]')
    && element.getClientRects().length > 0
    && getComputedStyle(element).visibility !== 'hidden';

const targets = (surface) => [...surface.querySelectorAll(FOCUSABLE)]
    .filter((element) => element.tabIndex >= 0 && usable(element));

function isolateTopLayer() {
    inertValues.forEach((value, element) => { element.inert = value; });
    inertValues.clear();
    const surface = layers.at(-1)?.surface;
    let branch = surface?.closest('[data-modal-layer]') || surface;
    while (branch && branch !== document.body) {
        const parent = branch.parentElement;
        if (!parent) break;
        [...parent.children].forEach((sibling) => {
            if (sibling === branch || !(sibling instanceof HTMLElement)) return;
            inertValues.set(sibling, sibling.inert);
            sibling.inert = true;
        });
        branch = parent;
    }
}

/** Shared modal keyboard, background and focus lifecycle. Nested dropdowns
 * consume Escape first; only the top modal can dismiss or cycle focus. */
export function useModalFocus({ open, surfaceRef, onClose, busy = false, initialFocusRef, fallbackFocusRef }) {
    const current = useRef({ onClose, busy, initialFocusRef, fallbackFocusRef });
    useLayoutEffect(() => { current.current = { onClose, busy, initialFocusRef, fallbackFocusRef }; });

    useLayoutEffect(() => {
        const surface = surfaceRef.current;
        if (!open || !surface) return undefined;
        const captured = document.activeElement;
        const layer = { surface };
        if (!layers.length) {
            previousOverflow = document.body.style.overflow;
            document.body.style.overflow = 'hidden';
        }
        layers.push(layer);
        isolateTopLayer();

        const focusFirst = () => {
            if (layers.at(-1) !== layer) return;
            const preferred = current.current.initialFocusRef?.current;
            const target = usable(preferred) && surface.contains(preferred)
                ? preferred : targets(surface)[0] || surface;
            target.focus({ preventScroll: true });
        };
        const frame = requestAnimationFrame(focusFirst);
        // Browsers can silently drop focus to BODY when a submit button is
        // disabled for a save, or when the focused field is removed.
        const observer = new MutationObserver(() => {
            if (layers.at(-1) !== layer) return;
            const active = document.activeElement;
            if (!surface.contains(active) || !usable(active)) focusFirst();
        });
        observer.observe(surface, {
            subtree: true,
            childList: true,
            attributes: true,
            attributeFilter: ['disabled', 'hidden', 'aria-hidden', 'inert'],
        });
        const onKey = (event) => {
            if (layers.at(-1) !== layer || event.defaultPrevented) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                if (!current.current.busy) current.current.onClose?.();
            } else if (event.key === 'Tab') {
                const focusable = targets(surface);
                const first = focusable[0];
                const last = focusable.at(-1);
                if (!first) {
                    event.preventDefault();
                    surface.focus({ preventScroll: true });
                } else if (document.activeElement === surface || !surface.contains(document.activeElement)
                    || (event.shiftKey && document.activeElement === first)
                    || (!event.shiftKey && document.activeElement === last)) {
                    event.preventDefault();
                    (event.shiftKey ? last : first).focus({ preventScroll: true });
                }
            }
        };
        const onFocus = (event) => {
            if (layers.at(-1) === layer && !surface.contains(event.target)) focusFirst();
        };
        window.addEventListener('keydown', onKey);
        document.addEventListener('focusin', onFocus);
        return () => {
            observer.disconnect();
            cancelAnimationFrame(frame);
            window.removeEventListener('keydown', onKey);
            document.removeEventListener('focusin', onFocus);
            const wasTop = layers.at(-1) === layer;
            layers.splice(layers.indexOf(layer), 1);
            isolateTopLayer();
            if (!layers.length) document.body.style.overflow = previousOverflow;
            if (wasTop) requestAnimationFrame(() => {
                const target = usable(captured) ? captured : current.current.fallbackFocusRef?.current;
                const top = layers.at(-1)?.surface;
                if (usable(target) && (!top || top.contains(target))) target.focus({ preventScroll: true });
            });
        };
    }, [open, surfaceRef]);
}
