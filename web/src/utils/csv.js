/* Tiny CSV builder + browser-download helper.
   No external lib — escapes commas/quotes/newlines per RFC 4180. */

/** Loop a paginated API until ALL rows are fetched — no maxPages cap.
 *  `fetchFn` must accept ({ page, perPage, ...rest }) and resolve to either
 *  { rows, page, pages, total } OR { rows, pagination: { page, pages, total } }.
 *  A total without a page count is supported (including server-capped page
 *  sizes). Inconsistent metadata or an early empty page fails the export;
 *  partial financial data must never be downloaded as a complete report. */
export const fetchAllPages = async (fetchFn, baseArgs = {}, opts = {}) => {
    const perPage = opts.perPage || 5000;
    const all = [];
    let page  = 1;
    let total = null;
    let columns;
    while (true) {
        const res   = await fetchFn({ ...baseArgs, page, perPage });
        const rows  = res.rows || [];
        if (!Array.isArray(rows)) throw new Error('Export returned invalid rows. Refresh the report and try again.');
        const integer = value => value == null || value === '' ? null
            : Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : NaN;
        const pages = integer(res.pages ?? res.pagination?.pages);
        const receivedPage = integer(res.page ?? res.pagination?.page);
        const receivedTotal = integer(res.total ?? res.pagination?.total);
        if ([pages, receivedPage, receivedTotal].some(Number.isNaN)
            || (receivedPage != null && receivedPage !== page)) {
            throw new Error('Export pagination is inconsistent. Refresh the report and try again.');
        }
        if (receivedTotal != null) {
            if (total != null && total !== receivedTotal) throw new Error('Report records changed during export. Refresh and try again.');
            total = receivedTotal;
        }
        if (res.columns && !columns) columns = res.columns;
        all.push(...rows);
        if (total != null && all.length > total) throw new Error('Export returned more records than reported. Refresh and try again.');
        const finished = total != null ? all.length === total : pages == null || page >= pages;
        if (finished) break;
        if (rows.length === 0 || (pages != null && page >= pages)) {
            throw new Error('Export stopped before all records were received. Refresh and try again.');
        }
        page += 1;
    }
    total ??= all.length;
    return columns ? { rows: all, total, columns } : { rows: all, total };
};


const escapeCell = (v) => {
    if (v === null || v === undefined) return '';
    // Spreadsheet applications execute formula-like text even in quoted CSV
    // cells. Keep actual numbers numeric; neutralize untrusted text/labels.
    const text = typeof v === 'string' ? v : String(v);
    /* A plain numeric literal is a VALUE, not a formula. Callers hand us
       already-stringified figures (stockCsvNumber, the raw stock tag columns),
       so guarding every string that opens with '-' exported returns, deltas and
       negative stock counts as TEXT \u2014 they stopped summing in the sheet.
       '-12.5' is therefore exempt; '+1', '-1+2', '-' and '=\u2026' are not numeric
       literals and stay guarded. Non-strings were never guarded. */
    const numericLiteral = typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(text.trim());
    const unsafeText = typeof v === 'string' && !numericLiteral
        && (/^[\s\uFEFF]*[=+@-]/u.test(text) || /^[\t\r\n]/u.test(text));
    const s = unsafeText ? `'${text}` : text;
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
};

/* A spreadsheet opening a CSV turns number-like text into a number, date,
   time or percentage: '0012' becomes 12, a 12-digit mobile number becomes
   9.19877E+11, '12-05' becomes a date and '(12)' becomes -12. An identifier
   has to survive that, so a text column writes such a value as the Excel text
   literal ="0012". Only number-like values are wrapped: digits with spaces,
   signs, separators, brackets or a percent sign, or a plain exponent. None of
   them can hold a quote or formula syntax, and a string literal is never
   executed. Everything else, including '=cmd', goes through the same formula
   guard as every other cell. Excel caps a formula string at 255 characters. */
const NUMBER_LIKE = /^[\d +\-.,/:()%]+$/u;
const EXPONENT_LIKE = /^[+-]?\d+(\.\d+)?e[+-]?\d+$/iu;
const textCell = (v) => {
    if (v === null || v === undefined) return '';
    const text = typeof v === 'string' ? v : String(v);
    if (text.length <= 255 && /\d/u.test(text) && (NUMBER_LIKE.test(text) || EXPONENT_LIKE.test(text))) {
        /* The value holds no quote (see NUMBER_LIKE); RFC 4180 then doubles
           the literal's own quotes, so ="0012" is stored as "=""0012""" in
           the file. */
        return `"${`="${text}"`.replace(/"/g, '""')}"`;
    }
    return escapeCell(text);
};

/** Convert array of plain objects → CSV string.
 *  `columns` is [{ key, label, format?, text? }]. `text: true` marks an
 *  identifier column (customer code, bill number, mobile, account number):
 *  a number-like value is written so a spreadsheet keeps it as text, leading
 *  zeros included. */
export const toCsv = (rows, columns) => {
    const head = columns.map((c) => escapeCell(c.label ?? c.key)).join(',');
    const body = rows.map((r) =>
        columns.map((c) => {
            const raw = c.key.split('.').reduce((o, k) => (o == null ? o : o[k]), r);
            const val = c.format ? c.format(raw, r) : raw;
            return c.text ? textCell(val) : escapeCell(val);
        }).join(',')
    ).join('\n');
    return head + '\n' + body;
};

/* ─── Report metadata (SEC-19, CRM-25) ─────────────────────────────────
   Every client export states what it is: report, scope, applied filters,
   date basis, timezone, generation time, as-of time, coverage and its row
   count. The preamble rows are '# key,value' and a blank line separates them
   from the table, so a reader (or a script) can find the header. */

export const REPORT_TIME_ZONE = 'Asia/Kolkata';

const IST_PARTS = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/** 'YYYY-MM-DD HH:mm:ss IST' (or without seconds) for a Date, epoch or ISO
 *  timestamp; '' when the value is missing or not a real instant. */
export const istTimestamp = (value, { seconds = true } = {}) => {
    if (value === null || value === undefined || value === '') return '';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const part = Object.fromEntries(IST_PARTS.formatToParts(date).map(({ type, value: text }) => [type, text]));
    const time = seconds ? `${part.hour}:${part.minute}:${part.second}` : `${part.hour}:${part.minute}`;
    return `${part.year}-${part.month}-${part.day} ${time} IST`;
};

const metaValue = (value) => {
    if (Array.isArray(value)) return value.filter((item) => item !== null && item !== undefined && item !== '').join('; ');
    return value;
};

/* Filters arrive as [[label, value]], [{ label, value }] or { label: value }.
   A filter without a value is left out; callers name "All showrooms" and the
   like explicitly, so an unfiltered dimension still reads as a choice. */
const filterEntries = (filters) => {
    if (!filters) return [];
    const list = Array.isArray(filters)
        ? filters.map((item) => (Array.isArray(item) ? item : [item?.label, item?.value]))
        : Object.entries(filters);
    return list
        .map(([label, value]) => [label, metaValue(value)])
        .filter(([label, value]) => label && value !== null && value !== undefined && value !== '');
};

/** The '# key,value' preamble alone, ending without the blank line. For a
 *  report with several tables; toReportCsv is the one-table form.
 *  meta: { report, scope?, filters?, dateBasis?, timezone?, generatedAt?,
 *  asOf?, coverage?, notes?, rowCount? }. Keys and values pass the same
 *  formula guard as table cells. */
export const toReportMeta = (meta = {}) => {
    const lines = [];
    const add = (key, value) => {
        const shown = metaValue(value);
        if (shown === null || shown === undefined || shown === '') return;
        lines.push(`${escapeCell(`# ${key}`)},${escapeCell(typeof shown === 'number' ? String(shown) : shown)}`);
    };
    add('Report', meta.report || 'Export');
    add('Scope', meta.scope);
    const filters = filterEntries(meta.filters);
    if (filters.length) filters.forEach(([label, value]) => add(`Filter: ${label}`, value));
    else add('Filters', 'None');
    add('Date basis', meta.dateBasis);
    add('Timezone', meta.timezone || REPORT_TIME_ZONE);
    add('Generated at', istTimestamp(meta.generatedAt ?? new Date()));
    if (meta.asOf !== null && meta.asOf !== undefined && meta.asOf !== '') {
        add('As of', meta.asOf instanceof Date || /^\d{4}-\d{2}-\d{2}T/u.test(String(meta.asOf))
            ? istTimestamp(meta.asOf) || String(meta.asOf) : meta.asOf);
    }
    add('Coverage', meta.coverage ?? 'Not reported for this export');
    filterEntries(meta.notes).forEach(([label, value]) => add(label, value));
    if (meta.rowCount !== null && meta.rowCount !== undefined) add('Rows', String(meta.rowCount));
    return lines.join('\n');
};

/** One report table with its metadata preamble: '# key,value' rows, a blank
 *  line, then the header and every row. The Rows line is the table's own
 *  row count, so a reader can check the file against the screen total. */
export const toReportCsv = (meta, rows, columns) => [
    toReportMeta({ ...meta, rowCount: rows.length }),
    '',
    toCsv(rows, columns),
].join('\n');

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
