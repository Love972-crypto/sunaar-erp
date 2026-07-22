import { api } from './client.js';

const qs = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

/* Target vs Achievement API. See /docs/target-vs-achievement.md */
export const targetsApi = {
    heads:    ()        => api.get('/targets/heads').then(r => r.data),
    branches: ()        => api.get('/targets/branches').then(r => r.data),
    schemes:  ()        => api.get('/targets/schemes').then(r => r.data),

    dashboard: (month)  => api.get(`/targets/dashboard${qs({ month })}`, { timeout: 60_000 }).then(r => r.data),

    store:     (month)        => api.get(`/targets/store${qs({ month })}`).then(r => r.data),
    saveStore: (month, rows)  => api.put('/targets/store', { month, rows }).then(r => r.data),

    rso:       (month, page, perPage, q) => api.get(`/targets/rso${qs({ month, page, perPage, q })}`).then(r => r.data),
    saveRso:   (month, rows)  => api.put('/targets/rso', { month, rows }).then(r => r.data),
    rsoMissing:   (month, page)         => api.get(`/targets/rso-missing${qs({ month, page })}`).then(r => r.data),
    rsoUntargeted:(month, status, page) => api.get(`/targets/rso-untargeted${qs({ month, status, page })}`).then(r => r.data),
    setRsoActive: (rso_key, is_active, rso_name) =>
        api.post('/targets/rso-status', { rso_key, is_active, rso_name }).then(r => r.data),

    incentivePayout: (month, live, staffClass) => api.get(`/targets/incentive-payout${qs({ month, live: live ? 1 : undefined, staff_class: staffClass && staffClass !== 'rso' ? staffClass : undefined })}`, { timeout: 60_000 }).then(r => r.data),
    finalizeIncentive: (month, staffClass) => api.post('/targets/incentive-finalize', { month, staff_class: staffClass && staffClass !== 'rso' ? staffClass : undefined }, { timeout: 60_000 }).then(r => r.data),
    incentive:     (month)         => api.get(`/targets/incentive${qs({ month })}`).then(r => r.data),
    saveIncentive: (month, config) => api.put('/targets/incentive', { month, config }).then(r => r.data),
    /* staff incentive config — SM / FM / Other Staff (Sale/Diamond/Antique/Kitty slabs) */
    staffIncentive:     (month, staffClass)         => api.get(`/targets/staff-incentive${qs({ month, staff_class: staffClass })}`).then(r => r.data),
    saveStaffIncentive: (month, staffClass, config) => api.put('/targets/staff-incentive', { month, staff_class: staffClass, config }).then(r => r.data),
    /* scoring config (Phase 3) — RSO / SM / FM scorecard params + payout slabs */
    scoring:     (month, staffClass)         => api.get(`/targets/scoring${qs({ month, staff_class: staffClass })}`).then(r => r.data),
    saveScoring: (month, staffClass, config) => api.put('/targets/scoring', { month, staff_class: staffClass, config }).then(r => r.data),
    incentiveSpecialTemplate: () => api.get('/targets/incentive/special-template', { responseType: 'blob' }).then(r => r.data),
    incentiveSpecialImport:   (file) => {
        const fd = new FormData(); fd.append('file', file);
        return api.post('/targets/incentive/special-import', fd, { timeout: 60_000 }).then(r => r.data);
    },

    copy:   (fromMonth, toMonth) => api.post('/targets/copy', { from_month: fromMonth, to_month: toMonth }).then(r => r.data),
    lock:   (month) => api.post('/targets/lock',   { month }).then(r => r.data),
    unlock: (month) => api.post('/targets/unlock', { month }).then(r => r.data),
    clearStore: (month) => api.post('/targets/store/clear', { month }).then(r => r.data),
    clearRso:   (month) => api.post('/targets/rso/clear',   { month }).then(r => r.data),

    /* Excel — template (blob) + import (multipart). */
    storeTemplate: ()           => api.get('/targets/store/template', { responseType: 'blob' }).then(r => r.data),
    rsoTemplate:   (month)      => api.get(`/targets/rso/template${qs({ month })}`, { responseType: 'blob' }).then(r => r.data),
    storeImport:   (month, file) => {
        const fd = new FormData(); fd.append('month', month); fd.append('file', file);
        return api.post('/targets/store/import', fd, { timeout: 60_000 }).then(r => r.data);
    },
    rsoImport:     (month, file) => {
        const fd = new FormData(); fd.append('month', month); fd.append('file', file);
        return api.post('/targets/rso/import', fd, { timeout: 60_000 }).then(r => r.data);
    },
};

/* Trigger a browser download from a Blob. */
export const downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click();
    a.remove(); URL.revokeObjectURL(url);
};
