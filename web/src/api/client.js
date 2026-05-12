import axios from 'axios';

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
            localStorage.removeItem('sunaar.token');
            localStorage.removeItem('sunaar.user');
            if (location.pathname !== '/login') location.assign('/login');
        }
        return Promise.reject(err);
    }
);
