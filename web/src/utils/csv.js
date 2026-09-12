/* Tiny CSV builder + browser-download helper.
   No external lib — escapes commas/quotes/newlines per RFC 4180. */

/** Loop a paginated API until ALL rows are fetched — no maxPages cap.
 *  `fetchFn` must accept ({ page, perPage, ...rest }) and resolve to either
 *  { rows, page, pages, total } OR { rows, pagination: { page, pages, total } }.
 *  Loop terminates naturally when last page is reached or empty page returned. */
export const fetchAllPages = async (fetchFn, baseArgs = {}, opts = {}) => {
    const perPage = opts.perPage || 5000;
    const all = [];
    let page  = 1;
    let total = 0;
    let columns;
    while (true) {
        const res   = await fetchFn({ ...baseArgs, page, perPage });
        const rows  = res.rows || [];
        const pages = res.pages ?? res.pagination?.pages ?? 1;
        total       = res.total ?? res.pagination?.total ?? all.length + rows.length;
        if (res.columns && !columns) columns = res.columns;
        all.push(...rows);
        if (rows.length === 0 || page >= pages) break;
        page += 1;
    }
    return columns ? { rows: all, total, columns } : { rows: all, total };
};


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

/** Download CSV text or an already encoded server CSV Blob without changing it. */
export const downloadCsv = (filename, csvContent) => {
    const blob = csvContent instanceof Blob ? csvContent
        : new Blob(['﻿' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href     = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
};
