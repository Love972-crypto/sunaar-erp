/* ───────────────────────────────────────────────────────────────────────
   Export metadata — the 'Report info' sheet every server XLSX export
   opens with (SEC-19, UNIFIED §21 EXPORTS).

   A workbook read on its own must say what it is: the report, the filters
   that produced it, the date basis, the timezone (Asia/Kolkata), when it
   was generated, how fresh its data was ("as of"), what it covers and the
   access scope it was read under. appendReportInfoSheet writes those as a
   two-column Field / Value table and places the sheet FIRST, whenever it is
   called, so a reader never has to hunt for it.

   Every cell on the sheet is a text cell. IDs and codes keep their leading
   zeros ('0012' stays '0012'), and text that a spreadsheet would read as a
   formula (=, +, -, @ after optional whitespace) is prefixed with an
   apostrophe. Missing values read as 'Not available' or 'Not set', never 0.

   The data sheets stay each export's own; exportText / exportId are the
   shared cell helpers for their ID and phone columns, and exportNumericId
   writes a surrogate number id (Vendor ID, Training Session ID) as a
   number cell so it sorts 1, 2, 10 (owner decision U139).
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';

export const REPORT_INFO_SHEET = 'Report info';
export const REPORT_TIMEZONE = 'Asia/Kolkata';
export const REPORT_TIMEZONE_LABEL = 'Asia/Kolkata (IST)';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NOT_AVAILABLE = 'Not available';
const NOT_SET = 'Not set';

/* Numeric parts only: ICU's short month names vary by version ('Sep' or
   'Sept'), so the month abbreviation comes from a fixed list. */
const IST_PARTS = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORT_TIMEZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

const validDate = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

const partsOf = (formatter, date) => Object.fromEntries(
    formatter.formatToParts(date)
        .filter(({ type }) => type !== 'literal')
        .map(({ type, value }) => [type, value]),
);

/** Text that is safe in a spreadsheet cell: NULs dropped, and a leading
 *  formula character (after optional whitespace/control characters)
 *  neutralised with an apostrophe. null/undefined become ''. */
export const exportText = (value) => {
    const text = String(value ?? '').replace(/\u0000/g, '');
    return /^[\u0001-\u0020\u00a0]*[=+\-@]/u.test(text) ? `'${text}` : text;
};

/** An identifier, code or phone as a text cell. A number is written as its
 *  digits (no thousands separators, no exponent), and a code such as
 *  '0012' keeps its leading zeros. Blank stays blank. */
export const exportId = (value) => {
    if (value === null || value === undefined) return '';
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
    return exportText(value);
};

/** A surrogate number id (vendor id, training session id) as a NUMBER cell,
 *  so a sheet sorts 1, 2, 10 (owner decision U139). A number, a numeric
 *  string or a bigint within Number.MAX_SAFE_INTEGER becomes a number;
 *  anything else (a code such as '0012' keeps its zeros, a non-numeric
 *  value) falls back to exportId's text cell. Blank stays blank. Codes,
 *  mobiles and order numbers use exportId, never this. */
export const exportNumericId = (value) => {
    if (value === null || value === undefined || value === '') return exportId(value);
    if (typeof value === 'string' && !/^[1-9]\d*$|^0$/.test(value.trim())) return exportId(value);
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : exportId(value);
};

/** '14-Sep-2026 12:00:15 IST'. Blank for a missing or invalid instant. */
export const formatIstDateTime = (value) => {
    const date = validDate(value);
    if (!date) return '';
    const parts = partsOf(IST_PARTS, date);
    return `${parts.day}-${MONTHS[Number(parts.month) - 1]}-${parts.year} ${parts.hour}:${parts.minute}:${parts.second} IST`;
};

/** '2026-09-14T12:00:15+05:30' — parseable, and exact to the second. */
export const formatIstIso = (value) => {
    const date = validDate(value);
    if (!date) return '';
    const parts = partsOf(IST_PARTS, date);
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}+05:30`;
};

/** Display text for one metadata value. Dates become IST timestamps, lists
 *  are comma-joined, booleans read Yes/No; a missing value reads `missing`. */
const displayValue = (value, missing) => {
    if (value === null || value === undefined) return missing;
    if (value instanceof Date) return formatIstDateTime(value) || missing;
    if (Array.isArray(value)) {
        const items = value.map((item) => displayValue(item, '')).filter((item) => item !== '');
        return items.length ? items.join(', ') : missing;
    }
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : missing;
    const text = String(value).trim();
    return text === '' ? missing : text;
};

/** [[label, value], ...] from an array of pairs or a plain { label: value } object. */
const pairsOf = (entries, name) => {
    if (entries === null || entries === undefined) return [];
    if (Array.isArray(entries)) {
        return entries.map((entry) => {
            if (!Array.isArray(entry) || entry.length < 1 || String(entry[0] ?? '').trim() === '') {
                throw new TypeError(`appendReportInfoSheet: every ${name} entry must be a [label, value] pair.`);
            }
            return [String(entry[0]).trim(), entry[1]];
        });
    }
    if (typeof entries === 'object') return Object.entries(entries);
    throw new TypeError(`appendReportInfoSheet: ${name} must be a list of [label, value] pairs or an object.`);
};

/** asOf / coverage accept one value, a list of plain values (sentences,
 *  joined into one row under the default label) or [label, value] pairs.
 *  Labels stay unique, so the sheet reads as a key/value table. */
const labelledRows = (entries, defaultLabel, name) => {
    if (entries === null || entries === undefined) return [[defaultLabel, null]];
    if (!Array.isArray(entries) || entries.length === 0) return [[defaultLabel, Array.isArray(entries) ? null : entries]];
    if (entries.every((entry) => Array.isArray(entry))) return pairsOf(entries, name);
    if (entries.some((entry) => Array.isArray(entry))) {
        throw new TypeError(`appendReportInfoSheet: ${name} mixes plain values and [label, value] pairs.`);
    }
    const text = entries.map((entry) => displayValue(entry, '')).filter((entry) => entry !== '').join(' ');
    return [[defaultLabel, text || null]];
};

const textCell = (value) => ({ t: 's', v: exportText(value) });

/** Build the rows of a report-info sheet (header first). Exported for tests
 *  and for callers that need the same rows in another format. */
export const reportInfoRows = ({
    title,
    filters = [],
    dateBasis,
    timezone = REPORT_TIMEZONE,
    generatedAt = new Date(),
    asOf,
    coverage,
    scopeLabel,
    details = [],
} = {}) => {
    const reportTitle = String(title ?? '').trim();
    if (!reportTitle) throw new TypeError('appendReportInfoSheet: title is required.');
    if (timezone !== REPORT_TIMEZONE) {
        throw new RangeError(`appendReportInfoSheet: exports are stamped in ${REPORT_TIMEZONE} only.`);
    }
    const generated = validDate(generatedAt);
    if (!generated) throw new TypeError('appendReportInfoSheet: generatedAt must be a valid date.');

    const rows = [
        ['Report', reportTitle],
        ['Generated (IST)', formatIstDateTime(generated)],
        ['Generated (ISO 8601)', formatIstIso(generated)],
        ['Timezone', REPORT_TIMEZONE_LABEL],
        ['Access scope', displayValue(scopeLabel, NOT_AVAILABLE)],
        ['Date basis', displayValue(dateBasis, NOT_AVAILABLE)],
        ...labelledRows(asOf, 'Data as of', 'asOf').map(([label, value]) => [label, displayValue(value, NOT_AVAILABLE)]),
        ...pairsOf(filters, 'filters').map(([label, value]) => [`Filter: ${label}`, displayValue(value, NOT_SET)]),
        ...labelledRows(coverage, 'Coverage', 'coverage').map(([label, value]) => [label, displayValue(value, NOT_AVAILABLE)]),
        ...pairsOf(details, 'details').map(([label, value]) => [label, displayValue(value, NOT_AVAILABLE)]),
    ];
    const seen = new Set();
    for (const [label] of rows) {
        if (seen.has(label)) throw new TypeError(`appendReportInfoSheet: the label '${label}' appears twice.`);
        seen.add(label);
    }
    return [['Field', 'Value'], ...rows];
};

/**
 * Add the 'Report info' sheet to `workbook` as its FIRST sheet.
 *
 *   title       report name (required)
 *   filters     [[label, value]] or { label: value } — every applied filter,
 *               including the showroom filter; each row reads 'Filter: <label>'
 *   dateBasis   which date the report is cut on, and the range
 *   timezone    must be 'Asia/Kolkata'; every timestamp is IST
 *   generatedAt the generation instant (default: now)
 *   asOf        freshness: a value, or [[label, value]] ('Data as of')
 *   coverage    what is and is not covered: a value, values or pairs
 *   scopeLabel  the access scope the rows were read under
 *   details     any further [[label, value]] rows (row counts, notes)
 *
 * Returns the workbook. Throws if the workbook already has the sheet.
 */
export const appendReportInfoSheet = (workbook, meta = {}) => {
    if (!workbook || !Array.isArray(workbook.SheetNames) || typeof workbook.Sheets !== 'object') {
        throw new TypeError('appendReportInfoSheet: workbook must be a SheetJS workbook.');
    }
    if (workbook.SheetNames.includes(REPORT_INFO_SHEET)) {
        throw new Error(`appendReportInfoSheet: the workbook already has a '${REPORT_INFO_SHEET}' sheet.`);
    }
    const rows = reportInfoRows(meta);
    const sheet = XLSX.utils.aoa_to_sheet(rows.map((row) => row.map(textCell)));
    sheet['!cols'] = [{ wch: 34 }, { wch: 110 }];
    XLSX.utils.book_append_sheet(workbook, sheet, REPORT_INFO_SHEET);

    /* Move it to the front. Per-sheet workbook properties (visibility) are
       index-aligned with SheetNames, so they move with it. */
    workbook.SheetNames.pop();
    workbook.SheetNames.unshift(REPORT_INFO_SHEET);
    const sheetProps = workbook.Workbook?.Sheets;
    if (Array.isArray(sheetProps) && sheetProps.length > 0) {
        sheetProps.unshift({ name: REPORT_INFO_SHEET, Hidden: 0 });
    }
    return workbook;
};

/* ─── Shared labels ────────────────────────────────────────────────────── */

/** Plain-language access scope of the sales reporting services
 *  (branchScope: admins see every showroom; RSOs only their own sales). */
export const salesScopeLabel = (user) => {
    if (['super_admin', 'admin'].includes(user?.role)) return 'All authorized showrooms';
    if (user?.role === 'user') return 'Own sales in assigned showrooms';
    return 'Assigned showrooms';
};
