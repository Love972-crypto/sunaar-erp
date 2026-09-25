/** Indian grouping and the design's date words. Display only. */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const MISSING = {
    noData: 'No data',
    target: 'Target not set',
    role: 'Not available for your role',
    source: 'Source not configured',
};

const pad2 = (n) => String(n).padStart(2, '0');

export function groupIndian(intStr) {
    if (intStr.length <= 3) return intStr;
    const last3 = intStr.slice(-3);
    const rest = intStr.slice(0, -3);
    return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

export function formatNumber(n, options = {}) {
    if (n == null || n === '' || Number.isNaN(Number(n))) return options.empty != null ? options.empty : '—';
    let value = Number(n);
    const neg = value < 0;
    value = Math.abs(value);
    const decimals = options.decimals == null ? (Number.isInteger(value) ? 0 : 2) : options.decimals;
    const [whole, frac] = value.toFixed(decimals).split('.');
    const out = groupIndian(whole) + (frac ? `.${frac}` : '');
    return `${neg ? '−' : ''}${out}`;
}

function formatCompact(value) {
    const abs = Math.abs(value);
    /* Only a decimal part loses trailing zeros: "10" (₹10K) must never become "1". */
    const trim = (text) => (text.includes('.') ? text.replace(/\.?0+$/, '') : text);
    if (abs >= 1e7) return `${trim((value / 1e7).toFixed(abs >= 1e8 ? 1 : 2))}Cr`;
    if (abs >= 1e5) return `${trim((value / 1e5).toFixed(abs >= 1e6 ? 1 : 2))}L`;
    if (abs >= 1e3) return `${trim((value / 1e3).toFixed(abs >= 1e4 ? 0 : 1))}K`;
    /* Under ₹1,000 an amount is shown to the paisa at most: an average per
       bill arrives unrounded and printed "₹50.0833333333" across two lines of
       a phone tile. */
    return trim(value.toFixed(2));
}

export function formatMoney(n, options = {}) {
    if (n == null || n === '' || Number.isNaN(Number(n))) return options.empty != null ? options.empty : '—';
    const value = Number(n);
    const symbol = options.currency == null ? '₹' : options.currency;
    const body = options.compact
        ? formatCompact(Math.abs(value))
        : formatNumber(Math.abs(value), { decimals: options.decimals == null ? 0 : options.decimals, empty: '' });
    return `${value < 0 ? '−' : ''}${symbol}${body}`;
}

export function toDate(value) {
    if (value == null || value === '') return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    const iso = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    const words = String(value).match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})/);
    if (words) {
        const month = MONTHS_SHORT.findIndex((name) => name.toLowerCase() === words[2].toLowerCase());
        if (month > -1) return new Date(Number(words[3]), month, Number(words[1]));
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatDate(value) {
    const date = toDate(value);
    if (!date) return '';
    return `${pad2(date.getDate())}-${MONTHS_SHORT[date.getMonth()]}-${date.getFullYear()}`;
}

export function formatTime(value, options = {}) {
    const date = value instanceof Date ? value : toDate(value);
    if (!date) return '';
    let hours = date.getHours();
    let suffix = '';
    if (options.hour12) {
        suffix = hours < 12 ? ' am' : ' pm';
        hours = hours % 12 || 12;
    }
    let out = `${pad2(hours)}:${pad2(date.getMinutes())}`;
    if (options.seconds !== false) out += `:${pad2(date.getSeconds())}`;
    return out + suffix;
}

export function formatDateTime(value) {
    const date = toDate(value);
    return date ? `${formatDate(date)} ${formatTime(date)}` : '';
}

export function formatRange(start, end) {
    const a = toDate(start);
    const b = toDate(end);
    if (!a && !b) return '';
    if (!b) return formatDate(a);
    if (!a) return formatDate(b);
    return `${formatDate(a)} – ${formatDate(b)}`;
}

export function sameDay(a, b) {
    return a && b
        && a.getFullYear() === b.getFullYear()
        && a.getMonth() === b.getMonth()
        && a.getDate() === b.getDate();
}

export function prefersReducedMotion() {
    return typeof window !== 'undefined'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function leaveMs() {
    return prefersReducedMotion() ? 1 : 160;
}

export { MONTHS_SHORT };
