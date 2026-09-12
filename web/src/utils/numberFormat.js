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

/* MISSING IS NOT ZERO (AGENTS.md rule 28).
 *
 * These formatters used to do `Number(value || 0)`, so a null / undefined /
 * empty per-branch or per-source metric rendered as "0" or "₹0" — a fabricated
 * measurement, and for money a fabricated financial figure. They now return the
 * em-dash sentinel the app already uses elsewhere for absent data (Dashboard's
 * `count()`, formatPct, the ledger cells).
 *
 * A REAL numeric zero is untouched and still renders "0" / "₹0": we measured and
 * got zero, which is a fact worth showing. Only genuinely absent input changes,
 * i.e. only output that was previously wrong.
 *
 * `—` is deliberate over a phrase like "No data": these run inside dense numeric
 * table cells, KPI tiles and `title` tooltips where a long string would break
 * alignment. Where a page wants prose, it should guard before calling (see
 * `hasNumber` in Dashboard.jsx / `founderNumber` in FounderCustomerInsights). */
export const MISSING = '—';

export const isMissing = (value) => value === null || value === undefined
    || (typeof value === 'string' && value.trim() === '')
    || !Number.isFinite(Number(value));

/* Lakh/Crore compact format. Worked example for an exact value:
 *   2,579,332 → 2579332 / 100000 = 25.79332
 *              → round to 2 dp   = 25.79
 *              → "25.79 L"
 *   So the headline ALWAYS reflects rounded-to-precision lakhs/crores.
 *   Hover the value (title="₹XX,XX,XXX") to see the exact rupee figure. */
export const compactN = (value, precision = 2) => {
    if (isMissing(value)) return MISSING;
    const num = Number(value);
    const abs  = Math.abs(num);
    /* U+2212 MINUS SIGN, not an ASCII hyphen (UX_RULES Law 12). compactRsLoss
       already used the correct glyph. formatPct is fixed the same way below, so
       the `.replace('-', '−')` calls in Dashboard.jsx become no-ops. */
    const sign = num < 0 ? '−' : '';

    if (abs >= 1_00_00_000) return `${sign}${trim(abs / 1_00_00_000, precision)} Cr`;
    if (abs >= 1_00_000)    return `${sign}${trim(abs / 1_00_000, precision)} L`;
    if (abs >= 1_000)       return `${sign}${trim(abs / 1_000, precision)}k`;
    return `${sign}${trim(abs, 0)}`;
};

export const compactRs = (value, precision = 2) => (isMissing(value)
    ? MISSING
    : `₹${compactN(value, precision)}`);

export const fullN = (value, digits = 0) => (isMissing(value)
    ? MISSING
    : Number(value).toLocaleString('en-IN', { maximumFractionDigits: digits }));

export const fullRs = (value) => (isMissing(value) ? MISSING : `₹${fullN(value, 0)}`);

/* compactRsLoss — always render the magnitude with a leading "−" so
 * losses / returns / refunds read unambiguously (e.g. "−₹1.10 Cr").
 * If the input is 0, returns "₹0" (no sign).
 * Use this anywhere a value SEMANTICALLY represents a loss / return,
 * regardless of whether the underlying number happens to be positive
 * (magnitude) or already-negative. */
export const compactRsLoss = (value, precision = 2) => {
    if (isMissing(value)) return MISSING;
    const num = Number(value);
    if (num === 0) return '₹0';                  // a real, measured zero loss
    return `−${compactRs(Math.abs(num), precision)}`;
};

/* formatPct — tiered percentage display:
 *   absent (null/undefined/NaN) → "—"   (missing, not measured)
 *   pct == 0                    → "0%"  (measured zero — a real fact)
 *   0 < |pct| < 0.1             → "<0.1%" / ">−0.1%"
 *   otherwise                   → "X.X%" (one decimal by default)
 * Never displays a misleading "0.0%" for a small non-zero value, and never
 * hides a real 0% behind the missing sentinel. */
export const formatPct = (value, precision = 1) => {
    if (isMissing(value)) return MISSING;
    const num = Number(value);
    /* A measured 0% is a fact — show it. Previously this returned the missing
       sentinel for a real zero, the mirror of the missing-is-zero bug, which is
       why Dashboard.jsx wraps this call with its own `Number(v) === 0` check. */
    if (num === 0) return '0%';
    if (num > 0 && num < 0.1) return '<0.1%';
    if (num < 0 && num > -0.1) return '>−0.1%';
    /* toFixed emits an ASCII hyphen; swap in U+2212 (UX_RULES Law 12). This is
       what the `.replace('-', '−')` calls in Dashboard.jsx were compensating
       for — they are now no-ops. */
    return `${num.toFixed(precision).replace('-', '−')}%`;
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
