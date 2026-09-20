import { api } from './client.js';

export const authApi = {
    login:          (data) => api.post('/auth/login',           data).then(r => r.data),
    forgotPassword: (data) => api.post('/auth/forgot-password', data).then(r => r.data),
    verifyOtp:      (data) => api.post('/auth/verify-otp',      data).then(r => r.data),
    resetPassword:  (data) => api.post('/auth/reset-password',  data).then(r => r.data),
    me:             ()     => api.get( '/auth/me'                  ).then(r => r.data),
    /* Ends every session for the account, on every device (204, no body).
       AuthContext removes the stored token before this request is sent, so
       the token travels explicitly. A short timeout keeps sign-out from
       waiting on a dead network; the browser is already signed out. */
    logout:         (token) => api.post('/auth/logout', null, {
        timeout: 5_000,
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    }).then(() => undefined),
};
