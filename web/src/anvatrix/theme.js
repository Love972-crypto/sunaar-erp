import { createContext, useContext, useEffect, useState } from 'react';

export function useMedia(query) {
    /* No matchMedia (server or test render) reads as "does not match". */
    const [matches, setMatches] = useState(() => (
        typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false
    ));
    useEffect(() => {
        if (typeof window.matchMedia !== 'function') return undefined;
        const media = window.matchMedia(query);
        const onChange = () => setMatches(media.matches);
        onChange();
        media.addEventListener('change', onChange);
        return () => media.removeEventListener('change', onChange);
    }, [query]);
    return matches;
}

export const THEME_KEY = 'sunaar-theme';

export const DEFAULT_THEME = 'light';

/* The saved theme is a per-viewer convenience. In a private window, with site
   data blocked, or where storage is disabled, merely touching localStorage
   throws — so every read and write is guarded and the app falls back to the
   default theme instead of crashing on load. */
export function readTheme() {
    if (typeof window === 'undefined') return DEFAULT_THEME;
    let saved = null;
    try {
        saved = window.localStorage.getItem(THEME_KEY);
    } catch {
        return DEFAULT_THEME;
    }
    return saved === 'dark' || saved === 'ai' || saved === 'light' ? saved : DEFAULT_THEME;
}

export function saveTheme(next) {
    if (typeof window === 'undefined') return false;
    try {
        window.localStorage.setItem(THEME_KEY, next);
        return true;
    } catch {
        return false;
    }
}

export function useTheme() {
    const [theme, setThemeState] = useState(readTheme);
    const setTheme = (next) => {
        setThemeState(next);
        saveTheme(next);
    };
    return [theme, setTheme];
}

export const PortalContext = createContext(null);

export function usePortalNode() {
    return useContext(PortalContext);
}

/** Page content can fill Shell's phone ax-actionbar (above ax-bottomnav). */
export const ShellPhoneActionContext = createContext(null);

export function useShellPhoneAction() {
    return useContext(ShellPhoneActionContext);
}
