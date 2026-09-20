import { reportingFilterError } from '../../utils/salesReporting.js';

export const hasSalesNumber = value => value != null && value !== '' && Number.isFinite(Number(value));
// Raw source values are PostgreSQL decimal strings. Do not coerce their full title to Number.
export const rawSalesMoneyTitle = value => value == null || value === '' ? 'No data' : `INR ${String(value)}`;
export const salesChange = (current, previous) => !hasSalesNumber(current) || !hasSalesNumber(previous) || Number(previous) === 0
    ? null : Number(((Number(current) - Number(previous)) / Number(previous) * 100).toFixed(1));

export function previousReportingDay(value) {
    if (reportingFilterError({ from: value, to: value, branchCodes: [] })) return null;
    const day = new Date(`${value}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() - 1);
    return day.getUTCFullYear() > 0 ? day.toISOString().slice(0, 10) : null;
}

export function dailyShowroomRows(current = [], previous = []) {
    const prior = new Map(previous.map(row => [row.code || row.key, row]));
    return current.map(row => ({ ...row, code: row.code || row.key, previous: prior.get(row.code || row.key) || null,
        growth: salesChange(row.value, prior.get(row.code || row.key)?.value) }));
}

export function comparableDailySales(rows = []) {
    const common = rows.filter(row => row.coverage && row.previous?.coverage);
    const sum = key => !common.length || common.some(row => !hasSalesNumber(key(row))) ? null
        : common.reduce((total, row) => total + Number(key(row)), 0);
    const current = sum(row => row.value), previous = sum(row => row.previous.value);
    return { current, previous, branchCount: common.length, growth: salesChange(current, previous) };
}

export const categoryExportScope = (filters, cat, report) => ({
    selectedFrom: filters.from, selectedTo: filters.to, category: cat,
    selectedShowrooms: filters.branchCodes.length ? filters.branchCodes.join(', ') : 'All authorized showrooms',
    contextFrom: report?.trendRange?.from, contextTo: report?.trendRange?.to,
    completeness: report?.metadata?.completeness || 'unverified',
});

export const CATEGORY_SCOPE_COLUMNS = [
    { key: 'category', label: 'Category' }, { key: 'selectedShowrooms', label: 'Selected showrooms', text: true },
    { key: 'selectedFrom', label: 'Selected from' }, { key: 'selectedTo', label: 'Selected to' },
    { key: 'contextFrom', label: 'Context from' }, { key: 'contextTo', label: 'Context to' },
    { key: 'completeness', label: 'Synchronization completeness' },
];

/* SEC-19 (U141): the preamble of every Sales Category CSV; toReportCsv adds
   the row count. Unfiltered dimensions are named ("All authorized showrooms",
   "None"). */
export const categoryExportMeta = (filters, cat, report, { section, search = '' } = {}) => ({
    report: `Sales · ${cat} · ${section}`,
    scope: 'Showrooms within your access',
    filters: [
        ['Category', cat],
        ['Showrooms', filters.branchCodes?.length ? filters.branchCodes.join(', ') : 'All authorized showrooms'],
        ['From', filters.from], ['To', filters.to],
        ['Search', String(search || '').trim() || 'None'],
    ],
    dateBasis: `Source sale date (IST), end day inclusive${report?.trendRange ? `; 13-month context ${report.trendRange.from} to ${report.trendRange.to}` : ''}`,
    coverage: `Synchronization completeness: ${report?.metadata?.completeness || 'unverified'}. Unknown figures are blank, never 0.`,
});

/* Raw source columns (the transactions export) named like an identifier —
   an id, code, number, mobile or phone, or the source's invoice and tag
   fields — are text columns, so leading zeros and long numbers survive. */
const SOURCE_IDENTIFIER = /(^|[_\s.])(id|code|no|number|mobile|phone)$|^(invno|tagid|billno|empcode|mobileno)$/i;
export const sourceExportColumns = (row) => Object.keys(row || {})
    .map((key) => (SOURCE_IDENTIFIER.test(key) ? { key, label: key, text: true } : { key, label: key }));

/* The Other category holds mapped Others and Unclassified (no main category)
   together. Its showroom export splits the context value into both buckets
   (U154), summed over the observed months of the same 13-month context as the
   value column, from each month's five-bucket `buckets`. A showroom with no
   observed month, or any observed month whose bucket amount is unknown or not
   reported, gets null (blank), never 0. */
const contextBucketValue = (row, slug) => {
    const observed = (row.monthly || []).filter(month => month.coverage);
    if (!observed.length) return null;
    let paise = 0;
    for (const month of observed) {
        const entry = Array.isArray(month.buckets) ? month.buckets.find(bucket => bucket?.slug === slug) : null;
        if (!entry || !hasSalesNumber(entry.value)) return null;
        paise += Math.round(Number(entry.value) * 100);
    }
    return paise / 100;
};

/** The bucket columns of a category's showroom export: the Other category
 *  separates mapped Others from Unclassified; the mapped categories have none. */
export const categoryBucketColumns = cat => (cat === 'other' ? [
    { key: 'othersMappedValue', label: 'Others (mapped) context value INR' },
    { key: 'unclassifiedValue', label: 'Unclassified (no main category) context value INR' },
] : []);

export function categoryGridExportRows(report, filters, cat) {
    return (report?.rows || []).map(row => ({ ...categoryExportScope(filters, cat, report),
        code: row.code, name: row.name, activeSince: row.activeSince, coverageState: row.coverageState,
        value: row.total?.value, bills: row.total?.bills, sourceLines: row.total?.sourceLines ?? row.total?.pieces,
        ...(cat === 'other' ? { othersMappedValue: contextBucketValue(row, 'others'), unclassifiedValue: contextBucketValue(row, 'unclassified') } : {}),
        ...Object.fromEntries((row.monthly || []).map(month => [`m_${month.month}`, month.value])),
    }));
}
