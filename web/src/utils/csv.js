/* Tiny CSV builder + browser-download helper.
   No external lib — escapes commas/quotes/newlines per RFC 4180. */

const escapeCell = (v) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'string' ? v : String(v);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
};

/** Convert array of plain objects → CSV string.
 *  `columns` is [{ key, label, format? }]. */
export const toCsv = (rows, columns) => {
    const head = columns.map((c) => escapeCell(c.label ?? c.key)).join(',');
    const body = rows.map((r) =>
        columns.map((c) => {
            const raw = c.key.split('.').reduce((o, k) => (o == null ? o : o[k]), r);
            const val = c.format ? c.format(raw, r) : raw;
            return escapeCell(val);
        }).join(',')
    ).join('\n');
    return head + '\n' + body;
};

/** Trigger browser file-download of a CSV string. */
export const downloadCsv = (filename, csvString) => {
    const blob = new Blob(['﻿' + csvString], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
};
