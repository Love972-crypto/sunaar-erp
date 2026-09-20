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

/* compactRsLoss — always render the magnitude with a leading "−" so
 * losses / returns / refunds read unambiguously (e.g. "−₹1.10 Cr").
 * If the input is 0, returns "₹0" (no sign).
 * Use this anywhere a value SEMANTICALLY represents a loss / return,
 * regardless of whether the underlying number happens to be positive
 * (magnitude) or already-negative. */
export const compactRsLoss = (value, precision = 2) => {
    const num = Number(value || 0);
    if (!Number.isFinite(num) || num === 0) return '₹0';
    return `−${compactRs(Math.abs(num), precision)}`;
};

/* formatPct — apply the dashboard's tiered percentage display:
 *   pct == 0               → "—"
 *   0 < pct < 0.1          → "<0.1%"
 *   0.1 <= pct              → "X.X%"  (one decimal by default)
 * Never displays a misleading "0.0%" for a non-zero value. */
export const formatPct = (value, precision = 1) => {
    const num = Number(value || 0);
    if (!Number.isFinite(num) || num === 0) return '—';
    if (num > 0 && num < 0.1) return '<0.1%';
    if (num < 0 && num > -0.1) return '>−0.1%';
    return `${num.toFixed(precision)}%`;
};

/* formatPctKnown — zero-preserving percentage for figures where a real 0%
 * (for example ₹0 actual against a positive target) must look different
 * from missing data:
 *   null / undefined / '' / non-numeric → "Not available"
 *   0                                   → "0.0%"   (at the given precision)
 *   0 < |pct| < smallest step           → "<0.1%" / ">-0.1%"
 *                                          ("<1%" / ">-1%" at precision 0)
 *   otherwise                           → "X.X%"
 * Unlike formatPct it never turns a known zero into "—", and a known
 * non-zero value never rounds to "0%" or "-0%". Negative values always use
 * the ASCII hyphen-minus, the same sign toFixed and Intl.NumberFormat emit. */
export const formatPctKnown = (value, precision = 1) => {
    if (value === null || value === undefined) return 'Not available';
    if (typeof value === 'string' && value.trim() === '') return 'Not available';
    const num = Number(value);
    if (!Number.isFinite(num)) return 'Not available';
    const places = Math.max(0, Math.trunc(Number(precision) || 0));
    if (num === 0) return `${(0).toFixed(places)}%`;
    const step = 1 / (10 ** places);
    if (num > 0 && num < step) return `<${step.toFixed(places)}%`;
    if (num < 0 && num > -step) return `>-${step.toFixed(places)}%`;
    return `${num.toFixed(places)}%`;
};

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
