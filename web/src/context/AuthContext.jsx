import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { authApi } from '../api/auth.js';
import { queryClient } from '../api/queryClient.js';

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
    if (prev.id != null && next.id != null && String(prev.id) !== String(next.id)) return true;
    if (prev.role && next.role && prev.role !== next.role) return true;
    return false;
};

const hardReset = (reason) => {
    queryClient.clear();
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
        let alive = true;

        /* Re-validate the session against the server. /me 401s when the JWT
           drifts from the DB (role / account_type / branch / emp code changed
           by an admin) — the axios interceptor then clears the token and
           redirects to /login. We run this on mount, on a 90s interval, and
           whenever the tab regains focus, so a user whose showroom is changed
           is signed out automatically (no manual reload needed). */
        const validate = (isInitial) => {
            const requestedToken = localStorage.getItem('sunaar.token');
            if (!requestedToken) {
                if (isInitial) {
                    queryClient.clear();
                    localStorage.removeItem('sunaar.user');
                    setUser(null);
                    setLoading(false);
                }
                return Promise.resolve();
            }
            const cached = readUser();
            return authApi.me()
                .then(({ user: fresh }) => {
                    if (!alive || localStorage.getItem('sunaar.token') !== requestedToken) return;
                    if (isHostileRoleSwitch(cached, fresh)) {
                        hardReset(`role/account_type drift: ${cached?.account_type}/${cached?.role} → ${fresh?.account_type}/${fresh?.role}`);
                        setUser(null);
                        return;
                    }
                    setUser(fresh);
                    localStorage.setItem('sunaar.user', JSON.stringify(fresh));
                })
                .catch(() => {
                    /* 401 (stale session) is handled globally by the axios
                       interceptor (clears token + → /login). Only force a
                       local clear on the INITIAL load; ignore transient
                       errors (503 / network) on periodic re-checks so a
                       Hostinger blip doesn't sign everyone out. */
                    if (isInitial && alive && localStorage.getItem('sunaar.token') === requestedToken) {
                        queryClient.clear();
                        localStorage.removeItem('sunaar.token');
                        localStorage.removeItem('sunaar.user');
                        setUser(null);
                    }
                })
                .finally(() => { if (isInitial && alive) setLoading(false); });
        };

        validate(true);
        const tick = () => { if (document.visibilityState === 'visible') validate(false); };
        const timer = setInterval(tick, 90_000);
        const onStorage = (event) => {
            if (event.key !== 'sunaar.token' && event.key !== null) return;
            if (event.key === 'sunaar.token' && event.oldValue === event.newValue) return;
            queryClient.clear();
            setUser(null);
            // A different tab changed account/session. Rebuild all providers
            // before rendering with that token; never reuse the prior cache.
            window.location.assign('/login');
        };
        document.addEventListener('visibilitychange', tick);
        window.addEventListener('storage', onStorage);
        return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', tick); window.removeEventListener('storage', onStorage); };
    }, []);

    const login = useCallback(async (credentials) => {
        const { token, user } = await authApi.login(credentials);
        queryClient.clear();
        localStorage.setItem('sunaar.token', token);
        localStorage.setItem('sunaar.user',  JSON.stringify(user));
        setUser(user);
        return user;
    }, []);

    /* Sign out on the server as well as in this browser. The server bumps the
       account's session version, so every copy of the token stops working:
       other tabs, other devices, a token that leaked into a URL. Clearing
       storage alone left all of those valid for up to 7 days.
       This browser signs out first and never waits on the network. Whatever
       the caller does next (AppShell navigates straight to /login) sees a
       signed-out app, and closing the tab mid-request cannot leave a usable
       token in storage. The request carries the captured token and is best
       effort: offline, or already signed out elsewhere, still signs this
       browser out. The returned promise settles when the request does. */
    const logout = useCallback(async () => {
        const token = localStorage.getItem('sunaar.token');
        queryClient.clear();
        localStorage.removeItem('sunaar.token');
        localStorage.removeItem('sunaar.user');
        setUser(null);
        if (!token) return;
        try {
            await authApi.logout(token);
        } catch (_) { /* best effort; local sign-out above already happened */ }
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
