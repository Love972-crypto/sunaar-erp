import { createContext, useContext, useEffect, useState } from 'react';

export function useMedia(query) {
    const [matches, setMatches] = useState(() => (
        typeof window !== 'undefined' ? window.matchMedia(query).matches : false
    ));
    useEffect(() => {
        const media = window.matchMedia(query);
        const onChange = () => setMatches(media.matches);
        onChange();
        media.addEventListener('change', onChange);
        return () => media.removeEventListener('change', onChange);
    }, [query]);
    return matches;
}

export const THEME_KEY = 'sunaar-theme';

export function readTheme() {
    if (typeof window === 'undefined') return 'light';
    const saved = window.localStorage.getItem(THEME_KEY);
    return saved === 'dark' || saved === 'ai' || saved === 'light' ? saved : 'light';
}

export function useTheme() {
    const [theme, setThemeState] = useState(readTheme);
    const setTheme = (next) => {
        setThemeState(next);
        window.localStorage.setItem(THEME_KEY, next);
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
