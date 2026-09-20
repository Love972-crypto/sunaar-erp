import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

export const TRAINING_LIBRARY_TYPES = ['', 'video', 'pdf', 'document'];
export const trainingLibraryFilters = params => ({
    q: (params.get('q') || '').trim().slice(0, 160),
    topic: (params.get('topic') || '').trim().slice(0, 100),
    type: TRAINING_LIBRARY_TYPES.includes(params.get('type')) ? params.get('type') : '',
});
export const trainingLibraryPage = value => /^\d+$/.test(String(value || '')) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 1;
export const trainingLibraryParams = (current, filters, page = 1) => {
    const next = new URLSearchParams(current);
    for (const key of ['q', 'topic', 'type', 'page']) next.delete(key);
    for (const key of ['q', 'topic', 'type']) if (filters[key]) next.set(key, filters[key]);
    if (page > 1) next.set('page', String(page));
    return next;
};

// Clearing the applied text query must not apply or discard other draft choices.
export const clearTrainingSearch = (applied, draft) => ({
    applied: { ...applied, q: '' },
    draft: { ...draft, q: '' },
});

const whole = value => (typeof value === 'number' || typeof value === 'string') && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value));
const validId = value => (typeof value === 'string' && /^\d+$/.test(value) && /[1-9]/.test(value)) || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);

// The catalogue may be empty; missing, malformed or incomplete output is not an empty catalogue.
export const decodeTrainingResources = (payload, expectedPage) => {
    const rows = payload?.data ?? payload?.resources;
    const meta = payload?.pagination ?? payload?.meta;
    const fail = () => { throw new Error('The resource list is incomplete or invalid. Refresh and try again.'); };
    if (!Array.isArray(rows) || !meta || typeof meta !== 'object') return fail();
    const { page, total } = meta;
    const perPage = meta.perPage ?? meta.per_page;
    const pages = meta.pages ?? meta.totalPages ?? meta.total_pages;
    if (![page, total, perPage, pages].every(whole) || Number(page) < 1 || Number(perPage) !== PAGINATION_PAGE_SIZE
        || Number(pages) !== Math.max(1, Math.ceil(Number(total) / PAGINATION_PAGE_SIZE))) return fail();
    if (expectedPage != null && Number(page) !== Number(expectedPage)) return fail();
    const expected = Math.max(0, Math.min(PAGINATION_PAGE_SIZE, Number(total) - (Number(page) - 1) * PAGINATION_PAGE_SIZE));
    if (rows.length !== expected) return fail();
    const ids = new Set();
    for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return fail();
        const id = row.id ?? row.resourceId ?? row.resource_id;
        const type = row.type ?? row.resourceType ?? row.resource_type;
        if (!validId(id) || ids.has(String(id)) || !TRAINING_LIBRARY_TYPES.slice(1).includes(type)) return fail();
        for (const key of ['title', 'name', 'sourceName', 'source_name', 'fileName', 'file_name', 'topic', 'description']) {
            if (row[key] != null && typeof row[key] !== 'string') return fail();
        }
        if (row.status != null && !['draft', 'published', 'archived'].includes(row.status)) return fail();
        ids.add(String(id));
    }
    return { data: rows, pagination: { page: Number(page), total: Number(total), perPage: PAGINATION_PAGE_SIZE, pages: Number(pages) } };
};
