/* ───────────────────────────────────────────────────────────────────────
   Number formatters — Indian short notation (k / L / Cr).
   ─────────────────────────────────────────────────────────────────── */

/** Strip trailing zero decimals: 5.00 → 5, 5.50 → 5.5, 5.55 → 5.55 */
const trim = (n, places) => {
    const fixed = Number(n).toFixed(places);
    return fixed.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
};

/** Compact Indian formatter. Returns a string like:
 *   123    → "123"
 *   1500   → "1.5k"
 *   125000 → "1.25 L"
 *   25000000 → "2.5 Cr"
 *
 * `precision` controls decimals (default 2). Negative numbers handled. */
export const compactN = (value, precision = 2) => {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return '0';
    const abs  = Math.abs(num);
    const sign = num < 0 ? '-' : '';

    if (abs >= 1_00_00_000)   return `${sign}${trim(abs / 1_00_00_000,   precision)} Cr`;
    if (abs >= 1_00_000)      return `${sign}${trim(abs / 1_00_000,      precision)} L`;
    if (abs >= 1_000)         return `${sign}${trim(abs / 1_000,         precision)}k`;
    return `${sign}${trim(abs, 0)}`;
};

/** Compact rupee: prefix ₹. Used in KPI cards across Sales pages. */
export const compactRs = (value, precision = 2) =>
    `₹${compactN(value, precision)}`;

/** Full Indian comma format: 2,84,04,42,558 (no abbreviation). */
export const fullN = (value, digits = 0) =>
    Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: digits });

export const fullRs = (value) => `₹${fullN(value, 0)}`;

/** "2025-05" → "May 2025"  ·  "2026-01" → "Jan 2026" */
const _MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export const prettyMonth = (yyyyMM) => {
    if (!yyyyMM || typeof yyyyMM !== 'string') return '—';
    const m = /^(\d{4})-(\d{2})$/.exec(yyyyMM);
    if (!m) return yyyyMM;
    const year  = m[1];
    const month = _MONTH_NAMES[Number(m[2]) - 1] || m[2];
    return `${month} ${year}`;
};
