import { api } from './client.js';
import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';
import { decodeTrainingResources } from '../pages/training/trainingLibraryModel.js';
import { decodeTrainingReportSnapshot } from '../pages/training/trainingReportsModel.js';

const REQUEST_TIMEOUT = 60_000;
const EXPORT_TIMEOUT = 10 * 60_000;

const queryString = (params = {}) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null || value === '') continue;
        if (Array.isArray(value)) {
            if (value.length) search.set(key, value.join(','));
        } else {
            search.set(key, String(value));
        }
    }
    const value = search.toString();
    return value ? `?${value}` : '';
};

const listEnvelope = (payload, fallbackKey) => {
    const body = payload || {};
    const data = Array.isArray(body.data)
        ? body.data
        : Array.isArray(body[fallbackKey])
            ? body[fallbackKey]
            : [];
    const source = body.pagination || body.meta || {};
    const total = Number(source.total ?? body.total ?? data.length) || 0;
    const perPage = Number(
        source.perPage
        ?? source.per_page
        ?? body.perPage
        ?? body.per_page
        ?? PAGINATION_PAGE_SIZE,
    ) || PAGINATION_PAGE_SIZE;
    const page = Number(source.page ?? body.page ?? 1) || 1;
    const pages = Number(source.pages ?? source.totalPages ?? source.total_pages ?? body.pages)
        || Math.max(1, Math.ceil(total / perPage));

    return { data, pagination: { page, perPage, total, pages } };
};

const objectEnvelope = (payload, fallbackKeys = []) => {
    const body = payload || {};
    if (body.data && !Array.isArray(body.data)) return { data: body.data };
    for (const key of fallbackKeys) {
        if (body[key] && typeof body[key] === 'object') return { data: body[key] };
    }
    return { data: body };
};

const resolveMediaUrl = (value) => {
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    const base = String(api.defaults.baseURL || '/api').replace(/\/$/, '');
    if (value.startsWith('/')) {
        if (/^https?:\/\//i.test(base)) {
            return new URL(value, new URL(base).origin).toString();
        }
        return value;
    }
    return `${base}/${String(value).replace(/^\//, '')}`;
};

const filenameFromHeaders = (headers = {}) => {
    const disposition = headers['content-disposition'] || '';
    const utfMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const basicMatch = disposition.match(/filename="?([^";]+)"?/i);
    const encoded = utfMatch?.[1] || basicMatch?.[1];
    if (!encoded) return `training-engagement-${new Date().toISOString().slice(0, 10)}.xlsx`;
    try { return decodeURIComponent(encoded); }
    catch { return encoded; }
};

const authHeaders = () => {
    const token = localStorage.getItem('sunaar.token');
    return token ? { Authorization: `Bearer ${token}` } : {};
};

export const trainingApi = {
    listResources: (params = {}, signal) =>
        api.get(`/training/resources${queryString(params)}`, { signal, timeout: REQUEST_TIMEOUT })
            .then((response) => decodeTrainingResources(response.data, params.page ?? 1)),

    getResource: (resourceId, signal) =>
        api.get(`/training/resources/${encodeURIComponent(resourceId)}`, { signal, timeout: REQUEST_TIMEOUT })
            .then((response) => objectEnvelope(response.data, ['resource'])),

    validateDrive: (driveLink, signal) =>
        api.post('/training/resources/validate-drive', { driveUrl: driveLink }, { signal, timeout: REQUEST_TIMEOUT })
            .then((response) => objectEnvelope(response.data, ['resource', 'file', 'metadata'])),

    createResource: (payload) =>
        api.post('/training/resources', payload, { timeout: REQUEST_TIMEOUT })
            .then((response) => objectEnvelope(response.data, ['resource'])),

    updateResource: (resourceId, payload) =>
        api.patch(`/training/resources/${encodeURIComponent(resourceId)}`, payload, { timeout: REQUEST_TIMEOUT })
            .then((response) => objectEnvelope(response.data, ['resource'])),

    createMediaTicket: (resourceId, signal) =>
        api.post(`/training/resources/${encodeURIComponent(resourceId)}/media-ticket`, {}, { signal, timeout: REQUEST_TIMEOUT })
            .then((response) => {
                const envelope = objectEnvelope(response.data, ['ticket']);
                const data = envelope.data || {};
                const url = data.url
                    ? resolveMediaUrl(data.url)
                    : data.ticket
                        ? resolveMediaUrl(`training/media/${encodeURIComponent(data.ticket)}`)
                        : '';
                return { data: { ...data, url } };
            }),

    getDocumentSource: (resourceId) => ({
        url: resolveMediaUrl(
            `training/resources/${encodeURIComponent(resourceId)}/document`,
        ),
        httpHeaders: authHeaders(),
        withCredentials: false,
    }),

    startSession: (resourceId, clientStartKey) =>
        api.post(`/training/resources/${encodeURIComponent(resourceId)}/sessions`, { client_start_key: clientStartKey }, { timeout: REQUEST_TIMEOUT })
            .then((response) => objectEnvelope(response.data, ['session'])),

    heartbeatSession: (sessionId, payload) =>
        api.patch(`/training/sessions/${encodeURIComponent(sessionId)}/heartbeat`, payload, { timeout: REQUEST_TIMEOUT })
            .then((response) => objectEnvelope(response.data, ['session'])),

    endSession: (sessionId, payload) =>
        api.post(`/training/sessions/${encodeURIComponent(sessionId)}/end`, payload, { timeout: REQUEST_TIMEOUT })
            .then((response) => objectEnvelope(response.data, ['session'])),

    endSessionKeepalive: async (sessionId, payload) => {
        const base = String(api.defaults.baseURL || '/api').replace(/\/$/, '');
        const response = await fetch(`${base}/training/sessions/${encodeURIComponent(sessionId)}/end`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders() },
            body: JSON.stringify(payload),
            keepalive: true,
        });
        if (!response.ok) throw new Error('The training close response was not confirmed.');
        return objectEnvelope(await response.json(), ['session']);
    },

    reportSnapshot: (params = {}, signal) =>
        api.get(`/training/reports/snapshot${queryString(params)}`, { signal, timeout: REQUEST_TIMEOUT })
            .then((response) => decodeTrainingReportSnapshot(response.data, params)),

    reportSummary: (params = {}, signal) =>
        api.get(`/training/reports/summary${queryString(params)}`, { signal, timeout: REQUEST_TIMEOUT })
            .then((response) => objectEnvelope(response.data, ['summary'])),

    reportSessions: (params = {}, signal) =>
        api.get(`/training/reports/sessions${queryString(params)}`, { signal, timeout: REQUEST_TIMEOUT })
            .then((response) => listEnvelope(response.data, 'sessions')),

    exportReport: async (params = {}) => {
        const response = await api.get(`/training/reports/export.xlsx${queryString(params)}`, {
            responseType: 'blob',
            timeout: EXPORT_TIMEOUT,
        });
        return { blob: response.data, filename: filenameFromHeaders(response.headers) };
    },
};

export const downloadTrainingExport = ({ blob, filename }) => {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 100);
};

export default trainingApi;
