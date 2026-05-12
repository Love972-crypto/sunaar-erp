import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { authApi } from '../api/auth.js';

const AuthContext = createContext(null);

const readUser = () => {
    try { return JSON.parse(localStorage.getItem('sunaar.user') || 'null'); }
    catch { return null; }
};

export const AuthProvider = ({ children }) => {
    const [user, setUser]       = useState(readUser);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const token = localStorage.getItem('sunaar.token');
        if (!token) { setLoading(false); return; }
        authApi.me()
            .then(({ user }) => {
                setUser(user);
                localStorage.setItem('sunaar.user', JSON.stringify(user));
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
