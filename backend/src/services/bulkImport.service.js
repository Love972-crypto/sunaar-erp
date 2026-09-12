/* ───────────────────────────────────────────────────────────────────────
   Bulk import helper — parses an uploaded Excel/CSV file into rows of
   objects keyed by the header row.  Handles .xlsx, .xls and .csv via
   the `xlsx` package (it auto-detects format from the buffer).
   ─────────────────────────────────────────────────────────────────── */

import xlsx from 'xlsx';

const NORMALISE_KEY = (k) =>
    String(k).trim().toLowerCase().replace(/[\s\-]+/g, '_').replace(/[^a-z0-9_]/g, '');

/**
 * Parse a multer-style buffer into rows.
 *
 * @param {Buffer} buffer
 * @param {string} filename   — used only to detect CSV vs Excel
 * @returns {Array<object>}   — array of rows, keys lowercased+snake_cased
 */
export const parseSheet = (buffer, filename = '') => {
    const wb = xlsx.read(buffer, { type: 'buffer', cellDates: true });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) return [];
    const ws = wb.Sheets[sheetName];
    const rawRows = xlsx.utils.sheet_to_json(ws, { defval: '', raw: true });

    return rawRows.map((row) => {
        const out = {};
        for (const k of Object.keys(row)) {
            const nk = NORMALISE_KEY(k);
            if (!nk) continue;
            let v = row[k];
            if (typeof v === 'string') v = v.trim();
            out[nk] = v;
        }
        return out;
    });
};

/** Generate a CSV string from rows + columns config. */
export const rowsToCsv = (rows, columns, { includeHeader = true, strictText = false } = {}) => {
    const escape = (v, numeric = false) => {
        if (v === null || v === undefined) return '';
        const s = String(v);
        // Prevent formula injection by prefixing formula-like characters
        // Typed finite decimal values keep their sign/precision. Other values
        // are text, including unexpected formula-like input in a numeric field.
        const isNumber = numeric && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(s);
        const needsFormulaGuard = !isNumber && (strictText
            ? /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(s)
            : /^[=+\-@\t]/.test(s));
        const guarded = needsFormulaGuard ? `'${s}` : s;
        // Apply CSV quoting if needed
        if (/[",\n\r]/.test(guarded)) return `"${guarded.replace(/"/g, '""')}"`;
        return guarded;
    };
    const header = columns.map((c) => escape(c.header || c.key)).join(',');
    const body   = rows.map((r) => columns.map((c) => escape(r[c.key], c.type === 'number')).join(',')).join('\r\n');
    return includeHeader ? header + '\r\n' + body : body;
};
