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

/* ---------- Floor MIS ---------- */

const known = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

/** The MIS request: same filters, view 'mis', and the repeat-visitor page. */
export const floorMisRequest = (filters, repeatPage = 1) => ({
    ...floorReportRequest({ ...filters, view: 'mis' }, 1),
    rpage: repeatPage,
});

/** A rate only when its denominator is a positive count; otherwise null. */
export const floorRate = (yes, recorded) => (
    known(yes) && known(recorded) && Number(recorded) > 0 ? Number(yes) / Number(recorded) : null
);

/** "42%" or MISSING text. The rate's basis is said by the caller. */
export const floorRateText = (rate, missing = 'No data') => floorRateLabel(rate) ?? missing;

export const floorCountText = (value, missing = 'No data') => (known(value) ? countLabel(Number(value)) : missing);

export const floorDurationText = (ms, missing = 'No data') => floorDurationLabel(ms) ?? missing;

/** One decimal for an average count ("2.5"), or the missing text. */
export const floorDecimalText = (value, missing = 'No data') => (
    known(value)
        ? new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number(value))
        : missing
);

/** Signed gap against the even share: "+1.5", "−0.5", "0.0". */
export const floorGapText = (value, missing = 'No data') => {
    if (!known(value)) return missing;
    const rounded = Math.round(Number(value) * 10) / 10;
    const body = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(rounded));
    if (rounded > 0) return `+${body}`;
    if (rounded < 0) return `−${body}`;
    return body;
};

export const FLOOR_RSO_COLUMNS = Object.freeze([
    { key: 'name', label: 'RSO', numeric: false },
    { key: 'walkings', label: 'Walk-ins received', numeric: true },
    { key: 'personal', label: 'Personal', numeric: true },
    { key: 'purchasedYes', label: 'Purchased', numeric: true },
    { key: 'purchaseRate', label: 'Conversion', numeric: true },
    { key: 'kittyYes', label: 'Kitty', numeric: true },
    { key: 'averageWithCustomerMs', label: 'Average time', numeric: true },
    { key: 'sentBack', label: 'Sent back', numeric: true },
    { key: 'closedIncomplete', label: 'Closed incomplete', numeric: true },
]);

/** Sort RSO rows by one column. A missing figure always sorts last, in either
    direction, so "No data" never reads as the lowest or highest value. */
export const sortFloorRows = (rows, key, direction = 'descending') => {
    const list = Array.isArray(rows) ? [...rows] : [];
    const sign = direction === 'ascending' ? 1 : -1;
    const nameOf = (row) => String(row?.name || row?.label || '');
    return list.sort((left, right) => {
        if (key === 'name' || key === 'label') {
            return sign * nameOf(left).localeCompare(nameOf(right), 'en', { sensitivity: 'base' })
                || String(left?.empCode || '').localeCompare(String(right?.empCode || ''));
        }
        const a = known(left?.[key]) ? Number(left[key]) : null;
        const b = known(right?.[key]) ? Number(right[key]) : null;
        if (a == null && b == null) return nameOf(left).localeCompare(nameOf(right), 'en', { sensitivity: 'base' });
        if (a == null) return 1;
        if (b == null) return -1;
        return sign * (a - b) || nameOf(left).localeCompare(nameOf(right), 'en', { sensitivity: 'base' });
    });
};

/** Rows for one client-side page of PAGINATION_PAGE_SIZE. */
export const floorPageOf = (rows, page = 1, perPage = PAGINATION_PAGE_SIZE) => {
    const list = Array.isArray(rows) ? rows : [];
    const pages = Math.max(1, Math.ceil(list.length / perPage));
    const safe = Math.min(Math.max(1, Number(page) || 1), pages);
    return { rows: list.slice((safe - 1) * perPage, safe * perPage), page: safe, pages, total: list.length };
};

/** Bar heights as a share of the tallest known value. A missing value has no
    bar (null), a real zero has a zero-height bar. */
export const floorBarScale = (values) => {
    const nums = (values || []).filter(known).map(Number);
    const max = nums.length ? Math.max(...nums) : 0;
    return (values || []).map((value) => {
        if (!known(value)) return null;
        return max > 0 ? Number(value) / max : 0;
    });
};

/** Hours worth drawing: first to last hour with an arrival; 10 am to 9 pm when
    there are none (the chart then shows a real zero everywhere). */
export const floorHourWindow = (hours) => {
    const list = Array.isArray(hours) ? hours : [];
    const busy = list.filter((row) => Number(row?.customers) > 0).map((row) => Number(row.hour));
    const first = busy.length ? Math.min(...busy) : 10;
    const last = busy.length ? Math.max(...busy) : 21;
    return list.filter((row) => Number(row.hour) >= first && Number(row.hour) <= last);
};

const csvNumber = (value) => (known(value) ? Number(value) : '');
const csvPercent = (rate) => (known(rate) ? Math.round(Number(rate) * 1000) / 10 : '');
const csvMinutes = (ms) => (known(ms) ? Math.round(Number(ms) / 6000) / 10 : '');
const csvDecimal = (value) => (known(value) ? Math.round(Number(value) * 10) / 10 : '');

/** Section tables for the MIS export. Missing figures are blank cells, never 0. */
export const floorMisTables = (analysis) => {
    if (!analysis) return [];
    const rsoColumns = [
        { key: 'name', label: 'RSO' },
        { key: 'empCode', label: 'Emp code', text: true },
        { key: 'walkings', label: 'Walk-ins received', format: csvNumber },
        { key: 'personal', label: 'Personal (asked by name) served', format: csvNumber },
        { key: 'customers', label: 'Customers served', format: csvNumber },
        { key: 'purchasedYes', label: 'Purchased', format: csvNumber },
        { key: 'purchaseRecorded', label: 'Closed forms with a purchase answer', format: csvNumber },
        { key: 'purchaseRate', label: 'Conversion %', format: csvPercent },
        { key: 'kittyYes', label: 'Kitty enrolled', format: csvNumber },
        { key: 'averageWithCustomerMs', label: 'Average time with customer (min)', format: csvMinutes },
        { key: 'withCustomerCount', label: 'Closed visits timed', format: csvNumber },
        { key: 'sentBack', label: 'Sent back', format: csvNumber },
        { key: 'closedIncomplete', label: 'Closed incomplete', format: csvNumber },
        { key: 'presentDays', label: 'Present showroom-days', format: csvNumber },
        { key: 'keptOffDays', label: 'Present days kept off walk-ins', format: csvNumber },
        { key: 'turnsActual', label: 'Counted walkings (all sources)', format: csvNumber },
        { key: 'turnsExpected', label: 'Fair share of walkings', format: csvDecimal },
        { key: 'turnsGap', label: 'Walkings above fair share', format: csvDecimal },
        { key: 'askedTotal', label: 'Asked for by name', format: csvNumber },
        { key: 'askedLeft', label: 'Asked for and left', format: csvNumber },
    ];
    const sourceRows = (analysis.sources || []).flatMap((row) => [
        row,
        ...(row.details || []).map((detail) => ({ ...detail, label: `Other: ${detail.label}`, share: null })),
    ]);
    return [
        { title: 'Salesperson performance', rows: analysis.rsos || [], columns: rsoColumns },
        {
            title: 'Why not purchased — RSO reasons',
            rows: (analysis.outcomes?.notPurchasedReasons || []).flatMap((row) => [
                row,
                ...(row.notes || []).map((note) => ({ label: `Other: ${note.label}`, count: note.count, share: null })),
            ]),
            columns: [
                { key: 'label', label: 'Reason picked by the RSO' },
                { key: 'count', label: 'Visits', format: csvNumber },
                { key: 'share', label: 'Share of closed "did not purchase" %', format: csvPercent },
            ],
        },
        {
            title: 'Why not purchased — close-incomplete reasons (manager)',
            rows: analysis.outcomes?.reasons || [],
            columns: [
                { key: 'label', label: 'Reason written by the manager' },
                { key: 'count', label: 'Visits', format: csvNumber },
                { key: 'share', label: 'Share of incomplete closes %', format: csvPercent },
            ],
        },
        {
            title: 'Source',
            rows: sourceRows,
            columns: [
                { key: 'label', label: 'Source' },
                { key: 'customers', label: 'Customers', format: csvNumber },
                { key: 'share', label: 'Share of recorded sources %', format: csvPercent },
                { key: 'purchasedYes', label: 'Purchased', format: csvNumber },
                { key: 'purchaseRecorded', label: 'Closed forms with a purchase answer', format: csvNumber },
                { key: 'purchaseRate', label: 'Conversion %', format: csvPercent },
                { key: 'kittyYes', label: 'Kitty enrolled', format: csvNumber },
            ],
        },
        {
            title: 'Arrivals by hour (IST)',
            rows: analysis.hours || [],
            columns: [
                { key: 'hour', label: 'Hour', format: (value) => floorHourLabel(value) },
                { key: 'customers', label: 'Customers', format: csvNumber },
                { key: 'perMarkedShowroomDay', label: 'Per marked showroom-day', format: csvDecimal },
                { key: 'purchaseRate', label: 'Conversion %', format: csvPercent },
            ],
        },
        {
            title: 'Arrivals by weekday',
            rows: analysis.weekdays || [],
            columns: [
                { key: 'label', label: 'Weekday' },
                { key: 'markedShowroomDays', label: 'Marked showroom-days', format: csvNumber },
                { key: 'customers', label: 'Customers', format: csvNumber },
                { key: 'perMarkedShowroomDay', label: 'Per marked showroom-day', format: csvDecimal },
                { key: 'purchaseRate', label: 'Conversion %', format: csvPercent },
            ],
        },
        {
            title: 'Daily',
            rows: analysis.daily || [],
            columns: [
                { key: 'day', label: 'Date' },
                { key: 'markedShowrooms', label: 'Showrooms marked', format: csvNumber },
                { key: 'customers', label: 'Customers', format: csvNumber },
                { key: 'purchasedYes', label: 'Purchased', format: csvNumber },
                { key: 'purchaseRate', label: 'Conversion %', format: csvPercent },
                { key: 'kittyYes', label: 'Kitty enrolled', format: csvNumber },
            ],
        },
        {
            title: 'Showrooms',
            rows: analysis.showrooms || [],
            columns: [
                { key: 'branchCode', label: 'Showroom', text: true },
                { key: 'branchName', label: 'Name' },
                { key: 'markedDays', label: 'Marked days', format: csvNumber },
                { key: 'unmarkedDays', label: 'Unmarked days', format: csvNumber },
                { key: 'customers', label: 'Customers', format: csvNumber },
                { key: 'customersPerMarkedDay', label: 'Customers per marked day', format: csvDecimal },
                { key: 'purchaseRate', label: 'Conversion %', format: csvPercent },
                { key: 'kittyYes', label: 'Kitty enrolled', format: csvNumber },
                { key: 'averageWithCustomerMs', label: 'Average time with customer (min)', format: csvMinutes },
            ],
        },
    ];
};
