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
    status:  (month)   => api.get(`/kitty/status${qs({ month })}`).then(r => r.data),
    schemes: ()        => api.get('/kitty/schemes').then(r => r.data),

    config:     (month)                  => api.get(`/kitty/config${qs({ month })}`).then(r => r.data),
    /* PUT /kitty/config in the W1-08 contract: perScheme is a LIST of
       { scheme_name, prematured_inst_no } (the retired object form is refused
       with 422 CUTOFFS_NOT_LOADED), and expected_fingerprint is the fingerprint
       GET /kitty/config returned for the copy the draft was seeded from — a
       stale one is answered 409 CUTOFFS_CHANGED with body.latest and nothing is
       written. The reply lists every value the API clamped in `adjusted`. */
    saveConfig: (month, same, perScheme, expectedFingerprint) => api.put('/kitty/config', {
        month,
        same,
        perScheme: (Array.isArray(perScheme) ? perScheme : []).map((row) => ({
            scheme_name: row?.scheme_name,
            prematured_inst_no: row?.prematured_inst_no,
        })),
        expected_fingerprint: expectedFingerprint ?? null,
    }).then(r => r.data),

    syncCurrent: ()      => api.post('/kitty/sync-current', {}, { timeout: SYNC_TIMEOUT_MS }).then(r => r.data),
    syncMonth:   (month) => api.post('/kitty/sync-month', { month }, { timeout: SYNC_TIMEOUT_MS }).then(r => r.data),
    backfill:    (fromMonth, toMonth, force) =>
        api.post('/kitty/backfill', { fromMonth, toMonth, force }).then(r => r.data),
};
