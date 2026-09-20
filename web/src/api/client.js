import axios from 'axios';
import { queryClient } from './queryClient.js';

const baseURL = import.meta.env.VITE_API_BASE_URL || '/api';

export const api = axios.create({
    baseURL,
    timeout: 20_000,
});

api.interceptors.request.use((config) => {
    const token = localStorage.getItem('sunaar.token');
    if (token) config.headers.Authorization = `Bearer ${token}`;
    return config;
});

api.interceptors.response.use(
    (r) => r,
    (err) => {
        if (err.response?.status === 401 && !err.config?.url?.includes('/auth/login')) {
            const currentToken = localStorage.getItem('sunaar.token');
            const sentAuthorization = err.config?.headers?.get?.('Authorization') || err.config?.headers?.Authorization;
            // An old request can finish after a different login. Its 401 must
            // never revoke the newly established session.
            if (currentToken && sentAuthorization !== `Bearer ${currentToken}`) return Promise.reject(err);
            queryClient.clear();
            localStorage.removeItem('sunaar.token');
            localStorage.removeItem('sunaar.user');
            if (location.pathname !== '/login') location.assign('/login');
        }
        return Promise.reject(err);
    }
);
