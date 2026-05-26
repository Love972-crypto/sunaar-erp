import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { authApi } from '../api/auth.js';

const AuthContext = createContext(null);

const readUser = () => {
    try { return JSON.parse(localStorage.getItem('sunaar.user') || 'null'); }
    catch { return null; }
};

/* ── Security guard ─────────────────────────────────────────────────────
   Detects role/account_type drift between the cached user and a fresh
   /me response. If the role or account_type ever changes for the same
   session — i.e. without an explicit logout + login — we treat it as a
   hostile state (cache poisoning, cross-tab pollution, backend bug) and
   force a hard reset. This is the line of defence against the "I am
   Inventory but clicked something and got switched to Vendor" class of
   bug. */
const isHostileRoleSwitch = (prev, next) => {
    if (!prev || !next) return false;
    /* Same id is required for same-session continuity. Different ids =
       legitimately a different user, which can only happen via login() —
       not via /me. So a same-token /me returning a different account_type
       or role is ALWAYS hostile. */
    if (prev.account_type && next.account_type && prev.account_type !== next.account_type) return true;
    if (prev.role && next.role && prev.role !== next.role) return true;
    return false;
};

const hardReset = (reason) => {
    console.warn('[auth] hard reset:', reason);
    try {
        localStorage.removeItem('sunaar.token');
        localStorage.removeItem('sunaar.user');
    } catch (_) { /* swallow */ }
    /* Bypass React Router: a hard navigation guarantees every in-memory
       context (cart, live events, etc.) is torn down, eliminating any
       chance of residual vendor-state leaking into the next session. */
    if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.location.assign('/login');
    }
};

export const AuthProvider = ({ children }) => {
    const [user, setUser]       = useState(readUser);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const token = localStorage.getItem('sunaar.token');
        if (!token) { setLoading(false); return; }
        /* Snapshot the cached user BEFORE the /me round-trip so we can
           compare against the freshly-fetched user and detect any drift. */
        const cached = readUser();
        authApi.me()
            .then(({ user: fresh }) => {
                if (isHostileRoleSwitch(cached, fresh)) {
                    hardReset(`role/account_type drift: ${cached?.account_type}/${cached?.role} → ${fresh?.account_type}/${fresh?.role}`);
                    setUser(null);
                    return;
                }
                setUser(fresh);
                localStorage.setItem('sunaar.user', JSON.stringify(fresh));
            })
            .catch(() => {
                localStorage.removeItem('sunaar.token');
                localStorage.removeItem('sunaar.user');
                setUser(null);
            })
            .finally(() => setLoading(false));
    }, []);

    const login = useCallback(async (credentials) => {
        const { token, user } = await authApi.login(credentials);
        localStorage.setItem('sunaar.token', token);
        localStorage.setItem('sunaar.user',  JSON.stringify(user));
        setUser(user);
        return user;
    }, []);

    const logout = useCallback(() => {
        localStorage.removeItem('sunaar.token');
        localStorage.removeItem('sunaar.user');
        setUser(null);
    }, []);

    return (
        <AuthContext.Provider value={{ user, loading, login, logout }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const ctx = useContext(AuthContext);
    if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
    return ctx;
};
