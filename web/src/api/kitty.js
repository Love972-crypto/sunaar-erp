import { api } from './client.js';

const qs = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

// Kitty sync can run the SP several times (one per distinct cutoff) → allow a
// generous timeout, same as Reports.
const SYNC_TIMEOUT_MS = 10 * 60 * 1000;

/* Kitty pipeline admin API. See backend/db/kitty-schema.sql + project_kitty_pipeline. */
export const kittyApi = {
    status:  ()        => api.get('/kitty/status').then(r => r.data),
    schemes: ()        => api.get('/kitty/schemes').then(r => r.data),

    config:     (month)                  => api.get(`/kitty/config${qs({ month })}`).then(r => r.data),
    saveConfig: (month, same, perScheme) => api.put('/kitty/config', { month, same, perScheme }).then(r => r.data),

    syncCurrent: ()      => api.post('/kitty/sync-current', {}, { timeout: SYNC_TIMEOUT_MS }).then(r => r.data),
    syncMonth:   (month) => api.post('/kitty/sync-month', { month }, { timeout: SYNC_TIMEOUT_MS }).then(r => r.data),
    backfill:    (fromMonth, toMonth, force) =>
        api.post('/kitty/backfill', { fromMonth, toMonth, force }).then(r => r.data),
};
