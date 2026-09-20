import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { isoToday } from './trainingPageUtils.js';

export const REPORT_TYPES = [{ value: '', label: 'All types' }, { value: 'video', label: 'Video' }, { value: 'pdf', label: 'PDF' }, { value: 'document', label: 'Document' }];
export const REPORT_ROLES = [{ value: '', label: 'All roles' }, ...['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user'].map(value => ({ value, label: value.split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ') }))];
const FILTER_KEYS = ['q', 'from', 'to', 'resourceId', 'type', 'branchId', 'role'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const id = value => ['string', 'number'].includes(typeof value) && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number(value.slice(0, 4)) > 0
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const filterId = value => id(value) ? String(Number(value)) : String(value ?? '').trim();
export const trainingReportActorKey = actor => JSON.stringify([actor?.account_type, actor?.id ?? actor?.sub, actor?.role,
    [...new Set([...(Array.isArray(actor?.branch_ids) ? actor.branch_ids : []), ...(actor?.branch_id ? [actor.branch_id] : [])].map(String))].sort()]);
export const trainingReportPage = value => id(value) ? Number(value) : 1;
export const trainingReportDefaults = (today = isoToday()) => ({ q: '', from: `${today.slice(0, 7)}-01`, to: today, resourceId: '', type: '', branchId: '', role: '' });
export const trainingReportFilters = (params, today) => {
    const defaults = trainingReportDefaults(today);
    const result = Object.fromEntries(FILTER_KEYS.map(key => [key, (params.get(key) ?? defaults[key]).trim()]));
    result.resourceId = filterId(result.resourceId); result.branchId = filterId(result.branchId);
    return result;
};
export const trainingReportFilterError = filters => {
    if (!date(filters.from)) return { field: 'from', message: 'Choose a valid start date.' };
    if (!date(filters.to)) return { field: 'to', message: 'Choose a valid end date.' };
    if (filters.from > filters.to) return { field: 'from', message: 'Start date must be on or before end date.' };
    if (filters.q.length > 160) return { field: 'q', message: 'Keep user search within 160 characters.' };
    if (filters.resourceId && !id(filters.resourceId)) return { field: 'resourceId', message: 'Choose a valid resource.' };
    if (!REPORT_TYPES.some(option => option.value === filters.type)) return { field: 'type', message: 'Choose a valid resource type.' };
    if (filters.branchId && !id(filters.branchId)) return { field: 'branchId', message: 'Choose a valid showroom.' };
    if (filters.role.length > 60) return { field: 'role', message: 'Keep the saved role filter within 60 characters.' };
    return null;
};
export const trainingReportParams = (current, filters, page = 1) => {
    const next = new URLSearchParams(current);
    for (const key of FILTER_KEYS) { const value = filters[key].trim(); if (value) next.set(key, value); else next.delete(key); }
    if (page > 1) next.set('page', String(page)); else next.delete('page');
    return next;
};
export const copyTrainingReportFilters = filters => Object.freeze(Object.fromEntries(FILTER_KEYS.map(key => [key, String(filters?.[key] ?? '').trim()])));
export const trainingReportScope = filters => `${filters.from} – ${filters.to} IST · ${filters.resourceId ? `Resource ${filters.resourceId}` : 'All resources'} · ${filters.branchId ? `Showroom ${filters.branchId}` : 'All showrooms'}${filters.type ? ` · ${reportType(filters.type)}` : ''}${filters.role ? ` · ${reportRole(filters.role)}` : ''}${filters.q ? ` · Search: ${filters.q}` : ''}`;

export const decodeTrainingReportBranches = rows => {
    if (!Array.isArray(rows) || rows.some(row => !object(row) || !id(row.id) || (row.code != null && typeof row.code !== 'string') || (row.name != null && typeof row.name !== 'string'))
        || new Set(rows.map(row => String(Number(row.id)))).size !== rows.length) throw new Error('The active showroom list is incomplete. Retry the showroom list.');
    return rows.map(row => ({ value: String(Number(row.id)), label: [row.code, row.name].filter(Boolean).join(' · ') || `Showroom ${row.id}` }));
};

const fail = () => { throw new Error('The report snapshot is incomplete or inconsistent. Refresh and try again.'); };
const text = value => value == null ? null : typeof value === 'string' ? value : fail();
const metric = (value, whole = false) => {
    if (value === null) return null;
    if (!['number', 'string'].includes(typeof value) || !/^\d+(?:\.\d+)?$/.test(String(value))) return fail();
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > Number.MAX_SAFE_INTEGER || (whole && !Number.isSafeInteger(number))) return fail();
    return number;
};
const identity = value => id(value) ? Number(value) : fail();
const kind = value => value === null ? null : ['video', 'pdf', 'document'].includes(value) ? value : fail();
const timestamp = value => value === null ? null : typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)) ? value : fail();
const branches = row => {
    if (row.branchIds !== null && !Array.isArray(row.branchIds)) return fail();
    if (row.branches !== null && !Array.isArray(row.branches)) return fail();
    const branchIds = row.branchIds?.map(identity) ?? null;
    if (branchIds && new Set(branchIds).size !== branchIds.length) return fail();
    const metadata = row.branches?.map(branch => {
        if (!object(branch)) return fail();
        return { id: identity(branch.id), code: text(branch.code), name: text(branch.name) };
    }) ?? null;
    if (metadata && new Set(metadata.map(branch => branch.id)).size !== metadata.length) return fail();
    return { branchIds, branches: metadata };
};
const account = row => {
    if (typeof row.accountType !== 'string' || !row.accountType.trim()) return fail();
    const accountId = identity(row.accountId);
    return { id: `${row.accountType}:${accountId}`, accountType: row.accountType, accountId };
};
const uniqueRows = (rows, decode) => {
    if (!Array.isArray(rows)) return fail();
    const result = rows.map(row => object(row) ? decode(row) : fail());
    if (new Set(result.map(row => row.id)).size !== result.length) return fail();
    return result;
};
const echoFilters = (value, expected) => {
    if (!object(value) || !date(value.from) || !date(value.to)) return fail();
    for (const key of FILTER_KEYS) {
        if (!(key in value)) return fail();
        if (['resourceId', 'branchId'].includes(key) && value[key] !== null && !id(value[key])) return fail();
        if (!['resourceId', 'branchId'].includes(key) && value[key] !== null && typeof value[key] !== 'string') return fail();
    }
    const normalized = { ...value, resourceId: value.resourceId == null ? '' : String(Number(value.resourceId)), branchId: value.branchId == null ? '' : String(Number(value.branchId)) };
    const filters = copyTrainingReportFilters(normalized);
    if (trainingReportFilterError(filters) || FILTER_KEYS.some(key => filters[key] !== String(expected[key] ?? '').trim())) return fail();
    return filters;
};
const reconcile = (expected, actual) => { if (expected !== null && actual !== null && Math.abs(expected - actual) > 0.000001) fail(); };
const sum = (rows, key) => rows.every(row => row[key] !== null) ? rows.reduce((total, row) => total + row[key], 0) : null;

export const decodeTrainingReportSnapshot = (payload, expected = {}) => {
    const body = payload?.data;
    if (!object(body) || !object(body.summary) || !object(body.summary.kpis) || !object(body.sessions) || !object(body.sessions.pagination)) return fail();
    const raw = body.summary;
    const filters = echoFilters(raw.filters, expected);
    const kpis = { uniqueViewers: metric(raw.kpis.uniqueViewers, true), sessions: metric(raw.kpis.sessions, true), resourcesViewed: metric(raw.kpis.resourcesViewed, true), totalActiveSeconds: metric(raw.kpis.totalActiveSeconds) };
    const byResource = uniqueRows(raw.byResource, row => ({ id: String(identity(row.resourceId)), resourceId: identity(row.resourceId), title: text(row.title), topic: text(row.topic), resourceType: kind(row.resourceType), sessions: metric(row.sessions, true), uniqueViewers: metric(row.uniqueViewers, true), totalActiveSeconds: metric(row.totalActiveSeconds), averageActiveSeconds: metric(row.averageActiveSeconds) }));
    const byUser = uniqueRows(raw.byUser, row => ({ ...account(row), userName: text(row.userName), employeeCode: text(row.employeeCode), role: text(row.role), ...branches(row), sessions: metric(row.sessions, true), resourcesViewed: metric(row.resourcesViewed, true), totalActiveSeconds: metric(row.totalActiveSeconds) }));
    const meta = body.sessions.pagination;
    const pagination = Object.fromEntries(['page', 'perPage', 'total', 'pages'].map(key => [key, metric(meta[key], true)]));
    if (Object.values(pagination).some(value => value === null) || pagination.perPage !== PAGINATION_PAGE_SIZE || pagination.page < 1
        || pagination.pages !== Math.max(1, Math.ceil(pagination.total / PAGINATION_PAGE_SIZE)) || pagination.page !== Math.min(trainingReportPage(expected.page), pagination.pages)) return fail();
    const data = uniqueRows(body.sessions.data, row => {
        if (row.status !== null && !['open', 'ended', 'timeout'].includes(row.status)) return fail();
        return { ...account(row), id: String(identity(row.sessionId)), sessionId: identity(row.sessionId), userName: text(row.userName), employeeCode: text(row.employeeCode), role: text(row.role), ...branches(row),
            resourceId: identity(row.resourceId), resourceTitle: text(row.resourceTitle), topic: text(row.topic), resourceType: kind(row.resourceType), startedAt: timestamp(row.startedAt), endedAt: timestamp(row.endedAt),
            elapsedSeconds: metric(row.elapsedSeconds), activeSeconds: metric(row.activeSeconds), lastPositionSeconds: metric(row.lastPositionSeconds), status: row.status, endReason: text(row.endReason) };
    });
    if (data.length !== Math.max(0, Math.min(PAGINATION_PAGE_SIZE, pagination.total - (pagination.page - 1) * PAGINATION_PAGE_SIZE))) return fail();
    reconcile(kpis.sessions, pagination.total); reconcile(kpis.resourcesViewed, byResource.length); reconcile(kpis.uniqueViewers, byUser.length);
    reconcile(kpis.sessions, sum(byResource, 'sessions')); reconcile(kpis.sessions, sum(byUser, 'sessions'));
    reconcile(kpis.totalActiveSeconds, sum(byResource, 'totalActiveSeconds')); reconcile(kpis.totalActiveSeconds, sum(byUser, 'totalActiveSeconds'));
    return { summary: { filters, kpis, byResource, byUser }, sessions: { data, pagination } };
};

const full = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
export const reportCount = value => value === null || value === undefined ? 'Not reported' : compact.format(value);
export const reportFullCount = value => value === null || value === undefined ? 'Not reported' : full.format(value);
export const reportDuration = value => {
    if (value === null || value === undefined) return 'Not reported';
    if (value < 60) return `${full.format(value)} sec`;
    if (value < 3600) return `${full.format(Math.floor(value / 60))} min${value % 60 ? ` ${full.format(value % 60)} sec` : ''}`;
    return `${compact.format(Math.floor(value / 3600))} hr ${full.format(Math.floor(value % 3600 / 60))} min`;
};
export const reportKpiDuration = value => value == null ? 'Not reported' : value < 60 ? `${full.format(value)} sec` : value < 3600 ? `${full.format(value / 60)} min` : `${compact.format(value / 3600)} hr`;
export const reportType = value => REPORT_TYPES.find(option => option.value && option.value === value)?.label || 'Not recorded';
export const reportRole = value => value ? REPORT_ROLES.find(option => option.value === value)?.label || value.replaceAll('_', ' ') : 'Not recorded';
export const reportSessionStatus = value => ({ open: 'Open', ended: 'Ended', timeout: 'Timed out' }[value] || 'Not recorded');
export const reportBranchText = row => row.branchIds === null ? 'Not recorded' : row.branchIds.length ? row.branchIds.map(id => {
    const item = row.branches?.find(branch => branch.id === id);
    return item?.code || item?.name ? [item.code, item.name].filter(Boolean).join(' · ') : `Showroom ${id} · details unavailable`;
}).join(', ') : 'No showroom assignment';
export const emptyTrainingReportExport = () => ({ operation: '', dirty: false, submitted: null, failure: '', failedScope: null });
export const sanitizeTrainingReportExport = state => ({ operation: state.operation === 'export' ? 'export' : '', dirty: false,
    submitted: state.submitted ? copyTrainingReportFilters(state.submitted) : null, failure: state.failure ? String(state.failure) : '', failedScope: state.failedScope ? copyTrainingReportFilters(state.failedScope) : null });
