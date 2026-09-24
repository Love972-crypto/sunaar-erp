import { businessToday, reportingFilterError } from '../../utils/salesReporting.js';

const full = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
const dateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
export const knownOrgCount = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
export const orgCount = (value) => knownOrgCount(value) ? compact.format(Number(value)) : 'Unavailable';
export const orgFullCount = (value) => knownOrgCount(value) ? full.format(Number(value)) : 'Unavailable';
export const orgDate = (value, includeTime = false) => {
    if (!value) return '—';
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) ? (includeTime ? dateTime : date).format(parsed) : '—';
};
export const activityDefaults = (to = businessToday()) => {
    const start = new Date(`${to}T00:00:00Z`); start.setUTCDate(start.getUTCDate() - 30);
    return { status: 'logged_in', from: start.toISOString().slice(0, 10), to, q: '' };
};
export const readActivityFilters = (params, today = businessToday()) => {
    const defaults = activityDefaults(today);
    return { status: params.get('status') === 'never' ? 'never' : 'logged_in', from: params.get('from') ?? defaults.from,
        to: params.get('to') ?? defaults.to, q: params.get('q') || '' };
};
export const activityFilterError = (filters, today = businessToday()) => reportingFilterError(filters, today)
    || (filters.q.length > 100 ? { field: 'q', message: 'Keep account search within 100 characters.' } : null);
export const writeActivityFilters = (params, filters, page = 1) => {
    const next = new URLSearchParams(params);
    for (const key of ['status', 'from', 'to']) next.set(key, filters[key]);
    if (filters.q) next.set('q', filters.q); else next.delete('q');
    next.set('page', String(page)); return next;
};
