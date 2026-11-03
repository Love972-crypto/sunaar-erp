import { api } from './client.js';

const qs = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

/* Every targets endpoint accepts a month only as exact YYYY-MM (a YYYY-MM-DD
   month is a 400). A full date is trimmed to its month here; anything else is
   sent as given so the server's validation message reaches the page. */
export const monthParam = (month) => {
    if (month === null || month === undefined || month === '') return undefined;
    const text = String(month).trim();
    const match = /^(\d{4}-(?:0[1-9]|1[0-2]))(?:-\d{2})?$/.exec(text);
    return match ? match[1] : text;
};

/* Showroom codes as the server normalizes them (trimmed, upper-case, unique,
   sorted), so equivalent selections share one query and one server cache key. */
export const showroomCodesParam = (codes) => {
    const list = (Array.isArray(codes) ? codes : String(codes ?? '').split(','))
        .map((code) => String(code).trim().toUpperCase()).filter(Boolean);
    return list.length ? [...new Set(list)].sort().join(',') : undefined;
};

/* A change reason joins the body only when one was typed. */
const withReason = (body, reason) => (typeof reason === 'string' && reason.trim() ? { ...body, reason } : body);

/* Target vs Achievement API. See /docs/target-vs-achievement.md */
export const targetsApi = {
    heads:    ()        => api.get('/targets/heads').then(r => r.data),
    branches: ()        => api.get('/targets/branches').then(r => r.data),
    schemes:  ()        => api.get('/targets/schemes').then(r => r.data),

    /* branchCodes scopes stores (and RSO rows) server-side; the reply carries
       selection { branchCodes, valid } and actualWindow { from, to, available }. */
    dashboard: (month, branchCodes) => api.get(`/targets/dashboard${qs({ month: monthParam(month), branchCodes: showroomCodesParam(branchCodes) })}`, { timeout: 60_000 }).then(r => r.data),

    store:     (month)        => api.get(`/targets/store${qs({ month: monthParam(month) })}`).then(r => r.data),
    saveStore: (month, rows)  => api.put('/targets/store', { month: monthParam(month), rows }).then(r => r.data),
    /* From Nov 2026 the showroom sale is Gold Plain + Diamond + Antique; these
       pick which Others categories still count (none by default). */
    saleScope:     (month)                 => api.get(`/targets/sale-scope${qs({ month: monthParam(month) })}`).then(r => r.data),
    saveSaleScope: (month, others, reason) => api.put('/targets/sale-scope', withReason({ month: monthParam(month), others }, reason)).then(r => r.data),

    rso:       (month, page, perPage, q) => api.get(`/targets/rso${qs({ month: monthParam(month), page, perPage, q })}`).then(r => r.data),
    saveRso:   (month, rows)  => api.put('/targets/rso', { month: monthParam(month), rows }).then(r => r.data),
    rsoMissing:   (month, page)         => api.get(`/targets/rso-missing${qs({ month: monthParam(month), page })}`).then(r => r.data),
    rsoUntargeted:(month, status, page) => api.get(`/targets/rso-untargeted${qs({ month: monthParam(month), status, page })}`).then(r => r.data),
    rsoRemoved: (month, page, q) => api.get(`/targets/rso-removed${qs({ month: monthParam(month), page, q })}`).then(r => r.data),
    setRsoRemoval: (month, rso_key, removed, reason, removal_version) =>
        api.post('/targets/rso-removal', { month: monthParam(month), rso_key, removed, reason, removal_version }).then(r => r.data),
    /* Hide / restore in the "no target set" alert. The reason (3-500
       characters) is required and recorded in the change history (U165). */
    setRsoActive: (rso_key, is_active, rso_name, reason) =>
        api.post('/targets/rso-status', { rso_key, is_active, rso_name, reason }).then(r => r.data),

    incentivePayout: (month, live, staffClass) => api.get(`/targets/incentive-payout${qs({ month: monthParam(month), live: live ? 1 : undefined, staff_class: staffClass && staffClass !== 'rso' ? staffClass : undefined })}`, { timeout: 60_000 }).then(r => r.data),
    finalizeIncentive: (month, staffClass) => api.post('/targets/incentive-finalize', { month: monthParam(month), staff_class: staffClass && staffClass !== 'rso' ? staffClass : undefined }, { timeout: 60_000 }).then(r => r.data),
    /* Owner 16-Oct-2026: a Super admin undoes one class's finalize of a month, so it is worked out live again.
       The reason (3-500 characters) is required and recorded in the change history (else 422 REASON_REQUIRED /
       REASON_TOO_LONG); 409 NOT_FINALIZED when that class's month holds no snapshot; 403 for anyone else.
       The class is sent exactly as Finalize sends it (the RSO payout names none). */
    unfinalizeIncentive: (month, staffClass, reason) => api.post('/targets/incentive-unfinalize', { month: monthParam(month), staff_class: staffClass && staffClass !== 'rso' ? staffClass : undefined, reason }, { timeout: 60_000 }).then(r => r.data),
    incentive:     (month)         => api.get(`/targets/incentive${qs({ month: monthParam(month) })}`).then(r => r.data),
    saveIncentive: (month, config) => api.put('/targets/incentive', { month: monthParam(month), config }).then(r => r.data),
    /* staff incentive config — SM / FM / Other Staff (Sale/Diamond/Antique/Kitty slabs) */
    staffIncentive:     (month, staffClass)         => api.get(`/targets/staff-incentive${qs({ month: monthParam(month), staff_class: staffClass })}`).then(r => r.data),
    saveStaffIncentive: (month, staffClass, config) => api.put('/targets/staff-incentive', { month: monthParam(month), staff_class: staffClass, config }).then(r => r.data),
    /* scoring config (Phase 3) — RSO / SM / FM scorecard params + payout slabs */
    scoring:     (month, staffClass)         => api.get(`/targets/scoring${qs({ month: monthParam(month), staff_class: staffClass })}`).then(r => r.data),
    saveScoring: (month, staffClass, config) => api.put('/targets/scoring', { month: monthParam(month), staff_class: staffClass, config }).then(r => r.data),
    /* Manual scoring numbers (admins only): one RSO / showroom, or everyone (subject '*'). */
    scoreOverrides:     (month, staffClass)       => api.get(`/targets/score-overrides${qs({ month: monthParam(month), staff_class: staffClass })}`).then(r => r.data),
    saveScoreOverride:  (month, staffClass, body) => api.put('/targets/score-overrides', { month: monthParam(month), staff_class: staffClass, ...body }).then(r => r.data),
    clearScoreOverride: (month, staffClass, body) => api.post('/targets/score-overrides/clear', { month: monthParam(month), staff_class: staffClass, ...body }).then(r => r.data),
    incentiveSpecialTemplate: () => api.get('/targets/incentive/special-template', { responseType: 'blob' }).then(r => r.data),
    incentiveSpecialImport:   (file) => {
        const fd = new FormData(); fd.append('file', file);
        return api.post('/targets/incentive/special-import', fd, { timeout: 60_000 }).then(r => r.data);
    },

    /* Change history (W9-01): copy, unlock and both clears need a reason of
       3-500 characters (else 422 REASON_REQUIRED / REASON_TOO_LONG); a lock
       may carry one. A blank reason is left out of the body. */
    copy:   (fromMonth, toMonth, reason) => api.post('/targets/copy', withReason({ from_month: monthParam(fromMonth), to_month: monthParam(toMonth) }, reason)).then(r => r.data),
    lock:   (month, reason) => api.post('/targets/lock',   withReason({ month: monthParam(month) }, reason)).then(r => r.data),
    unlock: (month, reason) => api.post('/targets/unlock', withReason({ month: monthParam(month) }, reason)).then(r => r.data),
    clearStore: (month, reason) => api.post('/targets/store/clear', withReason({ month: monthParam(month) }, reason)).then(r => r.data),
    clearRso:   (month, reason) => api.post('/targets/rso/clear',   withReason({ month: monthParam(month) }, reason)).then(r => r.data),

    /* Excel — template (blob) + import (multipart). */
    storeTemplate: ()           => api.get('/targets/store/template', { responseType: 'blob' }).then(r => r.data),
    rsoTemplate:   (month)      => api.get(`/targets/rso/template${qs({ month: monthParam(month) })}`, { responseType: 'blob' }).then(r => r.data),
    storeImport:   (month, file) => {
        const fd = new FormData(); fd.append('month', monthParam(month) ?? ''); fd.append('file', file);
        return api.post('/targets/store/import', fd, { timeout: 60_000 }).then(r => r.data);
    },
    rsoImport:     (month, file) => {
        const fd = new FormData(); fd.append('month', monthParam(month) ?? ''); fd.append('file', file);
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
