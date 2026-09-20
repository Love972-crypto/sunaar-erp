/* ───────────────────────────────────────────────────────────────────────
   Bulk import helper — parses an uploaded Excel/CSV file into rows of
   objects keyed by the header row.  Handles .xlsx, .xls and .csv via
   the `xlsx` package (it auto-detects format from the buffer).
   ─────────────────────────────────────────────────────────────────── */

import xlsx from 'xlsx';
import { REPORT_INFO_SHEET } from '../utils/exportMeta.js';

const NORMALISE_KEY = (k) =>
    String(k).trim().toLowerCase().replace(/[\s\-]+/g, '_').replace(/[^a-z0-9_]/g, '');

/* Server exports put a 'Report info' sheet FIRST (utils/exportMeta.js
   appendReportInfoSheet). A re-uploaded export, or any future template that
   carries that sheet, must still import its data sheet, never the Field /
   Value metadata table. So the data sheet is the first one whose name,
   trimmed and case-insensitive, is not 'report info'; a workbook of nothing
   but Report info sheets falls back to the first sheet. CSV input is
   unaffected: xlsx reads it as a single 'Sheet1'. */
const REPORT_INFO_KEY = REPORT_INFO_SHEET.trim().toLowerCase();
export const dataSheetName = (sheetNames = []) => {
    if (!sheetNames.length) return null;
    return sheetNames.find((name) => String(name).trim().toLowerCase() !== REPORT_INFO_KEY) ?? sheetNames[0];
};

/**
 * Parse a multer-style buffer into rows.
 *
 * @param {Buffer} buffer
 * @param {string} filename   — used only to detect CSV vs Excel
 * @returns {Array<object>}   — array of rows, keys lowercased+snake_cased
 */
export const parseSheet = (buffer, filename = '') => {
    const wb = xlsx.read(buffer, { type: 'buffer', cellDates: true });
    const sheetName = dataSheetName(wb.SheetNames || []);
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
        // XLSX keeps the physical worksheet row even when blank rows are skipped.
        // Non-enumerable metadata does not become an imported business column.
        if (Number.isSafeInteger(row.__rowNum__)) Object.defineProperty(out, '__sourceRow', { value: row.__rowNum__ + 1 });
        return out;
    });
};

/** Generate a CSV string from rows + columns config. */
export const rowsToCsv = (rows, columns) => {
    const escape = (v) => {
        if (v === null || v === undefined) return '';
        const s = String(v);
        /* Prevent formula injection by prefixing formula-like characters.
           Numbers are VALUES, not formulas: this stringified first and then
           guarded anything opening with '-', so a real -5 left as the text '-5
           and no longer summed in the sheet. number/bigint and plain numeric
           literals are therefore exempt. The pattern otherwise matches the
           client guard in web/src/utils/csv.js, including the leading
           whitespace / BOM and the bare control characters it covers but this
           one used to miss (a leading space or \r walked straight past). */
        const numericLiteral = typeof v === 'number' || typeof v === 'bigint'
            || /^-?\d+(\.\d+)?$/.test(s.trim());
        const needsFormulaGuard = !numericLiteral
            && (/^[\s﻿]*[=+\-@]/u.test(s) || /^[\t\r\n]/u.test(s));
        const guarded = needsFormulaGuard ? `'${s}` : s;
        // Apply CSV quoting if needed
        if (/[",\n\r]/.test(guarded)) return `"${guarded.replace(/"/g, '""')}"`;
        return guarded;
    };
    const header = columns.map((c) => escape(c.header || c.key)).join(',');
    const body   = rows.map((r) => columns.map((c) => escape(r[c.key])).join(',')).join('\r\n');
    return header + '\r\n' + body;
};
