import { api } from './client.js';

const queryString = (params = {}) => {
    const search = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
    });
    const encoded = search.toString();
    return encoded ? `?${encoded}` : '';
};

const GROUP_SYNC_TIMEOUT_MS = 3 * 60 * 1000;

export const whatsappApi = {
    overview: () => api.get('/integrations/whatsapp').then((response) => response.data),
    save: (settings) => api.put('/integrations/whatsapp', settings).then((response) => response.data),
    validate: () => api.post('/integrations/whatsapp/validate', {}).then((response) => response.data),
    subscribe: () => api.post('/integrations/whatsapp/subscribe', {}).then((response) => response.data),
    groups: ({ page = 1, search = '' } = {}) =>
        api.get(`/integrations/whatsapp/groups${queryString({ page, search })}`).then((response) => response.data),
    syncGroups: () => api.post('/integrations/whatsapp/groups/sync', {}, {
        timeout: GROUP_SYNC_TIMEOUT_MS,
    }).then((response) => response.data),
    lookupNumber: (number) =>
        api.get(`/integrations/whatsapp/groups/lookup${queryString({ number })}`).then((response) => response.data),
};

export default whatsappApi;

