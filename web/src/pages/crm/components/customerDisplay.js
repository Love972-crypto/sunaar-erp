import { fullRs, prettyDate } from '../../../utils/numberFormat.js';

const compactMoney = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 2 });
const exactMoney = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const countFormat = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
/* CRM dates read DD-Mon-YYYY ("13-Sep-2026"), or "13-Sep-2026 · 14:22" with a
   time, always in India time; callers add " IST". Only the numeric parts come
   from Intl: the month name is taken from this fixed list, because en-IN Intl
   prints "Sept" and the rest of the app (prettyDate) prints "Sep". hourCycle
   h23 keeps midnight as 00:xx, never 24:xx. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const istParts = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata',
});
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})/;
const present = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
export const customerMoney = (value) => present(value) ? compactMoney.format(Number(value)) : 'Unavailable';
export const customerMoneyFull = (value) => present(value) ? exactMoney.format(Number(value)) : 'Unavailable';
/* D-Customer-360-profile-web-7: the canvas prints money as full
   Indian-grouped rupees ("₹3,24,300"), a negative amount with a leading
   minus sign ("−₹18,500") and zero as "₹0" (never "−₹0"). Missing is
   "Unavailable" (same word as customerMoneyFull); fullRs(null) alone would
   print ₹0. Paise are rounded for display; the exact figure stays in
   customerMoneyFull (the tooltip). Dates and names still use "—". */
export const customerMoneyExact = (value) => {
    if (!present(value)) return 'Unavailable';
    const amount = Math.round(Number(value));
    if (amount === 0) return fullRs(0);
    return amount < 0 ? `−${fullRs(Math.abs(amount))}` : fullRs(amount);
};
export const customerCount = (value) => present(value) ? countFormat.format(Number(value)) : 'Unavailable';
/* The IST calendar day and HH:mm of an instant, or null when unreadable. */
const istDayTime = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const part = {};
    for (const { type, value: text } of istParts.formatToParts(date)) part[type] = text;
    const month = MONTHS[Number(part.month) - 1];
    if (!month || !part.day || !part.year) return null;
    return { day: part.day, month, year: part.year, time: `${part.hour}:${part.minute}` };
};
export const customerDate = (value, includeTime = false) => {
    if (!value) return '—';
    const at = istDayTime(value);
    if (!at) return '—';
    const day = `${at.day}-${at.month}-${at.year}`;
    return includeTime ? `${day} · ${at.time}` : day;
};
/* A DATE is a calendar day, never an instant: DD-Mon-YYYY through the app's
   shared prettyDate, with no time-zone shift; anything else is "—". */
export const customerCalendarDate = (value) => {
    if (typeof value !== 'string') return '—';
    const match = ISO_DAY.exec(value);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12 || Number(match[3]) < 1 || Number(match[3]) > 31) return '—';
    return prettyDate(value.slice(0, 10));
};
/* Day and month only ("20-Sep"), for an occasion whose year is not real. */
export const customerDayMonth = (value) => {
    const full = customerCalendarDate(value);
    return full === '—' ? full : full.slice(0, 6);
};
/* A short IST stamp for a KPI value (canvas "16-Sep 11:30"): the year is
   added only when it differs from the reference year (default: this year in
   India), so a far-off date never loses its year. Callers add " IST". */
export const customerShortStamp = (value, reference = new Date()) => {
    const at = istDayTime(value);
    if (!at) return '—';
    const ref = istDayTime(reference);
    const year = ref && ref.year === at.year ? '' : `-${at.year}`;
    return `${at.day}-${at.month}${year} ${at.time}`;
};
/* The IST calendar day ("YYYY-MM-DD") of an instant, or null. */
export const customerIstDay = (value) => {
    const at = istDayTime(value);
    return at ? `${at.year}-${String(MONTHS.indexOf(at.month) + 1).padStart(2, '0')}-${at.day}` : null;
};
/* Whole IST calendar days from a due instant to the as-of instant (canvas
   "Overdue 2 days"); null when either is missing or unreadable. */
export const customerOverdueDays = (dueAt, asOfAt) => {
    const due = customerIstDay(dueAt);
    const asOf = customerIstDay(asOfAt);
    if (!due || !asOf) return null;
    return Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 86_400_000);
};
/* Source codes read in sentence case ("no_answer" → "No answer"), as the
   canvas and the OQ-15 disposition list write them. */
export const customerStatus = (value) => {
    const text = value ? String(value).replace(/_/g, ' ').trim() : '';
    return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : 'Not recorded';
};
