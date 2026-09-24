import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { businessToday } from '../../utils/salesReporting.js';

export const FLOOR_REPORT_VIEWS = [
    { value: 'records', label: 'Records' },
    { value: 'days', label: 'By date' },
    { value: 'showrooms', label: 'By showroom' },
    { value: 'rsos', label: 'By RSO' },
    { value: 'sources', label: 'By source' },
    { value: 'hours', label: 'By hour' },
];

export const FLOOR_REPORT_SOURCES = [
    { value: '', label: 'All sources' },
    { value: 'gate', label: 'Gate' },
    { value: 'lead', label: 'Lead' },
    { value: 'reference', label: 'Reference' },
    { value: 'social', label: 'Instagram or Facebook' },
    { value: 'google', label: 'Google' },
    { value: 'old_customer', label: 'Old customer' },
    { value: 'wedding', label: 'Wedding or campaign' },
    { value: 'other', label: 'Other' },
];

const FILTER_KEYS = ['from', 'to', 'branchId', 'employeeId', 'source', 'view'];
const RANGE_PREFIX = 'sunaar.floor.report.range.';

const dayOk = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value || '')
    && Number(value.slice(0, 4)) > 0
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

const idOk = (value) => /^\d+$/.test(String(value || '')) && Number.isSafeInteger(Number(value)) && Number(value) > 0;

export const floorReportDefaults = (today = businessToday()) => ({
    from: today,
    to: today,
    branchId: '',
    employeeId: '',
    source: '',
    view: 'records',
});

export const floorReportFilters = (params, today = businessToday()) => {
    const defaults = floorReportDefaults(today);
    const result = Object.fromEntries(FILTER_KEYS.map((key) => [key, String(params.get(key) ?? defaults[key]).trim()]));
    if (!FLOOR_REPORT_VIEWS.some((option) => option.value === result.view)) result.view = 'records';
    if (!FLOOR_REPORT_SOURCES.some((option) => option.value === result.source)) result.source = '';
    if (result.branchId && !idOk(result.branchId)) result.branchId = '';
    if (result.employeeId && !idOk(result.employeeId)) result.employeeId = '';
    return result;
};

export const floorReportFilterError = (filters, today = businessToday()) => {
    if (!dayOk(filters.from)) return { field: 'from', message: 'Choose a valid start date.' };
    if (!dayOk(filters.to)) return { field: 'to', message: 'Choose a valid end date.' };
    if (filters.from > filters.to) return { field: 'from', message: 'Start date must be on or before end date.' };
    if (filters.to > today) return { field: 'to', message: 'End date cannot be after today in India.' };
    const days = (Date.parse(`${filters.to}T00:00:00Z`) - Date.parse(`${filters.from}T00:00:00Z`)) / 86_400_000 + 1;
    if (days > 93) return { field: 'to', message: 'Keep the date range within 93 days.' };
    if (filters.branchId && !idOk(filters.branchId)) return { field: 'branchId', message: 'Choose a valid showroom.' };
    if (filters.employeeId && !idOk(filters.employeeId)) return { field: 'employeeId', message: 'Choose a valid RSO.' };
    if (filters.source && !FLOOR_REPORT_SOURCES.some((option) => option.value === filters.source)) {
        return { field: 'source', message: 'Choose a valid source.' };
    }
    if (!FLOOR_REPORT_VIEWS.some((option) => option.value === filters.view)) {
        return { field: 'view', message: 'Choose a valid report view.' };
    }
    return null;
};

export const floorReportParams = (current, filters, page = 1) => {
    const next = new URLSearchParams(current);
    const defaults = floorReportDefaults(filters.to || businessToday());
    for (const key of FILTER_KEYS) {
        const value = String(filters[key] ?? '').trim();
        if (value && value !== defaults[key]) next.set(key, value);
        else if (key === 'from' || key === 'to' || key === 'view') next.set(key, value || defaults[key]);
        else next.delete(key);
    }
    if (page > 1) next.set('page', String(page));
    else next.delete('page');
    return next;
};

export const floorReportPage = (value) => (idOk(value) ? Number(value) : 1);

export const floorReportRequest = (filters, page = 1) => ({
    from: filters.from,
    to: filters.to,
    branch_id: filters.branchId || undefined,
    employee_id: filters.employeeId || undefined,
    source: filters.source || undefined,
    view: filters.view || 'records',
    page,
    perPage: PAGINATION_PAGE_SIZE,
});

export const floorReportActorKey = (user) => JSON.stringify([
    user?.account_type,
    user?.id ?? user?.sub,
    user?.role,
    [...new Set((Array.isArray(user?.branch_ids) ? user.branch_ids : []).map(String))].sort(),
]);

const countLabel = (value) => {
    if (value == null) return null;
    return new Intl.NumberFormat('en-IN').format(value);
};

export const floorReportCount = (value) => countLabel(value);

export const floorReportFullCount = (value) => (
    value == null ? '' : new Intl.NumberFormat('en-IN').format(value)
);

export const floorStatusLabel = (row) => {
    if (row?.kind === 'note' || row?.status === 'left') return 'Customer left';
    if (row?.status === 'waiting_gate') return 'Waiting at the gate';
    if (row?.status === 'waiting_personal') return 'Waiting for RSO';
    if (row?.status === 'attending') return 'Attending';
    if (row?.status === 'void') return 'Sent back';
    if (row?.status === 'closed' && row?.closeReason) return 'Closed incomplete';
    if (row?.status === 'closed') return 'Closed';
    return row?.status || 'Not recorded';
};

export const floorKindLabel = (row) => {
    if (row?.kind === 'note' || row?.visitKind === 'note') return 'Gate note';
    if (row?.visitKind === 'personal') return 'Personal';
    if (row?.visitKind === 'walking') return 'Walking';
    return 'Not recorded';
};

export const floorReportRangeKey = (actorKey) => `${RANGE_PREFIX}${actorKey || 'account'}`;

export const readFloorReportRange = (actorKey) => {
    try {
        const saved = JSON.parse(localStorage.getItem(floorReportRangeKey(actorKey)) || 'null');
        if (!saved || !dayOk(saved.from) || !dayOk(saved.to)) return null;
        return { from: saved.from, to: saved.to };
    } catch {
        return null;
    }
};

export const writeFloorReportRange = (actorKey, from, to) => {
    try {
        localStorage.setItem(floorReportRangeKey(actorKey), JSON.stringify({ from, to }));
    } catch { /* private browsing can refuse storage */ }
};

export const floorDurationLabel = (ms) => {
    if (ms == null || !Number.isFinite(Number(ms))) return null;
    const minutes = Math.round(Number(ms) / 60000);
    if (minutes < 60) return `${new Intl.NumberFormat('en-IN').format(minutes)} min`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest
        ? `${new Intl.NumberFormat('en-IN').format(hours)} h ${new Intl.NumberFormat('en-IN').format(rest)} min`
        : `${new Intl.NumberFormat('en-IN').format(hours)} h`;
};

export const floorDurationFull = (ms) => {
    if (ms == null || !Number.isFinite(Number(ms))) return '';
    const minutes = Math.round(Number(ms) / 60000);
    return `${new Intl.NumberFormat('en-IN').format(minutes)} minutes`;
};

export const floorRateLabel = (rate) => {
    if (rate == null || !Number.isFinite(Number(rate))) return null;
    return new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 0 }).format(rate);
};

export const floorHourLabel = (hour) => {
    const value = Number(hour);
    if (!Number.isInteger(value) || value < 0 || value > 23) return 'Not recorded';
    const suffix = value < 12 ? 'am' : 'pm';
    const clock = value % 12 || 12;
    return `${clock} ${suffix}`;
};
