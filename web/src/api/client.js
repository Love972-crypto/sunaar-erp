import axios from 'axios';
import { queryClient } from './queryClient.js';
import { clearDailyLogin, expireDailySession, isAndroidSession } from '../utils/dailySession.js';

const baseURL = import.meta.env?.VITE_API_BASE_URL || '/api';

export const api = axios.create({
    baseURL,
    timeout: 20_000,
});

const publicAuthPaths = new Set(['/auth/login', '/auth/forgot-password', '/auth/verify-otp', '/auth/reset-password']);

// Used by axios and by training's PDF/keepalive transports, which set their
// own headers. A wake-up request can run before the visibility event or timer.
export function requestToken() {
    expireDailySession();
    const token = localStorage.getItem('sunaar.token');
    if (!token && isAndroidSession()) throw new axios.CanceledError('Sign in to continue.');
    return token;
}

function checkResponseSession(config) {
    if (!isAndroidSession() || !config || publicAuthPaths.has(config.url) || config.url === '/auth/logout') return;
    const sent = config.headers?.get?.('Authorization') || config.headers?.Authorization;
    if (sent !== `Bearer ${requestToken()}`) throw new axios.CanceledError('This response belongs to an earlier session.');
}

api.interceptors.request.use((config) => {
    // Recovery and sign-in are public. Manual logout carries the token
    // explicitly captured before AuthProvider cleared this device's storage.
    if (isAndroidSession() && (publicAuthPaths.has(config.url) || config.url === '/auth/logout')) return config;
    const token = requestToken();
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
});

api.interceptors.response.use(
    (response) => {
        checkResponseSession(response.config);
        return response;
    },
    (err) => {
        checkResponseSession(err.config);
        if (err.response?.status === 401 && !err.config?.url?.includes('/auth/login')) {
            const currentToken = localStorage.getItem('sunaar.token');
            const sentAuthorization = err.config?.headers?.get?.('Authorization') || err.config?.headers?.Authorization;
            // An old request can finish after a different login. Its 401 must
            // never revoke the newly established session.
            if (currentToken && sentAuthorization !== `Bearer ${currentToken}`) return Promise.reject(err);
            queryClient.clear();
            localStorage.removeItem('sunaar.token');
            localStorage.removeItem('sunaar.user');
            clearDailyLogin();
            if (location.pathname !== '/login') location.assign('/login');
        }
        return Promise.reject(err);
    }
);
