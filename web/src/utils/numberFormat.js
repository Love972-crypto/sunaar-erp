const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* Round HALF-AWAY-FROM-ZERO at the requested decimal place, then drop
 * superfluous trailing zeros (e.g. 25.50 → 25.5, 25.00 → 25). We do the
 * Math.round step explicitly on a scaled integer so we never rely on
 * toFixed's rounding which can banker-round in some engines. */
const trim = (n, places) => {
    const factor = Math.pow(10, places);
    const rounded = Math.round(Number(n) * factor) / factor;
    const fixed = rounded.toFixed(places);
    return fixed.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
};

/* Lakh/Crore compact format. Worked example for an exact value:
 *   2,579,332 → 2579332 / 100000 = 25.79332
 *              → round to 2 dp   = 25.79
 *              → "25.79 L"
 *   So the headline ALWAYS reflects rounded-to-precision lakhs/crores.
 *   Hover the value (title="₹XX,XX,XXX") to see the exact rupee figure. */
export const compactN = (value, precision = 2) => {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '0';
    const abs  = Math.abs(num);
    const sign = num < 0 ? '-' : '';

    if (abs >= 1_00_00_000) return `${sign}${trim(abs / 1_00_00_000, precision)} Cr`;
    if (abs >= 1_00_000)    return `${sign}${trim(abs / 1_00_000, precision)} L`;
    if (abs >= 1_000)       return `${sign}${trim(abs / 1_000, precision)}k`;
    return `${sign}${trim(abs, 0)}`;
};

export const compactRs = (value, precision = 2) =>
    `₹${compactN(value, precision)}`;

export const fullN = (value, digits = 0) =>
    Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });

export const fullRs = (value) => `₹${fullN(value, 0)}`;

export const prettyMonth = (yyyyMM) => {
    if (!yyyyMM || typeof yyyyMM !== 'string') return '-';
    const m = /^(\d{4})-(\d{2})$/.exec(yyyyMM);
    if (!m) return yyyyMM;
    const month = MONTH_NAMES[Number(m[2]) - 1] || m[2];
    return `${month} ${m[1]}`;
};

export const prettyDate = (yyyyMMdd) => {
    if (!yyyyMMdd || typeof yyyyMMdd !== 'string') return '-';
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(yyyyMMdd);
    if (!m) return yyyyMMdd;
    const month = MONTH_NAMES[Number(m[2]) - 1] || m[2];
    return `${m[3]}-${month}-${m[1]}`;
};
