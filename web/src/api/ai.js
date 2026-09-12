import { api } from './client.js';

const contextParams = ({ pageKey, filters = {} }, extra = {}) => ({
    pageKey,
    filters: JSON.stringify(filters),
    ...extra,
});

/** Gemini is called by the authenticated server. No provider key belongs here. */
export const aiApi = {
    status: (signal) => api.get('/ai/status', { signal }).then(({ data }) => data),
    chat: (payload, signal) => api.post('/ai/chat', payload, { signal, timeout: 120_000 })
        .then(({ data }) => data),
    conversations: (context, page = 1, signal) => api.get('/ai/conversations', {
        params: contextParams(context, { page }), signal,
    }).then(({ data }) => data),
    conversation: (id, context, signal) => api.get(`/ai/conversations/${encodeURIComponent(id)}`, {
        params: contextParams(context), signal,
    }).then(({ data }) => data),
    deleteConversation: (id, context, signal) => api.delete(`/ai/conversations/${encodeURIComponent(id)}`, {
        params: contextParams(context), signal,
    }),
    /** Super Admin only. The catalogue is read by the server from the provider,
     * so the browser receives model ids and never the key. */
    models: ({ refresh = false } = {}, signal) => api.get('/ai/models', {
        params: refresh ? { refresh: '1' } : undefined, signal,
    }).then(({ data }) => data),
    setModel: (model, signal) => api.put('/ai/model', { model }, { signal }).then(({ data }) => data),
};

export default aiApi;
