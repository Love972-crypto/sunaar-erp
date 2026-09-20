/* Reception register (walk-in visit) imports — W11-01.
 * Backend: /api/crm/visits (backend/src/routes/receptionVisits.routes.js).
 *
 * preview  multipart { file, branchId, mapping? } → parse + validate; the
 *          server writes nothing (persisted: false).
 * stage    multipart { file, branchId, mapping, requestKey } → one staged
 *          batch. Keep requestKey the same while the file, showroom and
 *          mapping are unchanged so a retry replays instead of staging twice.
 * publish  { requestKey } → inserts the staged visits once (ON CONFLICT
 *          visit_key DO NOTHING). Same key = replay of the stored result.
 * discard  withdraws a staged or failed batch.
 * imports  history, fixed 15; importBatch one batch with its row issues.
 * metrics  visits, distinct visitors, coverage; conversion for admin+.
 */
import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

const registerForm = ({ file, branchId, mapping, requestKey }) => {
    const form = new FormData();
    form.append('branchId', String(branchId ?? ''));
    if (mapping) form.append('mapping', JSON.stringify(mapping));
    if (requestKey) form.append('requestKey', requestKey);
    form.append('file', file);
    return form;
};

export const receptionVisitsApi = {
    options: ({ signal } = {}) =>
        api.get('/crm/visits/options', { signal, timeout: 30_000 }).then((r) => r.data),

    metrics: ({ from, to, branchIds } = {}, { signal } = {}) =>
        api.get(`/crm/visits/metrics${buildQS({ from, to, branchIds })}`, { signal, timeout: 60_000 }).then((r) => r.data),

    imports: ({ branchId, status, page } = {}, { signal } = {}) =>
        api.get(`/crm/visits/imports${buildQS({ branchId, status, page })}`, { signal, timeout: 30_000 }).then((r) => r.data),

    importBatch: (batchId, { page } = {}, { signal } = {}) =>
        api.get(`/crm/visits/imports/${encodeURIComponent(batchId)}${buildQS({ page })}`, { signal, timeout: 30_000 }).then((r) => r.data),

    preview: ({ file, branchId, mapping }) =>
        api.post('/crm/visits/imports/preview', registerForm({ file, branchId, mapping }),
            { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120_000 }).then((r) => r.data),

    stage: ({ file, branchId, mapping, requestKey }) =>
        api.post('/crm/visits/imports', registerForm({ file, branchId, mapping, requestKey }),
            { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120_000 }).then((r) => r.data),

    publish: (batchId, { requestKey }) =>
        api.post(`/crm/visits/imports/${encodeURIComponent(batchId)}/publish`, { requestKey }, { timeout: 120_000 }).then((r) => r.data),

    discard: (batchId) =>
        api.post(`/crm/visits/imports/${encodeURIComponent(batchId)}/discard`, {}, { timeout: 30_000 }).then((r) => r.data),
};
