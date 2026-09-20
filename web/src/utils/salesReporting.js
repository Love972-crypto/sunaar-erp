export const businessToday = (date = new Date()) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
}).format(date);

export const normalizeShowrooms = (codes = []) => [...new Set(
    (Array.isArray(codes) ? codes : String(codes ?? '').split(','))
        .map(code => String(code).trim().toUpperCase()).filter(Boolean),
)].sort();

export const reportingRange = (preset = 'mtd', today = businessToday()) => {
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    if (preset === 'today') return { from: today, to: today };
    if (preset === 'lm') {
        const last = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
        return { from: `${last.slice(0, 7)}-01`, to: last };
    }
    if (preset === 'fy') return { from: `${month >= 4 ? year : year - 1}-04-01`, to: today };
    return { from: `${today.slice(0, 7)}-01`, to: today };
};

const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '')
    && Number(value.slice(0, 4)) > 0
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export const reportingFilterError = (filters, today = businessToday()) => {
    if (!validDate(filters.from)) return { field: 'from', message: 'Choose a valid start date.' };
    if (!validDate(filters.to)) return { field: 'to', message: 'Choose a valid end date.' };
    if (filters.from > filters.to) return { field: 'from', message: 'Start date must be on or before end date.' };
    if (filters.to > today) return { field: 'to', message: 'End date cannot be after today in India.' };
    return null;
};

export const readReportingFilters = (params, today = businessToday()) => {
    const defaults = reportingRange('mtd', today);
    return {
        from: params.get('from') ?? defaults.from,
        to: params.get('to') ?? defaults.to,
        branchCodes: normalizeShowrooms(params.get('branches') ?? params.get('branch') ?? []),
    };
};

export const writeReportingFilters = (params, filters) => {
    const next = new URLSearchParams(params);
    next.set('from', filters.from);
    next.set('to', filters.to);
    next.delete('branch');
    const codes = normalizeShowrooms(filters.branchCodes);
    if (codes.length) next.set('branches', codes.join(','));
    else next.delete('branches');
    return next;
};
