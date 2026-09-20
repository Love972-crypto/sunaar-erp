import { reportingDateRange } from './reportingDates.js';

const badInput = message => Object.assign(new Error(message), { status: 400 });
const blank = value => value == null || value === '';

export const reportDateYmd = value => {
    if (typeof value !== 'string') throw badInput('Choose a valid source date.');
    const text = value.trim();
    const dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
    const ymd = dmy ? `${dmy[3]}-${dmy[2]}-${dmy[1]}` : text;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) throw badInput('Choose a valid source date.');
    return reportingDateRange(ymd, ymd).from;
};

export const reportSqlDate = value => {
    const ymd = reportDateYmd(value);
    return `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;
};

export const reportDateInputs = (body = {}, { optional = false } = {}) => {
    if (blank(body.fromDate) && blank(body.toDate) && optional) return { fromDate: null, toDate: null, requestedRange: null };
    if (blank(body.fromDate) || blank(body.toDate)) throw badInput(optional
        ? 'Choose both dates or leave both empty for the source default.' : 'Choose both a start and an end date.');
    const range = reportingDateRange(reportDateYmd(body.fromDate), reportDateYmd(body.toDate));
    return { fromDate: reportSqlDate(range.from), toDate: reportSqlDate(range.to), requestedRange: range };
};

export const reportPositiveInteger = (value, { label, optional = false, defaultValue = null } = {}) => {
    if (blank(value) && optional) return defaultValue;
    if ((typeof value !== 'number' && typeof value !== 'string') || !/^[1-9]\d*$/.test(String(value))
        || !Number.isSafeInteger(Number(value)) || Number(value) > 2147483647) {
        throw badInput(`${label || 'Value'} must be a positive whole number.`);
    }
    return Number(value);
};

// The configured node-mssql Tedious driver uses useUTC=true for SQL DATETIME.
// A date-only parameter therefore needs UTC calendar fields, not local midnight.
export const reportSqlDateTime = value => {
    if (value == null) return null;
    const ymd = reportDateYmd(value);
    if (ymd < '1753-01-01') throw badInput('This source accepts dates from 1753 onward.');
    return new Date(`${ymd}T00:00:00.000Z`);
};
