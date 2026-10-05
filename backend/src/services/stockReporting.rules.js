import { dateOnly } from '../utils/dateOnly.js';
export const stockToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
export const stockDate = (value, now = new Date()) => {
    const date = value == null ? stockToday(now) : value;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
        || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
        || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date || date > stockToday(now)) {
        throw Object.assign(new Error('Choose a valid stock date on or before today in India.'), { status: 400 });
    }
    return date;
};
export const stockText = (value, label = 'Search', max = 120) => {
    if (value == null) return '';
    if (typeof value !== 'string' || value.length > max) throw Object.assign(new Error(`${label} is invalid.`), { status: 400 });
    return value.trim();
};
/* A stock product or MFG name to compare with SQL TRIM/BTRIM, which strips spaces
   only. A JS trim() would also strip a tab or a no-break space and match another
   POS name (the Category Norms drill, 5-Oct-2026). */
export const stockNameText = (value, label = 'Search', max = 120) => {
    if (value == null) return '';
    if (typeof value !== 'string' || value.length > max) throw Object.assign(new Error(`${label} is invalid.`), { status: 400 });
    return value.replace(/^ +| +$/g, '');
};
export const stockCalendarDay = dateOnly;
export const stockNumber = value => !['number','string'].includes(typeof value) || (typeof value==='string' && !value.trim()) || !Number.isFinite(Number(value)) ? null : Number(value);
export const stockDecimal = value => stockNumber(value) == null ? null : String(value);
export const stockDecimalSum = values => {
    if (values.some(value => value == null || !/^[0-9]+([.][0-9]+)?$/.test(String(value)))) return null;
    const scale = values.reduce((max,value) => Math.max(max,(String(value).split('.')[1] || '').length),0);
    const sum = values.reduce((total,value) => {
        const [whole,fraction=''] = String(value).split('.');
        return total + BigInt(whole + fraction.padEnd(scale,'0'));
    },0n).toString().padStart(scale+1,'0');
    return scale ? `${sum.slice(0,-scale)}.${sum.slice(-scale)}` : sum;
};
export const stockPercent = (value, total) => stockNumber(value) == null || stockNumber(total) == null ? null
    : Number(total) > 0 ? Number((Number(value) / Number(total) * 100).toFixed(1)) : 0;
export const stockNumericSql = (column, columns) => {
    if (!column || (columns && !columns.has(column))) return 'NULL::numeric';
    const identifier = `"${String(column).replace(/"/g, '""')}"`;
    return `(CASE WHEN BTRIM(${identifier}::text) ~ '^[0-9]+([.][0-9]+)?$' THEN BTRIM(${identifier}::text)::numeric ELSE NULL END)`;
};
/** A known empty group sums to zero. Any unknown member makes its total unknown. */
export const stockSumSql = (expression, filter = '') => {
    const suffix = filter ? ` FILTER (WHERE ${filter})` : '';
    return `(CASE WHEN COUNT(*)${suffix} = 0 THEN 0::numeric
        WHEN COUNT(${expression})${suffix} < COUNT(*)${suffix} THEN NULL
        ELSE SUM(${expression})${suffix} END)`;
};
