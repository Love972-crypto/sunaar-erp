import { businessToday } from './salesReporting.js';

export const defaultReportParameters = report => ({
    fromDate: report?.needsDates && !report.datesOptional ? businessToday() : '',
    toDate: report?.needsDates && !report.datesOptional ? businessToday() : '',
    prematuredInstNo: report?.needsPrematuredInstNo ? String(report.prematuredInstNoDefault ?? 6) : '', boid: '',
});
export const normalizeReportParameters = (report, values) => ({
    fromDate: report?.needsDates ? values.fromDate || '' : '',
    toDate: report?.needsDates ? values.toDate || '' : '',
    prematuredInstNo: report?.needsPrematuredInstNo ? values.prematuredInstNo ?? '' : '',
    boid: report?.needsBoid ? values.boid || '' : '',
});
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number(value.slice(0, 4)) > 0
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export const reportParameterError = (report, values, branchOptions = []) => {
    if (report?.needsDates && !(report.datesOptional && !values.fromDate && !values.toDate)) {
        if (!validDate(values.fromDate)) return { field: 'fromDate', message: 'Choose a valid start date.' };
        if (!validDate(values.toDate)) return { field: 'toDate', message: 'Choose a valid end date.' };
        if (values.fromDate > values.toDate) return { field: 'fromDate', message: 'Start date must be on or before end date.' };
        if (report.key === 'sale-summary-prev-fy' && values.fromDate < '1753-01-01') return { field: 'fromDate', message: 'This source accepts dates from 1753 onward.' };
    }
    if (report?.needsPrematuredInstNo && (!/^[1-9]\d*$/.test(values.prematuredInstNo)
        || Number(values.prematuredInstNo) > 2147483647)) return { field: 'prematuredInstNo', message: 'Enter a positive whole instalment count.' };
    if (report?.needsBoid && values.boid !== '' && !branchOptions.some(option => option.status === 'mapped' && String(option.boid) === values.boid)) {
        return { field: 'boid', message: 'Choose an available mapped showroom, or the source default.' };
    }
    return null;
};

export const validateReportResponse = data => {
    if (!Array.isArray(data?.rows) || !Array.isArray(data?.columns) || !Number.isSafeInteger(data.rowCount)
        || data.rowCount !== data.rows.length || data.columns.some(key => typeof key !== 'string')
        || data.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
        throw new Error('The source returned an incomplete report. Run it again.');
    }
    const columns = [...new Set([...data.columns, ...data.rows.flatMap(row => Object.keys(row))])];
    return { ...data, columns };
};
export const reportExactValue = value => value == null ? 'No data'
    : typeof value === 'object' ? JSON.stringify(value)
    : typeof value === 'number' ? new Intl.NumberFormat('en-IN', { maximumFractionDigits: 20 }).format(value)
    : String(value);
export const reportCellText = value => typeof value === 'number'
    ? new Intl.NumberFormat('en', { notation: Math.abs(value) >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 2 }).format(value)
    : reportExactValue(value);
/* One source cell as the record card shows it (RPT-02): the display text,
   and the exact source value only when the display rounds or compacts it
   (123.46K for 1,23,456.78; 1,234.57 for 1,234.5678). exact is null when
   the text already is the value, so nothing is shown twice. */
export const reportCell = value => {
    const text = reportCellText(value);
    const exact = reportExactValue(value);
    return { text, exact: text === exact ? null : exact };
};
/* A source column named like an identifier (an id, code, number, mobile or
   phone, e.g. ID, BRANCH_CODE, bill.no, MobileNo) is a text column (SEC-19):
   a spreadsheet keeps 00001 and a 12-digit mobile exactly as the source sent
   them. */
export const REPORT_IDENTIFIER_COLUMN = /(^|[_\s.])(id|code|no|number|mobile|phone)$|^(mobileno|phoneno|billno|invno|tagid|empcode)$/i;
export const reportCsvColumns = columns => columns.map(key => ({ key, label: key,
    ...(REPORT_IDENTIFIER_COLUMN.test(key) ? { text: true } : {}),
    format: (_, row) => row[key] != null && typeof row[key] === 'object' ? JSON.stringify(row[key]) : row[key] }));
export const reportPeriodLabel = parameters => parameters?.fromDate && parameters?.toDate
    ? `${parameters.fromDate} → ${parameters.toDate}` : 'Source default period';
export const reportSourceLabel = source => String(source || '').startsWith('mssql') ? 'Head-office source'
    : String(source || '').startsWith('postgres') ? 'ERP stored records' : 'Report source';
/** The SEC-19 preamble of a report CSV (U141): the report, what was
 *  requested (unrequested dimensions named), the source and when it
 *  answered, and the coverage caveat the screen shows. toReportCsv adds the
 *  row count. */
export const reportCsvMeta = result => {
    const parameters = result?.parameters || {};
    const cache = result?.cached
        ? result.cacheAgeMs == null ? 'cached, age unavailable' : `cached, ${Math.round(result.cacheAgeMs / 1000)}s old`
        : 'retrieved for this run';
    return {
        report: result?.name || 'Report',
        scope: 'The records the report source returned for this request',
        filters: [
            ['Period', reportPeriodLabel(parameters)],
            ['Showroom source ID', parameters.boid ? String(parameters.boid) : 'All showrooms the source returns'],
            ...(parameters.prematuredInstNo ? [['Prematured instalment number', String(parameters.prematuredInstNo)]] : []),
        ],
        dateBasis: parameters.fromDate && parameters.toDate ? 'The source report date field, as requested' : 'The source report default period',
        asOf: result?.receivedAt,
        coverage: 'Source reporting window and full showroom coverage are not independently confirmed.',
        notes: [['Source', `${reportSourceLabel(result?.source)} · ${cache}`], ...(result?.warning ? [['Warning', result.warning]] : [])],
    };
};
