/* ───────────────────────────────────────────────────────────────────────
   Reception register (walk-in visit) import — W11-01, finding CRM-11.

   Showroom receptions keep a register of every walk-in. This module turns an
   uploaded register (.xlsx, .xls or .csv) into walk-in visits:

     1. preview   parse + validate against the column mapping; writes NOTHING.
     2. stage     the same checks again, then one crm.walkin_import_batches row
                  (status 'staged') holding the validated rows. Idempotent by
                  requestKey; an identical open staging is reused.
     3. publish   one transaction, one publish per showroom at a time:
                  INSERT … ON CONFLICT (visit_key) DO NOTHING, skipping a visit
                  already imported under the other identity rule, then the
                  batch becomes 'published' with inserted / skipped counts. A
                  failure rolls everything back (earlier visits are untouched)
                  and marks the batch 'failed' so it can be retried or
                  discarded. Idempotent by requestKey.
     4. history   every batch, newest first, fixed 15, scoped to the viewer.
     5. metrics   visits and distinct visitors per showroom with the import
                  coverage INSIDE the period (covered, partial with gaps, no
                  import, not open, not expected), and same-day / 7-day
                  purchase and Kitty enrolment conversion by exact customer
                  link.

   Owner decisions (docs/implementation/OWNER_DECISIONS_2026-09-14.md):
     OQ-04  tables crm.walkin_visits and crm.walkin_import_batches
            (migrations/2026_09_22_reception_visits.sql).
     OQ-03  one visit = showroom + visit date + mobile number, using the
            register serial number when the sheet has one; branch managers and
            above upload for their own showrooms; same-day and 7-day
            conversion are reported separately.
     OQ-13  walk-in conversion is visible to admin and above.
     Still open: the register's column meanings. No sample sheet exists, so
     VISIT_FIELDS is a PROVISIONAL column list and every import maps its own
     columns; the batch keeps the mapping it used.

   Rules kept here:
     - visitor_mobile is stored exactly as written (TEXT, leading zeros kept);
       only its last 10 digits identify the visitor, as everywhere in the CRM.
     - A visit links to a customer only through an exact customer code of the
       same showroom. It is never guessed from a mobile number, and no import
       writes crm.customers or updates an existing visit.
     - One visit is imported once whichever way the serial was mapped: an
       upload with the serial mapped and a re-upload without it (or the
       reverse) never double-count a visitor's day (heldByOtherRuleSql).
     - Missing is not zero: a showroom-period without an import is "no data"
       (null), never 0; a period only partly imported is 'partial' with its
       gaps named; conversion over no eligible visit is null.
     - Rosters read core.v_active_branches with is_active = TRUE; the only
       reads without it are code resolution and history labels (HISTORICAL).
   ─────────────────────────────────────────────────────────────────── */
import crypto from 'node:crypto';
import xlsx from 'xlsx';
import { pool } from '../config/db.js';
import { operationalPagination } from '../utils/pagination.js';
import { dateOnly } from '../utils/dateOnly.js';
import { isTransientDbError } from '../utils/httpError.js';
import { ROSTER_SQL } from './branchRoster.service.js';
import { PURCHASE_HISTORY_BASIS, qualifiedBillsSql, todayIST } from './customerPurchaseHistory.service.js';

/* ─── Policy ───────────────────────────────────────────────────────────── */

/** Screen, upload, publish and history: branch managers and above (OQ-03).
 *  A branch manager works only on the showrooms in their branch_ids. */
export const RECEPTION_VISIT_ROLES = Object.freeze(['super_admin', 'admin', 'branch_manager']);
/** Walk-in conversion figures: admin and above (OQ-13, sixth batch). */
export const RECEPTION_CONVERSION_ROLES = Object.freeze(['super_admin', 'admin']);
const ALL_SHOWROOM_ROLES = new Set(['super_admin', 'admin']);

export const CONTRACT_VERSION = 'reception-register-v1';
export const VISIT_KEY_VERSION = 'v1';
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_DATA_ROWS = 20_000;
/** Row issues kept per preview response and per stored batch. */
export const ISSUE_LIMIT = 1_000;
export const SAMPLE_ROWS = 15;
export const CONVERSION_WINDOW_DAYS = 7;
const MAX_PERIOD_DAYS = 731;
const HEADER_SCAN_ROWS = 10;
const MIN_YEAR = 2000;
const MAX_YEAR = 2099;

export const BATCH_STATUSES = Object.freeze(['staged', 'published', 'failed', 'discarded']);
export const IDENTITY_RULES = Object.freeze({
    showroom_date_mobile: 'Showroom + visit date + mobile number',
    showroom_date_mobile_serial: 'Showroom + visit date + mobile number + register serial',
});

export const STORAGE_NOT_CONFIGURED_MESSAGE = 'Reception visits cannot be saved yet: the approved walk-in visit tables are not applied to this database. '
    + 'Files can still be checked. Ask an administrator to apply the reception visits migration.';
export const PUBLISH_FAILED_MESSAGE = 'Publishing failed. No visit from this file was saved and earlier imports are unchanged. '
    + 'The batch is marked failed: publish it again or discard it.';
export const CONVERSION_HIDDEN_NOTE = 'Walk-in conversion is visible to admin and above.';

const normalizeHeader = (label) => String(label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/* The PROVISIONAL column list (no sample register yet). `synonyms` only
   pre-select a column in the mapping step; the uploader confirms every
   choice. */
export const VISIT_FIELDS = Object.freeze([
    {
        key: 'visit_date', label: 'Visit date', required: true,
        hint: 'A date cell, or day-month-year text such as 14-09-2026 or 14-Sep-2026.',
        synonyms: ['date', 'visitdate', 'dateofvisit', 'visitingdate', 'entrydate', 'dt', 'day'],
    },
    {
        key: 'visit_time', label: 'Time in', required: false,
        hint: 'Optional. 10:30, 10:30 AM or a time cell. A date with a time in the visit date column also works.',
        synonyms: ['time', 'timein', 'intime', 'visittime', 'entrytime', 'arrivaltime', 'timeofvisit'],
    },
    {
        key: 'showroom_code', label: 'Showroom code', required: false,
        hint: 'Optional. When chosen, every row must name the showroom this import is for.',
        synonyms: ['showroom', 'showroomcode', 'branch', 'branchcode', 'store', 'storecode', 'location'],
    },
    {
        key: 'register_serial', label: 'Register serial', required: false,
        hint: 'Optional. When chosen, the serial becomes part of every visit\'s identity.',
        synonyms: ['sno', 'srno', 'slno', 'serial', 'serialno', 'serialnumber', 'registerno', 'registerserial', 'entryno', 'tokenno'],
    },
    {
        key: 'visitor_name', label: 'Visitor name', required: false,
        hint: 'Optional, up to 200 characters.',
        synonyms: ['name', 'visitorname', 'visitor', 'customername', 'guestname', 'clientname'],
    },
    {
        key: 'visitor_mobile', label: 'Mobile number', required: false, required_unless: 'register_serial',
        hint: 'Kept exactly as written, leading zeros included. The last 10 digits identify the visitor.',
        synonyms: ['mobile', 'mobileno', 'mobilenumber', 'mob', 'mobno', 'phone', 'phoneno', 'phonenumber', 'contact', 'contactno', 'contactnumber', 'cell'],
    },
    {
        key: 'customer_code', label: 'Customer code', required: false,
        hint: 'Optional. Links the visit to a customer only when it exactly matches a customer code of this showroom.',
        synonyms: ['customercode', 'customerid', 'custid', 'custcode', 'customerno', 'custno'],
    },
    {
        key: 'outcome', label: 'Outcome / remarks', required: false,
        hint: 'Optional free text, up to 500 characters.',
        synonyms: ['outcome', 'remarks', 'remark', 'status', 'purpose', 'result', 'comments', 'comment'],
    },
].map((field) => Object.freeze({ ...field, synonyms: Object.freeze(field.synonyms.map(normalizeHeader)) })));
export const FIELD_KEYS = Object.freeze(VISIT_FIELDS.map((field) => field.key));
const FIELD_LABEL = Object.freeze(Object.fromEntries(VISIT_FIELDS.map((field) => [field.key, field.label])));

export const REGISTER_CONTRACT = Object.freeze({
    version: CONTRACT_VERSION,
    provisional_columns: true,
    note: 'Provisional column list. No sample reception register has been shared yet, so every import confirms which column holds each field.',
    identity_note: 'One visit = showroom + visit date + mobile number, plus the register serial when the sheet has one (owner decision). '
        + 'A visit already imported with the serial mapped differently is never imported again.',
    fields: VISIT_FIELDS.map(({ key, label, required, required_unless: requiredUnless, hint }) => (
        { key, label, required, required_unless: requiredUnless ?? null, hint })),
});

/* ─── Small helpers ────────────────────────────────────────────────────── */

const fail = (message, status = 400, extra = {}) => { throw Object.assign(new Error(message), { status }, extra); };
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const pad = (value, width = 2) => String(value).padStart(width, '0');
const REQUEST_KEY_RE = /^[A-Za-z0-9_-]{16,100}$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

const assertRole = (user, roles = RECEPTION_VISIT_ROLES) => {
    if (!user) fail('Sign in to use reception visits.', 401, { errorCode: 'sign_in_required' });
    if (!roles.includes(user.role)) fail('Reception visits are for branch managers and above.', 403, { errorCode: 'reception_forbidden' });
};

const actorOf = (user) => {
    assertRole(user);
    const id = Number(user.sub);
    if (!['admin', 'employee'].includes(user.account_type) || !Number.isSafeInteger(id) || id <= 0) {
        fail('Sign in again to import a register.', 401, { errorCode: 'actor_required' });
    }
    return { type: user.account_type, id, name: user.full_name ? String(user.full_name).slice(0, 200) : null, role: user.role };
};

/** Showroom ids the user may work on, or null for every showroom (admins). */
const scopeIds = (user) => {
    if (ALL_SHOWROOM_ROLES.has(user?.role)) return null;
    return [...new Set((Array.isArray(user?.branch_ids) ? user.branch_ids : [])
        .map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b);
};
const inScope = (user, branchId) => {
    const scope = scopeIds(user);
    return scope === null || scope.includes(Number(branchId));
};

const positiveId = (value, field, message) => {
    const text = typeof value === 'number' ? String(value) : String(value ?? '').trim();
    const id = /^\d{1,12}$/.test(text) ? Number(text) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) fail(message, 400, { field, errorCode: `${field}_invalid` });
    return id;
};
const parseBranchId = (value) => positiveId(value, 'branchId', 'Choose the showroom this register belongs to.');
const parseBatchId = (value) => positiveId(value, 'batchId', 'Choose an import from the history.');
const parseRequestKey = (value) => {
    if (typeof value !== 'string' || !REQUEST_KEY_RE.test(value)) {
        fail('This request has no valid request key. Refresh the page and try again.', 400, { field: 'requestKey', errorCode: 'request_key_invalid' });
    }
    return value;
};
const assertBranchInScope = (user, branchId) => {
    if (!inScope(user, branchId)) {
        fail('You can import registers only for your own showrooms.', 403, { field: 'branchId', errorCode: 'showroom_out_of_scope' });
    }
};

/* ─── Reading the file ─────────────────────────────────────────────────── */

const ALLOWED_FILE_RE = /\.(xlsx|xls|csv)$/i;
const isBlankCell = (cell) => !cell || cell.t === 'z' || cell.v === null || cell.v === undefined
    || (typeof cell.v === 'string' && cell.v.trim() === '');

/** The text a person sees in a cell. Numbers use their displayed text unless
 *  it is scientific notation, so a formatted 09876543210 keeps its zero. */
export const cellText = (cell) => {
    if (isBlankCell(cell)) return '';
    if (cell.t === 'n') {
        const shown = String(cell.w ?? '').trim();
        if (shown && !/e[+-]/i.test(shown)) return shown;
        return Number.isSafeInteger(cell.v) ? String(cell.v) : String(cell.v);
    }
    if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
    if (cell.t === 'e') return String(cell.w || '#ERROR').trim();
    if (cell.v instanceof Date) return cell.w ? String(cell.w).trim() : cell.v.toISOString();
    return String(cell.v).trim();
};

/** Identifier text (mobile, serial, customer code): a numeric cell keeps the
 *  digits it displays (leading zeros included), never "9.88E+09" or "1,234". */
export const identifierText = (cell) => {
    if (isBlankCell(cell)) return '';
    if (cell.t === 'n') {
        const shown = String(cell.w ?? '').trim();
        if (/^\d+$/.test(shown)) return shown;
        if (Number.isSafeInteger(cell.v) && cell.v >= 0) return String(cell.v);
    }
    return cellText(cell);
};

const cleanFileName = (name) => {
    const text = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
    return (text.length > 200 ? text.slice(-200) : text) || 'register';
};

/* A renamed workbook (zip or OLE) or UTF-16 text is left to the reader's own
   format detection. */
const BINARY_SIGNATURES = Object.freeze([[0x50, 0x4b, 0x03, 0x04], [0xd0, 0xcf, 0x11, 0xe0], [0xff, 0xfe], [0xfe, 0xff]]);
const startsWithBytes = (buffer, bytes) => bytes.every((byte, index) => buffer[index] === byte);

/** The text of a CSV upload: UTF-8 when the bytes are valid UTF-8 (Google
 *  Sheets and most exports write it without a byte-order mark), otherwise
 *  Windows-1252 (older Excel "CSV"). The reader alone would decode a UTF-8
 *  file without a byte-order mark as Latin-1 and store "JosÃ©" for "José"
 *  forever, because visits are never updated. null = not text; read the bytes. */
export const csvText = (buffer) => {
    if (BINARY_SIGNATURES.some((signature) => startsWithBytes(buffer, signature))) return null;
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);   // drops a byte-order mark
    } catch {
        return new TextDecoder('windows-1252').decode(buffer);
    }
};

/* Header names the column list recognises (normalised, which also drops a
   byte-order mark), for finding the header row under a title row. */
const KNOWN_HEADERS = new Set(VISIT_FIELDS.flatMap((field) => field.synonyms));
const knownHeaderCells = (cells) => [...cells.values()]
    .filter((cell) => KNOWN_HEADERS.has(normalizeHeader(cellText(cell)))).length;

/**
 * Parse an uploaded register. Pure: no database.
 * The header row is found among the first ten non-blank rows: the row with
 * the most recognised column names (at least two), else the first row as
 * wide as the widest. A one- or two-cell title row above it is skipped even
 * when the register itself has only three columns. Only real cells are
 * visited, so formatting down to row 1,048,576 costs nothing.
 * @returns {{fileName, bytes, sha256, sheetName, headerRow, headers: Array<{name, column, samples}>,
 *   rows: Array<{row:number, cells: Map<string, object>}>, date1904: boolean}}
 */
export const readRegisterFile = ({ buffer, fileName }) => {
    const name = cleanFileName(fileName);
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        fail('Choose a register file (.xlsx, .xls or .csv).', 400, { field: 'file', errorCode: 'file_required' });
    }
    if (buffer.length > MAX_FILE_BYTES) {
        fail('The register file is larger than 5 MB. Split it by month and upload each part.', 413, { field: 'file', errorCode: 'file_too_large' });
    }
    if (!ALLOWED_FILE_RE.test(name)) fail('Upload the register as an .xlsx, .xls or .csv file.', 400, { field: 'file', errorCode: 'file_type' });

    let workbook;
    try {
        /* raw: CSV text stays text, so 09876543210 is never read as a number. */
        const options = { raw: true, cellDates: false, cellFormula: false, cellHTML: false, cellStyles: false };
        const text = /\.csv$/i.test(name) ? csvText(buffer) : null;
        workbook = text === null
            ? xlsx.read(buffer, { ...options, type: 'buffer' })
            : xlsx.read(text, { ...options, type: 'string' });
    } catch {
        fail('This file could not be read as a spreadsheet. Save it as .xlsx or .csv and try again.', 400, { field: 'file', errorCode: 'file_unreadable' });
    }
    const sheetName = workbook?.SheetNames?.[0];
    const sheet = sheetName ? workbook.Sheets[sheetName] : null;
    const rowsByIndex = new Map();
    for (const address of Object.keys(sheet || {})) {
        if (address.startsWith('!')) continue;
        const cell = sheet[address];
        if (isBlankCell(cell)) continue;
        const { r, c } = xlsx.utils.decode_cell(address);
        if (!rowsByIndex.has(r)) rowsByIndex.set(r, new Map());
        rowsByIndex.get(r).set(c, cell);
    }
    const filled = [...rowsByIndex.entries()].sort((a, b) => a[0] - b[0]);
    if (!filled.length) fail('The first sheet of this file is empty.', 400, { field: 'file', errorCode: 'file_empty' });

    /* Header row: among the first ten filled rows, the one naming the most
       known columns (two or more; the earliest wins a tie), else the first
       row as wide as the widest. Either way a title row such as
       "Reception Register, CHK" above a three-column header is skipped. */
    const scanned = filled.slice(0, HEADER_SCAN_ROWS);
    const widest = Math.max(...scanned.map(([, cells]) => cells.size));
    const named = scanned.map((entry) => ({ entry, known: knownHeaderCells(entry[1]) })).filter((row) => row.known >= 2);
    const mostKnown = Math.max(0, ...named.map((row) => row.known));
    const [headerIndex, headerCells] = named.find((row) => row.known === mostKnown)?.entry
        || scanned.find(([, cells]) => cells.size === widest) || filled[0];
    const dataEntries = filled.filter(([index]) => index > headerIndex);
    if (!dataEntries.length) fail('The file has a header row but no visits under it.', 400, { field: 'file', errorCode: 'file_no_rows' });
    if (dataEntries.length > MAX_DATA_ROWS) {
        fail(`This file has ${dataEntries.length.toLocaleString('en-IN')} rows. Import at most ${MAX_DATA_ROWS.toLocaleString('en-IN')} rows at a time: split the register by month.`,
            400, { field: 'file', errorCode: 'too_many_rows' });
    }

    const columns = new Set(headerCells.keys());
    for (const [, cells] of dataEntries) for (const column of cells.keys()) columns.add(column);
    const used = new Map();
    const headers = [...columns].sort((a, b) => a - b).map((column) => {
        const letter = xlsx.utils.encode_col(column);
        /* Excel's "CSV UTF-8" starts with a byte-order mark: never part of a name. */
        const base = (cellText(headerCells.get(column)).replace(/^\uFEFF/, '').replace(/\s+/g, ' ').trim().slice(0, 80)) || `Column ${letter}`;
        const seen = used.get(base) || 0;
        used.set(base, seen + 1);
        return { column, letter, name: seen ? `${base} (${seen + 1})` : base };
    });
    const rows = dataEntries.map(([index, cells]) => ({
        row: index + 1,
        cells: new Map(headers.filter((header) => cells.has(header.column)).map((header) => [header.name, cells.get(header.column)])),
    }));
    const samplesOf = (headerName) => {
        const samples = [];
        for (const row of rows) {
            const text = cellText(row.cells.get(headerName));
            if (text) samples.push(text.slice(0, 40));
            if (samples.length === 3) break;
        }
        return samples;
    };
    return {
        fileName: name,
        bytes: buffer.length,
        sha256: sha256(buffer),
        sheetName,
        headerRow: headerIndex + 1,
        headers: headers.map((header) => ({ name: header.name, column: header.letter, samples: samplesOf(header.name) })),
        rows,
        date1904: Boolean(workbook?.Workbook?.WBProps?.date1904),
    };
};

/* ─── Column mapping ───────────────────────────────────────────────────── */

/** Pre-select a column per field by header name; the uploader confirms it. */
export const suggestMapping = (headers = []) => {
    const used = new Set();
    const mapping = {};
    for (const field of VISIT_FIELDS) {
        const match = headers.find((header) => !used.has(header.name) && field.synonyms.includes(normalizeHeader(header.name)));
        mapping[field.key] = match ? match.name : null;
        if (match) used.add(match.name);
    }
    return mapping;
};

/** Validate a submitted mapping (JSON text or object) against the file's headers. */
export const parseMapping = (raw, headers = []) => {
    let value = raw;
    const invalid = (message) => fail(message, 400, { field: 'mapping', errorCode: 'mapping_invalid' });
    if (typeof value === 'string') {
        if (value.length > 20_000) invalid('The column choices are too long. Choose the columns again.');
        try { value = JSON.parse(value); } catch { invalid('The column choices could not be read. Choose the columns again.'); }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('The column choices could not be read. Choose the columns again.');
    for (const key of Object.keys(value)) {
        if (!FIELD_KEYS.includes(key)) invalid('The column choices name a field this register does not have. Choose the columns again.');
    }
    const names = new Set(headers.map((header) => header.name));
    const chosenBy = new Map();
    const mapping = {};
    for (const field of VISIT_FIELDS) {
        const chosen = value[field.key];
        if (chosen === undefined || chosen === null || chosen === '') { mapping[field.key] = null; continue; }
        if (typeof chosen !== 'string' || !names.has(chosen)) invalid(`The column chosen for ${field.label} is not in this file. Choose the columns again.`);
        if (chosenBy.has(chosen)) invalid(`Column "${chosen}" is chosen for both ${chosenBy.get(chosen)} and ${field.label}. Choose one column per field.`);
        chosenBy.set(chosen, field.label);
        mapping[field.key] = chosen;
    }
    return mapping;
};

/** Fields that must be mapped before rows can be checked. */
export const missingMappingFields = (mapping = {}) => [
    ...(mapping.visit_date ? [] : ['visit_date']),
    ...(mapping.visitor_mobile || mapping.register_serial ? [] : ['visitor_mobile']),
];
const missingMappingMessage = (missing) => (missing.includes('visit_date')
    ? 'Choose the column that holds the visit date.'
    : 'Choose the mobile number column, or the register serial column when the register has no mobile numbers.');

export const identityRuleFor = (mapping = {}) => (mapping.register_serial ? 'showroom_date_mobile_serial' : 'showroom_date_mobile');
const mappingSha = (mapping) => sha256(JSON.stringify(FIELD_KEYS.map((key) => [key, mapping[key] ?? null])));

/* ─── Values ───────────────────────────────────────────────────────────── */

const MONTHS = Object.freeze({
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
    jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
    nov: 11, november: 11, dec: 12, december: 12,
});
const isoDate = (y, m, d) => {
    if (![y, m, d].every(Number.isInteger) || y < MIN_YEAR || y > MAX_YEAR || m < 1 || m > 12 || d < 1) return null;
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
    return `${y}-${pad(m)}-${pad(d)}`;
};
const fullYear = (text) => (text.length === 2 ? 2000 + Number(text) : Number(text));
const addDays = (ymd, days) => {
    const [y, m, d] = ymd.split('-').map(Number);
    const probe = new Date(Date.UTC(y, m - 1, d + days));
    return `${probe.getUTCFullYear()}-${pad(probe.getUTCMonth() + 1)}-${pad(probe.getUTCDate())}`;
};

const CLOCK_RE = /^(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s*([AaPp])\.?\s*[Mm]\.?)?$/;
/** 'HH:MM:SS' from 10:30, 10.30, 10:30:15, 10:30 AM or 2:05 p.m.; null when not a clock time. */
export const parseClock = (text) => {
    const match = CLOCK_RE.exec(String(text ?? '').trim());
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2]);
    const second = Number(match[3] ?? 0);
    if (minute > 59 || second > 59) return null;
    if (match[4]) {
        if (hour < 1 || hour > 12) return null;
        const pm = match[4].toLowerCase() === 'p';
        hour = (hour % 12) + (pm ? 12 : 0);
    } else if (hour > 23) return null;
    return `${pad(hour)}:${pad(minute)}:${pad(second)}`;
};

const clockFromSerial = (serial, date1904) => {
    const code = xlsx.SSF.parse_date_code(serial, { date1904 });
    return code ? `${pad(code.H)}:${pad(code.M)}:${pad(Math.min(59, code.S))}` : null;
};

const ISO_DATE_RE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]+(.+))?$/;
const DMY_RE = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[ ,T]+(.+))?$/;
const DMONY_RE = /^(\d{1,2})[-/ .]*([A-Za-z]{3,9})[-/ .,]*(\d{4}|\d{2})(?:[ ,T]+(.+))?$/;

/**
 * A register date: an Excel date cell (serial, 1900 or 1904 system) or text
 * written day first — 14-09-2026, 14/9/26, 14.09.2026, 14-Sep-2026 — or
 * ISO 2026-09-14. A trailing clock time is kept. Month-first text such as
 * 09/14/2026 is rejected, never guessed.
 * @returns {{date: string, time: string|null}|{error: 'missing'|'invalid'}}
 */
export const parseVisitDate = (cell, { date1904 = false } = {}) => {
    if (isBlankCell(cell)) return { error: 'missing' };
    if (cell.t === 'n' && Number.isFinite(cell.v)) {
        if (cell.v < 1) return { error: 'invalid' };
        const code = xlsx.SSF.parse_date_code(cell.v, { date1904 });
        const date = code ? isoDate(code.y, code.m, code.d) : null;
        if (!date) return { error: 'invalid' };
        const hasTime = cell.v % 1 !== 0;
        return { date, time: hasTime ? clockFromSerial(cell.v, date1904) : null };
    }
    if (cell.v instanceof Date && Number.isFinite(cell.v.getTime())) {
        const date = isoDate(cell.v.getFullYear(), cell.v.getMonth() + 1, cell.v.getDate());
        return date ? { date, time: null } : { error: 'invalid' };
    }
    const text = cellText(cell).replace(/\s+/g, ' ');
    let date = null;
    let rest;
    let match;
    if ((match = ISO_DATE_RE.exec(text))) {
        date = isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
        rest = match[4];
    } else if ((match = DMY_RE.exec(text))) {
        date = isoDate(fullYear(match[3]), Number(match[2]), Number(match[1]));
        rest = match[4];
    } else if ((match = DMONY_RE.exec(text))) {
        const month = MONTHS[match[2].toLowerCase()];
        date = month ? isoDate(fullYear(match[3]), month, Number(match[1])) : null;
        rest = match[4];
    }
    if (!date) return { error: 'invalid' };
    if (rest === undefined) return { date, time: null };
    const time = parseClock(rest.replace(/^T/, '').replace(/(?:Z|[+-]\d{2}:?\d{2})$/, '').replace(/\.\d+$/, ''));
    return time ? { date, time } : { error: 'invalid' };
};

/** A register time: a time or date-time cell, or clock text.
 *  @returns {{time: string|null}|{error: 'invalid'}} (time null when blank) */
export const parseVisitTime = (cell, { date1904 = false } = {}) => {
    if (isBlankCell(cell)) return { time: null };
    if (cell.t === 'n' && Number.isFinite(cell.v)) {
        if (cell.v < 0) return { error: 'invalid' };
        const fraction = cell.v % 1;
        if (cell.v >= 1 && fraction === 0) return { error: 'invalid' };
        return { time: clockFromSerial(fraction || cell.v, date1904) };
    }
    const time = parseClock(cellText(cell));
    return time ? { time } : { error: 'invalid' };
};

/** Identity digits of a written mobile number: its last 10 digits. Between
 *  10 and 14 digits are accepted (+91, 0 or 0091 prefixes). */
export const normalizeMobile = (text) => {
    const digits = String(text ?? '').replace(/\D/g, '');
    if (!digits) return { last10: null };
    if (digits.length < 10) return { error: 'short' };
    if (digits.length > 14) return { error: 'long' };
    return { last10: digits.slice(-10) };
};

/** Normalized register serial for identity: trimmed, single spaces, upper case. */
export const normalizeSerial = (text) => {
    const value = String(text ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
    return value || null;
};

/** The visit identity (OQ-03). The serial part is present exactly when the
 *  import mapped a register serial column. visit_key alone is NOT the
 *  duplicate test across imports: the same register uploaded once with the
 *  serial mapped and once without has different keys for the same visits.
 *  heldByOtherRuleSql (below) closes that gap at preview, stage and publish. */
export const visitKey = ({ branchId, visitDate, mobileLast10, serial, serialMapped }) => [
    VISIT_KEY_VERSION, String(branchId), visitDate, `m:${mobileLast10 ?? ''}`,
    ...(serialMapped ? [`s:${serial ?? ''}`] : []),
].join('|');

const prettyDate = (ymd) => {
    const [y, m, d] = String(ymd).split('-').map(Number);
    const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1];
    return month ? `${pad(d)}-${month}-${y}` : String(ymd);
};
const quoted = (text) => `"${String(text).slice(0, 40)}"`;

/**
 * Validate every register row. Pure: the caller supplies the showroom codes
 * and this showroom's customer codes.
 *
 * Each row is exactly one of: an error row (not imported), a duplicate of an
 * earlier row with the same visit identity (not imported), or a valid visit
 * (imported, possibly with warnings). Warnings never block a row: a bad time
 * is dropped, and a customer code that is not in the customer master leaves
 * the visit unlinked.
 *
 * @param {object} input
 * @param {{rows: Array, date1904?: boolean}} input.sheet
 * @param {object} input.mapping           field key → header name or null
 * @param {{id:number, code:string, active_since?:string|null}} input.branch
 * @param {Map<string, number>} input.branchCodes   UPPER showroom code → branch id
 * @param {Map<string, number>|null} input.customerIds  exact customer code → crm.customers.id
 * @param {string} input.today             'YYYY-MM-DD' (IST)
 */
export const validateRegisterRows = ({ sheet, mapping, branch, branchCodes = new Map(), customerIds = null, today = todayIST() }) => {
    const serialMapped = Boolean(mapping.register_serial);
    const issues = [];
    const visits = [];
    const firstRowByKey = new Map();
    const counts = { total_rows: 0, valid_rows: 0, error_rows: 0, warning_rows: 0, duplicate_in_file: 0, customer_linked: 0 };
    let first = null;
    let last = null;
    const activeSince = branch.active_since ? dateOnly(branch.active_since) : null;

    for (const row of sheet.rows) {
        counts.total_rows += 1;
        const cell = (key) => (mapping[key] ? row.cells.get(mapping[key]) : undefined);
        const errors = [];
        const warnings = [];
        const addError = (field, message) => errors.push({ row: row.row, field, severity: 'error', message });
        const addWarning = (field, message) => warnings.push({ row: row.row, field, severity: 'warning', message });

        const parsedDate = parseVisitDate(cell('visit_date'), { date1904: sheet.date1904 });
        let visitDate = null;
        let visitTime = null;
        if (parsedDate.error === 'missing') addError('visit_date', 'Visit date is blank.');
        else if (parsedDate.error) addError('visit_date', `Visit date ${quoted(cellText(cell('visit_date')))} is not a date. Write it day first, for example 14-09-2026.`);
        else if (parsedDate.date > today) addError('visit_date', `Visit date ${prettyDate(parsedDate.date)} is after today.`);
        else if (activeSince && parsedDate.date < activeSince) addError('visit_date', `Visit date ${prettyDate(parsedDate.date)} is before ${branch.code} opened (${prettyDate(activeSince)}).`);
        else { visitDate = parsedDate.date; visitTime = parsedDate.time; }

        if (mapping.visit_time) {
            const parsedTime = parseVisitTime(cell('visit_time'), { date1904: sheet.date1904 });
            if (parsedTime.error) addWarning('visit_time', `Time ${quoted(cellText(cell('visit_time')))} is not a time; the visit is imported without a time.`);
            else if (parsedTime.time) visitTime = parsedTime.time;
        }

        const showroomText = cellText(cell('showroom_code'));
        if (showroomText) {
            const code = showroomText.toUpperCase();
            if (!branchCodes.has(code)) addError('showroom_code', `Unknown showroom code ${quoted(showroomText)}.`);
            else if (Number(branchCodes.get(code)) !== Number(branch.id)) {
                addError('showroom_code', `This row is for showroom ${code}; this import is for ${branch.code}. Import each showroom's register separately.`);
            }
        }

        const mobileText = identifierText(cell('visitor_mobile'));
        const mobile = normalizeMobile(mobileText);
        if (mobile.error === 'short') addError('visitor_mobile', 'Mobile number has fewer than 10 digits.');
        else if (mobile.error === 'long') addError('visitor_mobile', 'Mobile number has more than 14 digits.');
        else if (mobileText.length > 40) addError('visitor_mobile', 'Mobile number is longer than 40 characters.');

        const serialText = identifierText(cell('register_serial'));
        if (serialText.length > 50) addError('register_serial', 'Register serial is longer than 50 characters.');
        const serial = normalizeSerial(serialText);

        if (!mobile.error && !mobile.last10 && !(serialMapped && serial)) {
            addError('visitor_mobile', serialMapped
                ? 'Mobile number and register serial are both blank, so the visit cannot be identified.'
                : 'Mobile number is blank. Without a register serial column the visit cannot be identified.');
        }

        const visitorName = cellText(cell('visitor_name')).replace(/\s+/g, ' ');
        if (visitorName.length > 200) addError('visitor_name', 'Visitor name is longer than 200 characters.');
        const outcome = cellText(cell('outcome')).replace(/\s+/g, ' ');
        if (outcome.length > 500) addError('outcome', 'Outcome is longer than 500 characters.');
        const customerCode = identifierText(cell('customer_code'));
        let customerLinked = false;
        if (customerCode.length > 60) addError('customer_code', 'Customer code is longer than 60 characters.');
        else if (customerCode && customerIds) {
            customerLinked = customerIds.has(customerCode);
            if (!customerLinked) {
                addWarning('customer_code', `Customer code ${quoted(customerCode)} is not in ${branch.code}'s customer master; the visit is imported without a customer link.`);
            }
        }

        if (errors.length || !visitDate) {
            counts.error_rows += 1;
            issues.push(...errors, ...warnings);
            continue;
        }
        const key = visitKey({ branchId: branch.id, visitDate, mobileLast10: mobile.last10, serial, serialMapped });
        if (firstRowByKey.has(key)) {
            counts.duplicate_in_file += 1;
            issues.push({ row: row.row, field: null, severity: 'duplicate', message: `Same visit as file row ${firstRowByKey.get(key)}; it is imported once.` });
            continue;
        }
        firstRowByKey.set(key, row.row);
        if (warnings.length) { counts.warning_rows += 1; issues.push(...warnings); }
        if (customerLinked) counts.customer_linked += 1;
        counts.valid_rows += 1;
        if (!first || visitDate < first) first = visitDate;
        if (!last || visitDate > last) last = visitDate;
        visits.push({
            source_row: row.row,
            visit_key: key,
            visit_date: visitDate,
            visit_time: visitTime,
            visit_at: visitTime ? `${visitDate}T${visitTime}+05:30` : null,
            source_serial: serialText ? serialText.replace(/\s+/g, ' ') : null,
            visitor_name: visitorName || null,
            /* As written (leading zeros kept); text with no digits is no number. */
            visitor_mobile: mobile.last10 ? mobileText : null,
            mobile_last10: mobile.last10 ?? null,
            customer_code: customerCode || null,
            customer_linked: customerLinked,
            outcome: outcome || null,
        });
    }
    return { visits, issues, counts, first_visit_date: first, last_visit_date: last };
};

/* ─── Database reads shared by preview, stage and publish ─────────────── */

/** 'ok' when both approved tables exist, else 'not_configured'. */
export const storageStatus = async (client = pool) => {
    const { rows } = await client.query(`SELECT to_regclass('crm.walkin_visits') IS NOT NULL
        AND to_regclass('crm.walkin_import_batches') IS NOT NULL AS ready`);
    return rows[0]?.ready ? 'ok' : 'not_configured';
};
const requireStorage = async (client = pool) => {
    if (await storageStatus(client) !== 'ok') fail(STORAGE_NOT_CONFIGURED_MESSAGE, 409, { errorCode: 'storage_not_configured' });
};

/** The showroom an import is for: in the user's scope (checked before any
 *  query) and ACTIVE — a closed showroom takes no new imports. */
const uploadBranch = async (user, branchId, client = pool) => {
    assertBranchInScope(user, branchId);
    /* ROSTER: new work goes only to an active showroom. */
    const { rows } = await client.query(`SELECT id, code, name, active_since
        FROM core.v_active_branches WHERE id = $1 AND is_active = TRUE`, [branchId]);
    if (!rows[0]) fail('This showroom is closed or unknown. Choose an active showroom.', 400, { field: 'branchId', errorCode: 'showroom_not_active' });
    return { id: Number(rows[0].id), code: String(rows[0].code), name: rows[0].name, active_since: dateOnly(rows[0].active_since) };
};

const knownBranchCodes = async (client = pool) => {
    /* HISTORICAL code resolution (no is_active filter): a closed showroom's
       code is still a real code, so its rows are told they belong to another
       showroom rather than that the code is unknown. Not a roster. */
    const { rows } = await client.query('SELECT id, code FROM core.v_active_branches');
    return new Map(rows.map((row) => [String(row.code).trim().toUpperCase(), Number(row.id)]));
};

const customerIdsFor = async (branchId, codes, client = pool) => {
    if (!codes.length) return new Map();
    const { rows } = await client.query(`SELECT cust_id, id FROM crm.customers
        WHERE branch_id = $1 AND cust_id = ANY($2::text[])`, [branchId, codes]);
    return new Map(rows.map((row) => [row.cust_id, row.id]));
};

/**
 * SQL: is the incoming row `row` (columns visit_date, mobile_last10) already
 * held by a visit imported under the OTHER identity rule? The owner's base
 * identity is showroom + visit date + mobile; the register serial refines it
 * only when a sheet carries one (OQ-03). So, for the same showroom, visit
 * date and mobile number:
 *   - a mobile-rule row is held by ANY existing visit (an upload that mapped
 *     the serial already recorded that visitor on that day);
 *   - a serial-rule row is held by a MOBILE-rule visit (an upload without the
 *     serial already recorded the visit). A serial-rule visit with the same
 *     serial has the same visit_key and is caught by the key itself.
 * A row without a mobile number is identified by its serial alone and is
 * matched by visit_key only. Uses idx_walkin_visits_branch_date.
 */
const heldByOtherRuleSql = (row, branchParam, ruleExpr) => `EXISTS (
        SELECT 1 FROM crm.walkin_visits h
          JOIN crm.walkin_import_batches hb ON hb.id = h.batch_id
         WHERE h.branch_id = ${branchParam} AND h.visit_date = ${row}.visit_date
           AND h.mobile_last10 = ${row}.mobile_last10
           AND (${ruleExpr} = 'showroom_date_mobile' OR hb.identity_rule = 'showroom_date_mobile'))`;

const EXISTING_VISITS_SQL = `SELECT visit_key, same_key
      FROM (SELECT k.visit_key,
                   EXISTS (SELECT 1 FROM crm.walkin_visits v WHERE v.visit_key = k.visit_key) AS same_key,
                   ${heldByOtherRuleSql('k', '$4::int', '$5::text')} AS other_rule
              FROM unnest($1::text[], $2::date[], $3::text[]) AS k(visit_key, visit_date, mobile_last10)) found
     WHERE same_key OR other_rule`;

/** Visits of this import that are already stored: key → 'same_key' (the
 *  same visit_key) or 'other_rule' (the same visit imported under the other
 *  identity rule). Either way the row is skipped at publish. */
const existingVisits = async ({ visits, branchId, identityRule }, client = pool) => {
    if (!visits.length) return new Map();
    const { rows } = await client.query(EXISTING_VISITS_SQL, [
        visits.map((visit) => visit.visit_key), visits.map((visit) => visit.visit_date),
        visits.map((visit) => visit.mobile_last10), branchId, identityRule,
    ]);
    return new Map(rows.map((row) => [row.visit_key, row.same_key ? 'same_key' : 'other_rule']));
};

const checkRegister = async ({ client, sheet, branch, mapping, storage }) => {
    const codes = mapping.customer_code
        ? [...new Set(sheet.rows.map((row) => identifierText(row.cells.get(mapping.customer_code))).filter((code) => code && code.length <= 60))]
        : [];
    const [branchCodes, customerIds] = [await knownBranchCodes(client), await customerIdsFor(branch.id, codes, client)];
    const result = validateRegisterRows({ sheet, mapping, branch, branchCodes, customerIds, today: todayIST() });
    const existing = storage === 'ok'
        ? await existingVisits({ visits: result.visits, branchId: branch.id, identityRule: identityRuleFor(mapping) }, client)
        : null;
    return { ...result, existing };
};

const fileSummary = (sheet) => ({
    name: sheet.fileName, bytes: sheet.bytes, sha256: sheet.sha256, sheet_name: sheet.sheetName, header_row: sheet.headerRow,
    headers: sheet.headers,
});
const branchSummary = (branch) => ({ id: branch.id, code: branch.code, name: branch.name, active_since: branch.active_since });

/* ─── 1. Preview — writes nothing ─────────────────────────────────────── */

/**
 * Parse and validate a register without persisting anything.
 * With no mapping, the columns are pre-selected from the header names and the
 * rows are checked when the required columns were found. storage is
 * 'not_configured' when the approved tables are absent; already-imported
 * counts are then null (unknown), never 0.
 */
export const previewImport = async ({ user, file, branchId, mapping: rawMapping } = {}) => {
    assertRole(user);
    const id = parseBranchId(branchId);
    assertBranchInScope(user, id);
    const sheet = readRegisterFile({ buffer: file?.buffer, fileName: file?.originalname });
    const supplied = rawMapping !== undefined && rawMapping !== null && rawMapping !== '';
    const mapping = supplied ? parseMapping(rawMapping, sheet.headers) : suggestMapping(sheet.headers);
    const branch = await uploadBranch(user, id);
    const storage = await storageStatus();
    const missing = missingMappingFields(mapping);
    const base = {
        persisted: false,
        storage,
        ...(storage === 'ok' ? {} : { storage_message: STORAGE_NOT_CONFIGURED_MESSAGE }),
        contract: REGISTER_CONTRACT,
        branch: branchSummary(branch),
        file: fileSummary(sheet),
        mapping,
        mapping_source: supplied ? 'chosen' : 'suggested',
        missing_fields: missing,
        identity_rule: identityRuleFor(mapping),
        identity: IDENTITY_RULES[identityRuleFor(mapping)],
    };
    if (missing.length) {
        return { ...base, ready: false, mapping_message: missingMappingMessage(missing), counts: null,
            first_visit_date: null, last_visit_date: null, issues: [], issues_total: 0, sample_rows: [] };
    }
    const check = await checkRegister({ client: pool, sheet, branch, mapping, storage });
    const already = check.existing ? check.existing.size : null;
    const otherRule = check.existing ? [...check.existing.values()].filter((kind) => kind === 'other_rule').length : null;
    return {
        ...base,
        ready: true,
        counts: {
            ...check.counts,
            already_imported: already,
            /* Part of already_imported: the same visits were imported earlier
               with the register serial mapped differently. */
            already_imported_other_rule: otherRule,
            new_visits: already === null ? null : check.counts.valid_rows - already,
        },
        first_visit_date: check.first_visit_date,
        last_visit_date: check.last_visit_date,
        issues: check.issues.slice(0, ISSUE_LIMIT),
        issues_total: check.issues.length,
        sample_rows: check.visits.slice(0, SAMPLE_ROWS).map((visit) => ({
            row: visit.source_row,
            visit_date: visit.visit_date,
            visit_time: visit.visit_time,
            source_serial: visit.source_serial,
            visitor_name: visit.visitor_name,
            visitor_mobile: visit.visitor_mobile,
            customer_code: visit.customer_code,
            customer_linked: visit.customer_linked,
            outcome: visit.outcome,
            status: !check.existing ? 'not_checked'
                : ({ same_key: 'already_imported', other_rule: 'already_imported_other_rule' }[check.existing.get(visit.visit_key)] || 'new'),
        })),
    };
};

/* ─── Batch rows ───────────────────────────────────────────────────────── */

/* Every column except staged_rows (it can hold 20,000 rows). */
const BATCH_SELECT = `b.id, b.branch_id, b.file_name, b.file_sha256, b.file_bytes, b.sheet_name, b.header_row, b.mode,
        b.contract_version, b.column_mapping, b.mapping_sha256, b.identity_rule, b.status, b.total_rows, b.valid_rows,
        b.error_rows, b.warning_rows, b.duplicate_in_file, b.already_imported_at_stage, b.customer_linked_rows,
        b.first_visit_date, b.last_visit_date, b.issues_total, b.inserted_rows, b.skipped_existing_rows,
        b.linked_inserted_rows, b.uploaded_by_type, b.uploaded_by_name, b.uploaded_by_role, b.stage_request_key,
        b.stage_request_fingerprint, b.publish_request_key, b.published_by_type, b.published_by_name, b.published_by_role,
        b.publish_attempts, b.failure_code, b.discarded_by_name, b.created_at, b.published_at, b.failed_at, b.discarded_at,
        r.code AS showroom_code, r.name AS showroom_name, r.is_active AS showroom_active`;
/* HISTORICAL label join (no is_active filter): a closed showroom's imports
   keep its code and name. The scope predicate is applied by each caller. */
const BATCH_FROM = `FROM crm.walkin_import_batches b
      JOIN core.v_active_branches r ON r.id = b.branch_id`;

const batchById = async (client, id, { withIssues = false } = {}) => {
    const { rows } = await client.query(`SELECT ${BATCH_SELECT}${withIssues ? ', b.row_issues' : ''} ${BATCH_FROM} WHERE b.id = $1`, [id]);
    return rows[0] || null;
};
const batchByStageKey = async (client, key) => {
    const { rows } = await client.query(`SELECT ${BATCH_SELECT} ${BATCH_FROM} WHERE b.stage_request_key = $1`, [key]);
    return rows[0] || null;
};
const openStaging = async (client, branchId, fileSha, mapSha) => {
    const { rows } = await client.query(`SELECT ${BATCH_SELECT} ${BATCH_FROM}
        WHERE b.branch_id = $1 AND b.file_sha256 = $2 AND b.mapping_sha256 = $3 AND b.status = 'staged'`, [branchId, fileSha, mapSha]);
    return rows[0] || null;
};

const iso = (value) => (value instanceof Date ? value.toISOString() : (value ?? null));
const person = (type, name, role) => (type ? { type, name: name ?? null, role: role ?? null } : null);

/** API shape of one batch. Actor ids and request keys stay server-side. */
export const toBatch = (row) => ({
    id: String(row.id),
    branch_id: Number(row.branch_id),
    showroom_code: row.showroom_code ?? null,
    showroom_name: row.showroom_name ?? null,
    showroom_closed: row.showroom_active === false,
    file_name: row.file_name,
    file_bytes: Number(row.file_bytes),
    sheet_name: row.sheet_name ?? null,
    header_row: row.header_row ?? null,
    status: row.status,
    mode: row.mode,
    contract_version: row.contract_version,
    identity_rule: row.identity_rule,
    identity: IDENTITY_RULES[row.identity_rule] ?? null,
    mapping: row.column_mapping,
    counts: {
        total_rows: Number(row.total_rows),
        valid_rows: Number(row.valid_rows),
        error_rows: Number(row.error_rows),
        warning_rows: Number(row.warning_rows),
        duplicate_in_file: Number(row.duplicate_in_file),
        already_imported_at_stage: Number(row.already_imported_at_stage),
        customer_linked_rows: Number(row.customer_linked_rows),
        inserted_rows: row.inserted_rows === null || row.inserted_rows === undefined ? null : Number(row.inserted_rows),
        skipped_existing_rows: row.skipped_existing_rows === null || row.skipped_existing_rows === undefined ? null : Number(row.skipped_existing_rows),
        linked_inserted_rows: row.linked_inserted_rows === null || row.linked_inserted_rows === undefined ? null : Number(row.linked_inserted_rows),
    },
    issues_total: Number(row.issues_total ?? 0),
    first_visit_date: dateOnly(row.first_visit_date),
    last_visit_date: dateOnly(row.last_visit_date),
    uploaded_by: person(row.uploaded_by_type, row.uploaded_by_name, row.uploaded_by_role),
    created_at: iso(row.created_at),
    published_by: person(row.published_by_type, row.published_by_name, row.published_by_role),
    published_at: iso(row.published_at),
    publish_attempts: Number(row.publish_attempts ?? 0),
    failed_at: iso(row.failed_at),
    failure: row.status === 'failed' ? PUBLISH_FAILED_MESSAGE : null,
    discarded_at: iso(row.discarded_at),
    discarded_by_name: row.discarded_by_name ?? null,
});

/* ─── 2. Stage ─────────────────────────────────────────────────────────── */

const stageFingerprint = ({ branchId, fileSha, mapSha, actor }) => sha256(JSON.stringify({
    branch_id: branchId, file_sha256: fileSha, mapping_sha256: mapSha, actor_type: actor.type, actor_id: actor.id,
}));
const replayStage = (row, fingerprint) => {
    if (row.stage_request_fingerprint !== fingerprint) {
        fail('This request key was already used for a different upload. Start the import again.', 409, { errorCode: 'request_key_reused' });
    }
    return { batch: toBatch(row), replayed: true, reused: false };
};
const STAGED_ROW_FIELDS = ['source_row', 'visit_key', 'visit_date', 'visit_at', 'source_serial', 'visitor_name',
    'visitor_mobile', 'mobile_last10', 'customer_code', 'outcome'];

/**
 * Validate the register again and record one staged batch. Nothing reaches
 * crm.walkin_visits until publish. The same requestKey replays the same
 * batch; the same file with the same mapping for the same showroom reuses
 * the open staging instead of making a second one.
 */
export const stageImport = async ({ user, file, branchId, mapping: rawMapping, requestKey } = {}) => {
    const actor = actorOf(user);
    const key = parseRequestKey(requestKey);
    const id = parseBranchId(branchId);
    assertBranchInScope(user, id);
    const sheet = readRegisterFile({ buffer: file?.buffer, fileName: file?.originalname });
    if (rawMapping === undefined || rawMapping === null || rawMapping === '') {
        fail('Confirm the column choices before staging.', 400, { field: 'mapping', errorCode: 'mapping_required' });
    }
    const mapping = parseMapping(rawMapping, sheet.headers);
    const missing = missingMappingFields(mapping);
    if (missing.length) fail(missingMappingMessage(missing), 400, { field: 'mapping', errorCode: 'mapping_incomplete' });
    const mapSha = mappingSha(mapping);
    const fingerprint = stageFingerprint({ branchId: id, fileSha: sheet.sha256, mapSha, actor });
    await requireStorage();

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const prior = await batchByStageKey(client, key);
        if (prior) {
            await client.query('COMMIT');
            return replayStage(prior, fingerprint);
        }
        const branch = await uploadBranch(user, id, client);
        const check = await checkRegister({ client, sheet, branch, mapping, storage: 'ok' });
        if (!check.visits.length) {
            fail('No row in this file can be imported. Fix the rows listed in the check and upload the file again.', 400, { errorCode: 'no_valid_rows' });
        }
        const open = await openStaging(client, id, sheet.sha256, mapSha);
        if (open) {
            await client.query('COMMIT');
            return { batch: toBatch(open), replayed: false, reused: true };
        }
        const stagedRows = check.visits.map((visit) => Object.fromEntries(STAGED_ROW_FIELDS.map((field) => [field, visit[field]])));
        const already = check.visits.filter((visit) => check.existing.has(visit.visit_key)).length;
        const { rows } = await client.query(`INSERT INTO crm.walkin_import_batches (
                branch_id, file_name, file_sha256, file_bytes, sheet_name, header_row, mode, contract_version,
                column_mapping, mapping_sha256, identity_rule, status, total_rows, valid_rows, error_rows, warning_rows,
                duplicate_in_file, already_imported_at_stage, customer_linked_rows, first_visit_date, last_visit_date,
                staged_rows, row_issues, issues_total, uploaded_by_type, uploaded_by_id, uploaded_by_name, uploaded_by_role,
                stage_request_key, stage_request_fingerprint)
            VALUES ($1, $2, $3, $4, $5, $6, 'incremental', $7, $8::jsonb, $9, $10, 'staged', $11, $12, $13, $14, $15, $16, $17,
                $18::date, $19::date, $20::jsonb, $21::jsonb, $22, $23, $24, $25, $26, $27, $28)
            RETURNING id`, [
            id, sheet.fileName, sheet.sha256, sheet.bytes, sheet.sheetName ?? null, sheet.headerRow, CONTRACT_VERSION,
            JSON.stringify(mapping), mapSha, identityRuleFor(mapping), check.counts.total_rows, check.counts.valid_rows,
            check.counts.error_rows, check.counts.warning_rows, check.counts.duplicate_in_file, already,
            check.counts.customer_linked, check.first_visit_date, check.last_visit_date, JSON.stringify(stagedRows),
            JSON.stringify(check.issues.slice(0, ISSUE_LIMIT)), check.issues.length, actor.type, actor.id, actor.name,
            actor.role, key, fingerprint,
        ]);
        const created = await batchById(client, rows[0].id);
        await client.query('COMMIT');
        return { batch: toBatch(created), replayed: false, reused: false };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err?.code === '23505') {
            /* A concurrent request won a unique index: the same request key
               (replay it) or the same open staging (reuse it). */
            const again = await batchByStageKey(pool, key);
            if (again) return replayStage(again, fingerprint);
            const open = await openStaging(pool, id, sheet.sha256, mapSha);
            if (open) return { batch: toBatch(open), replayed: false, reused: true };
        }
        throw err;
    } finally {
        client.release();
    }
};

/* ─── 3. Publish ───────────────────────────────────────────────────────── */

/* The staged rows become visits in ONE statement: an existing visit_key is
   skipped (never updated), a visit already imported under the other identity
   rule is skipped (heldByOtherRuleSql), and a customer is linked only through
   an exact customer code of the batch's showroom. Rows are inserted in
   visit_key order so concurrent publishes lock keys in one order. */
const PUBLISH_SQL = `WITH incoming AS (
        SELECT r.*, b.identity_rule
          FROM crm.walkin_import_batches b
          CROSS JOIN LATERAL jsonb_to_recordset(b.staged_rows) AS r(
              source_row integer, visit_key text, visit_date date, visit_at timestamptz, source_serial text,
              visitor_name text, visitor_mobile text, mobile_last10 text, customer_code text, outcome text)
         WHERE b.id = $1
    ), inserted AS (
        INSERT INTO crm.walkin_visits (branch_id, visit_key, visit_date, visit_at, source_serial, visitor_name,
                visitor_mobile, mobile_last10, customer_code, customer_id, outcome, batch_id, source_row)
        SELECT $2, i.visit_key, i.visit_date, i.visit_at, i.source_serial, i.visitor_name,
               i.visitor_mobile, i.mobile_last10, i.customer_code, c.id, i.outcome, $1, i.source_row
          FROM incoming i
          LEFT JOIN crm.customers c ON c.branch_id = $2 AND c.cust_id = i.customer_code
         WHERE NOT ${heldByOtherRuleSql('i', '$2::int', 'i.identity_rule')}
         ORDER BY i.visit_key
        ON CONFLICT (visit_key) DO NOTHING
        RETURNING customer_id
    )
    SELECT (SELECT COUNT(*)::int FROM incoming) AS staged,
           (SELECT COUNT(*)::int FROM inserted) AS inserted,
           (SELECT COUNT(customer_id)::int FROM inserted) AS linked`;

/* Outside the rolled-back transaction. If even this write fails the batch
   stays 'staged', which is still true: nothing was published. */
const markFailed = async (batchId, err) => {
    const code = /^[0-9A-Z]{5}$/.test(String(err?.code ?? '')) ? String(err.code) : 'internal';
    try {
        await pool.query(`UPDATE crm.walkin_import_batches
               SET status = 'failed', failure_code = $2, failed_at = clock_timestamp(), publish_attempts = publish_attempts + 1
             WHERE id = $1 AND status IN ('staged','failed')`, [batchId, code]);
    } catch { /* the publish error below is what the caller needs */ }
};

/**
 * Publish a staged (or failed) batch in one transaction. Re-publishing with
 * the same requestKey replays the result; any other key for a published
 * batch is refused. A failed publish rolls back completely — visits from
 * earlier imports are untouched — and the batch is marked 'failed'.
 */
export const publishImport = async ({ user, batchId, requestKey } = {}) => {
    const actor = actorOf(user);
    const id = parseBatchId(batchId);
    const key = parseRequestKey(requestKey);
    await requireStorage();

    const client = await pool.connect();
    let locked = null;
    try {
        await client.query('BEGIN');
        const { rows: lockRows } = await client.query('SELECT id, branch_id, status FROM crm.walkin_import_batches WHERE id = $1 FOR UPDATE', [id]);
        locked = lockRows[0] || null;
        if (!locked || !inScope(user, locked.branch_id)) fail('This import was not found.', 404, { errorCode: 'batch_not_found' });
        const current = await batchById(client, id);
        if (current.status === 'published') {
            if (current.publish_request_key !== key) {
                fail('This import is already published. Its visits are in the figures.', 409, { errorCode: 'batch_already_published' });
            }
            await client.query('COMMIT');
            return { batch: toBatch(current), replayed: true };
        }
        if (current.status === 'discarded') fail('This import was discarded. Upload the file again to import it.', 409, { errorCode: 'batch_discarded' });
        const { rows: reused } = await client.query('SELECT 1 FROM crm.walkin_import_batches WHERE publish_request_key = $1 AND id <> $2', [key, id]);
        if (reused.length) fail('This request key was already used for another import. Refresh and publish again.', 409, { errorCode: 'request_key_reused' });
        /* ROSTER: new work goes only to an active showroom. */
        const { rows: active } = await client.query('SELECT 1 FROM core.v_active_branches WHERE id = $1 AND is_active = TRUE', [current.branch_id]);
        if (!active.length) fail('This showroom is closed, so its register can no longer be published. Discard the import.', 409, { errorCode: 'showroom_not_active' });

        /* One publish per showroom at a time. The cross-rule check reads
           visits that a concurrent publish of the same showroom may be
           inserting (invisible until it commits); serialising closes that
           gap. Visit keys contain the showroom, so other showrooms never
           wait. Released at COMMIT or ROLLBACK. */
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`walkin-visits:publish:${current.branch_id}`]);
        const { rows: [result] } = await client.query(PUBLISH_SQL, [id, current.branch_id]);
        await client.query(`UPDATE crm.walkin_import_batches
               SET status = 'published', inserted_rows = $2, skipped_existing_rows = $3, linked_inserted_rows = $4,
                   publish_request_key = $5, published_by_type = $6, published_by_id = $7, published_by_name = $8,
                   published_by_role = $9, published_at = clock_timestamp(), publish_attempts = publish_attempts + 1,
                   staged_rows = NULL, failure_code = NULL
             WHERE id = $1`, [id, result.inserted, result.staged - result.inserted, result.linked, key,
            actor.type, actor.id, actor.name, actor.role]);
        const published = await batchById(client, id);
        await client.query('COMMIT');
        return { batch: toBatch(published), replayed: false };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err?.status) throw err;
        if (err?.code === '23505' && /publish_request/.test(String(err.constraint ?? ''))) {
            fail('This request key was already used for another import. Refresh and publish again.', 409, { errorCode: 'request_key_reused' });
        }
        if (locked && !isTransientDbError(err)) {
            await markFailed(id, err);
            throw Object.assign(new Error(PUBLISH_FAILED_MESSAGE), { status: 500, code: err?.code, errorCode: 'publish_failed' });
        }
        throw err;
    } finally {
        client.release();
    }
};

/* ─── Discard ──────────────────────────────────────────────────────────── */

/** Withdraw a staged or failed batch. A discarded batch answers as it is. */
export const discardImport = async ({ user, batchId } = {}) => {
    const actor = actorOf(user);
    const id = parseBatchId(batchId);
    await requireStorage();
    const scope = scopeIds(user);
    const { rows } = await pool.query(`UPDATE crm.walkin_import_batches
           SET status = 'discarded', discarded_at = clock_timestamp(), discarded_by_type = $2, discarded_by_id = $3,
               discarded_by_name = $4, staged_rows = NULL
         WHERE id = $1 AND status IN ('staged','failed') AND ($5::int[] IS NULL OR branch_id = ANY($5::int[]))
         RETURNING id`, [id, actor.type, actor.id, actor.name, scope]);
    const row = await batchById(pool, id);
    if (!row || !inScope(user, row.branch_id)) fail('This import was not found.', 404, { errorCode: 'batch_not_found' });
    if (row.status === 'published') fail('This import is already published and cannot be discarded.', 409, { errorCode: 'batch_already_published' });
    return { batch: toBatch(row), replayed: rows.length === 0 };
};

/* ─── 4. History ───────────────────────────────────────────────────────── */

/** Import history, newest first, fixed 15, scoped to the viewer's showrooms.
 *  Closed showrooms' past imports stay listed (showroom_closed: true). */
export const listImports = async ({ user, branchId, status, page } = {}) => {
    assertRole(user);
    const scope = scopeIds(user);
    const branch = branchId === undefined || branchId === null || branchId === '' ? null : parseBranchId(branchId);
    if (branch !== null && scope && !scope.includes(branch)) {
        fail('You can see imports only for your own showrooms.', 403, { field: 'branchId', errorCode: 'showroom_out_of_scope' });
    }
    if (status && !BATCH_STATUSES.includes(status)) fail('Choose a listed import status.', 400, { field: 'status', errorCode: 'status_invalid' });
    const { page: requested, perPage } = operationalPagination({ page });
    const storage = await storageStatus();
    if (storage !== 'ok') {
        return { storage, storage_message: STORAGE_NOT_CONFIGURED_MESSAGE, rows: [], total: null, page: 1, perPage, pages: 0 };
    }
    if (scope && !scope.length) return { storage, rows: [], total: 0, page: 1, perPage, pages: 0 };
    const filters = [scope, branch, status || null];
    const where = `WHERE ($1::int[] IS NULL OR b.branch_id = ANY($1::int[])) AND ($2::int IS NULL OR b.branch_id = $2)
          AND ($3::text IS NULL OR b.status = $3)`;
    const { rows: [{ total }] } = await pool.query(`SELECT COUNT(*)::int AS total FROM crm.walkin_import_batches b ${where}`, filters);
    const pages = total ? Math.ceil(total / perPage) : 0;
    const pageNo = Math.min(requested, Math.max(1, pages));
    const { rows } = await pool.query(`SELECT ${BATCH_SELECT} ${BATCH_FROM} ${where}
        ORDER BY b.created_at DESC, b.id DESC LIMIT $4 OFFSET $5`, [...filters, perPage, (pageNo - 1) * perPage]);
    return { storage, rows: rows.map(toBatch), total, page: pageNo, perPage, pages };
};

/** One batch with its stored row issues (fixed 15 per page). */
export const importDetail = async ({ user, batchId, page } = {}) => {
    assertRole(user);
    const id = parseBatchId(batchId);
    await requireStorage();
    const row = await batchById(pool, id, { withIssues: true });
    if (!row || !inScope(user, row.branch_id)) fail('This import was not found.', 404, { errorCode: 'batch_not_found' });
    const issues = Array.isArray(row.row_issues) ? row.row_issues : [];
    const { page: requested, perPage } = operationalPagination({ page });
    const pages = issues.length ? Math.ceil(issues.length / perPage) : 0;
    const pageNo = Math.min(requested, Math.max(1, pages));
    return {
        storage: 'ok',
        batch: toBatch(row),
        issues: {
            rows: issues.slice((pageNo - 1) * perPage, pageNo * perPage),
            total: issues.length,
            all_issues: Number(row.issues_total ?? issues.length),
            page: pageNo,
            perPage,
            pages,
        },
    };
};

/* ─── 5. Options and metrics ───────────────────────────────────────────── */

/** Showrooms the viewer may import for (active roster in scope), the column
 *  contract and what the viewer may see. */
export const visitOptions = async ({ user } = {}) => {
    assertRole(user);
    const scope = scopeIds(user);
    const storage = await storageStatus();
    const showrooms = scope && !scope.length ? [] : (await pool.query(ROSTER_SQL, [scope])).rows.map((row) => ({
        id: Number(row.id), code: row.code, name: row.name, active_since: dateOnly(row.active_since),
    }));
    return {
        storage,
        ...(storage === 'ok' ? {} : { storage_message: STORAGE_NOT_CONFIGURED_MESSAGE }),
        contract: REGISTER_CONTRACT,
        identity_rules: IDENTITY_RULES,
        showrooms,
        statuses: BATCH_STATUSES,
        conversion_visible: RECEPTION_CONVERSION_ROLES.includes(user.role),
        conversion_window_days: CONVERSION_WINDOW_DAYS,
        limits: { max_file_bytes: MAX_FILE_BYTES, max_rows: MAX_DATA_ROWS },
    };
};

const firstOfMonth = (ymd) => `${ymd.slice(0, 8)}01`;
const dayCount = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
export const parsePeriod = (from, to, today = todayIST()) => {
    const pick = (value, fallback, field) => {
        if (value === undefined || value === null || value === '') return fallback;
        const text = String(value).trim();
        if (!YMD_RE.test(text) || !isoDate(...text.split('-').map(Number))) fail('Choose dates as YYYY-MM-DD.', 400, { field, errorCode: 'period_invalid' });
        return text;
    };
    const start = pick(from, firstOfMonth(today), 'from');
    const end = pick(to, today, 'to');
    if (start > end) fail('The start date is after the end date.', 400, { field: 'from', errorCode: 'period_invalid' });
    if (dayCount(start, end) > MAX_PERIOD_DAYS) fail('Choose a period of at most two years.', 400, { field: 'from', errorCode: 'period_too_long' });
    return { from: start, to: end };
};
const parseBranchIds = (value) => {
    if (value === undefined || value === null || value === '') return [];
    const parts = (Array.isArray(value) ? value : [value]).flatMap((item) => String(item).split(',')).map((item) => item.trim()).filter(Boolean);
    const ids = parts.map((item) => (/^\d{1,9}$/.test(item) ? Number(item) : NaN));
    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) fail('Choose showrooms from the list.', 400, { field: 'branchIds', errorCode: 'branch_ids_invalid' });
    return [...new Set(ids)].sort((a, b) => a - b);
};

const rate = (converted, eligible) => (eligible > 0 ? Math.round((converted * 1000) / eligible) / 10 : null);
const windowFigure = (converted, eligible, open) => ({ converted, eligible, open, rate: rate(converted, eligible) });
const conversionOf = (row) => (row ? {
    linked_visits: row.linked_visits,
    same_day: windowFigure(row.same_day_converted, row.same_day_eligible, row.same_day_open),
    seven_day: windowFigure(row.seven_day_converted, row.seven_day_eligible, row.seven_day_open),
    kitty_same_day: windowFigure(row.kitty_same_day_converted, row.same_day_eligible, row.same_day_open),
    kitty_seven_day: windowFigure(row.kitty_seven_day_converted, row.seven_day_eligible, row.seven_day_open),
} : {
    linked_visits: 0,
    same_day: windowFigure(0, 0, 0),
    seven_day: windowFigure(0, 0, 0),
    kitty_same_day: windowFigure(0, 0, 0),
    kitty_seven_day: windowFigure(0, 0, 0),
});

/* A showroom is EXPECTED to keep a reception register only once it has
   booked a sale. KHO is a warehouse that has never sold anything and keeps no
   register; without this it would be "no import" forever, so coverage could
   never read complete. "Ever sold" rather than "sold recently": a showroom
   whose sales sync fails for a while must stay expected. */
const HAS_SOLD_SQL = 'EXISTS (SELECT 1 FROM sales.transactions t WHERE t._branch_id = r.id) AS has_sold';

/* Roster for a period when the visit tables are absent: the active roster.
   ROSTER: is_active = TRUE. $1 = int[] scope or NULL. */
const METRICS_ROSTER_ONLY_SQL = `SELECT r.id, r.code, r.name, r.is_active, r.active_since, ${HAS_SOLD_SQL}
      FROM core.v_active_branches r
     WHERE r.is_active = TRUE AND ($1::int[] IS NULL OR r.id = ANY($1::int[]))
     ORDER BY r.code`;

/* Roster for a period: active showrooms in scope (ROSTER, is_active = TRUE),
   plus a closed showroom only when it has visits in the period (HISTORICAL:
   past periods keep closed showrooms, labelled Closed showroom). */
const METRICS_ROSTER_SQL = `SELECT r.id, r.code, r.name, r.is_active, r.active_since, ${HAS_SOLD_SQL}
      FROM core.v_active_branches r
     WHERE (r.is_active = TRUE OR EXISTS (SELECT 1 FROM crm.walkin_visits v
                                           WHERE v.branch_id = r.id AND v.visit_date BETWEEN $2::date AND $3::date))
       AND ($1::int[] IS NULL OR r.id = ANY($1::int[]))
     ORDER BY r.code`;

/* Import coverage INSIDE the period: the published batches' visit-date
   ranges clipped to [from, to] and merged into islands (overlapping or
   back-to-back ranges join). Days between islands were never imported, so
   they are gaps, never zero visits. One row per island. */
const COVERAGE_SQL = `WITH clipped AS (
        SELECT branch_id, GREATEST(first_visit_date, $2::date) AS f, LEAST(last_visit_date, $3::date) AS t
          FROM crm.walkin_import_batches
         WHERE status = 'published' AND branch_id = ANY($1::int[])
           AND first_visit_date <= $3::date AND last_visit_date >= $2::date
    ), ordered AS (
        SELECT branch_id, f, t,
               MAX(t) OVER (PARTITION BY branch_id ORDER BY f, t ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS reach
          FROM clipped
    ), islands AS (
        SELECT branch_id, f, t,
               SUM(CASE WHEN reach IS NULL OR f > reach + 1 THEN 1 ELSE 0 END)
                   OVER (PARTITION BY branch_id ORDER BY f, t ROWS UNBOUNDED PRECEDING) AS island
          FROM ordered
    )
    SELECT branch_id, MIN(f) AS covered_from, MAX(t) AS covered_through, COUNT(*)::int AS batches
      FROM islands
     GROUP BY branch_id, island
     ORDER BY branch_id, covered_from`;

const laterOf = (a, b) => (a > b ? a : b);
const earlierOf = (a, b) => (a < b ? a : b);

/**
 * One showroom's coverage of a period. Pure.
 * Expected days run from the later of the period start and the showroom's
 * opening to the earlier of the period end and today (a future day cannot be
 * imported yet). ranges are the imported islands inside the period; gaps are
 * the expected days no published import covers.
 * @param {{ranges: Array<{from:string, through:string}>, from:string, to:string, today:string, activeSince:string|null}} input
 */
export const periodCoverage = ({ ranges = [], from, to, today, activeSince }) => {
    const expectedFrom = activeSince ? laterOf(from, activeSince) : null;
    const expectedThrough = earlierOf(to, today);
    const expectedDays = expectedFrom && expectedFrom <= expectedThrough ? dayCount(expectedFrom, expectedThrough) : 0;
    const sorted = [...ranges].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
    let coveredDays = 0;
    const gaps = [];
    if (expectedDays) {
        let cursor = expectedFrom;
        for (const range of sorted) {
            const start = laterOf(range.from, expectedFrom);
            const end = earlierOf(range.through, expectedThrough);
            if (start > end) continue;
            if (start > cursor) gaps.push({ from: cursor, through: addDays(start, -1) });
            const counted = laterOf(start, cursor);
            if (end >= counted) coveredDays += dayCount(counted, end);
            if (end >= cursor) cursor = addDays(end, 1);
        }
        if (cursor <= expectedThrough) gaps.push({ from: cursor, through: expectedThrough });
    }
    return {
        expected_from: expectedDays ? expectedFrom : null,
        expected_through: expectedDays ? expectedThrough : null,
        expected_days: expectedDays,
        covered_days: coveredDays,
        ranges: sorted.map((range) => ({ from: range.from, through: range.through })),
        gaps,
    };
};

/** Coverage state of one showroom-period (see visitMetrics). */
const coverageState = ({ coverage, hasImport, hasVisits, activeSince, hasSold }) => {
    if (hasImport || hasVisits) {
        return coverage.expected_days && coverage.covered_days >= coverage.expected_days ? 'covered'
            : coverage.expected_days ? 'partial' : 'covered';
    }
    if (!activeSince || !coverage.expected_days) return 'not_open';
    if (!hasSold) return 'not_expected';
    return 'no_import';
};

const VISIT_AGGREGATE_SQL = `SELECT branch_id,
           COUNT(*)::int AS visits,
           COUNT(DISTINCT COALESCE(mobile_last10, 'customer:' || customer_id::text))::int AS distinct_visitors,
           COUNT(*) FILTER (WHERE mobile_last10 IS NULL AND customer_id IS NULL)::int AS unidentified_visits,
           COUNT(customer_id)::int AS linked_visits
      FROM crm.walkin_visits
     WHERE branch_id = ANY($1::int[]) AND visit_date BETWEEN $2::date AND $3::date
     GROUP BY GROUPING SETS ((branch_id), ())`;

const LINKED_KEYS_SQL = `SELECT DISTINCT c.unique_customer_id
      FROM crm.walkin_visits v
      JOIN crm.customers c ON c.id = v.customer_id
     WHERE v.branch_id = ANY($1::int[]) AND v.visit_date BETWEEN $2::date AND $3::date`;

/* Conversion by EXACT customer link. A purchase is a qualifying bill of the
   shared purchase-history definition (customerPurchaseHistory.service.js)
   linked directly to the visit's customer. Kitty enrolment is a scheme
   account of that customer and showroom whose enrolment date falls in the
   window; instalment payments on existing accounts are never a conversion.
   Same day = the visit date, and only once that day has ended. 7-day = the
   visit date through 7 days after it, and only once that window has ended.

   CLEANUP-R2-G2-FU3 — link basis, decided and recorded rather than left open:
   this read counts link_state = 'direct' only, i.e. the bill's OWN customer
   link in the source data. It deliberately does NOT go through
   crmLinkOverrides.withLinkOverrides, so a U202 manual bill link does not
   turn a walk-in visit into a conversion. Reasons:
     - the figure is a measure of the showroom's floor work on the visit day,
       and a bill an administrator attached to the customer weeks later is
       evidence about the CUSTOMER, not about that day's selling;
     - a manual link can be added or corrected at any time, so admitting it
       would make a closed day's conversion rate move afterwards, which no
       other closed-window figure here does;
     - the same-day and 7-day windows only report once the window has ended,
       for exactly that reason.
   Customer 360, the Bills tab and the profile summary DO follow manual links
   (profileSummaryLinkBasis 'source_links_then_current_manual_overrides'), so
   the two numbers can legitimately differ for one customer. If the owner wants
   conversion to follow manual links too, the change is: wrap this read in
   crmLinkOverrides.withLinkOverrides, pass linkOverrides into
   purchaseHistoryCtesForRoster / qualifiedBillsSql, and accept
   link_state IN ('direct','manual') here — all three together, or the CTE and
   the filter disagree. */
const conversionSql = () => `WITH ${qualifiedBillsSql({ keysParam: '$1', asOfParam: '$2' })}, linked AS (
        SELECT v.branch_id, v.visit_date, c.unique_customer_id, c.cust_id
          FROM crm.walkin_visits v
          JOIN crm.customers c ON c.id = v.customer_id
         WHERE v.branch_id = ANY($3::int[]) AND v.visit_date BETWEEN $4::date AND $5::date
    ), purchases AS (
        SELECT DISTINCT unique_customer_id, purchase_date FROM qualified_bills WHERE link_state = 'direct'
    ), enrolments AS (
        SELECT DISTINCT k._branch_id AS branch_id, k.customer_id AS cust_id, k.enrollment_date
          FROM kitty.scheme_customer_accounts k
          JOIN (SELECT DISTINCT branch_id, cust_id FROM linked) l ON l.branch_id = k._branch_id AND l.cust_id = k.customer_id
         WHERE k.enrollment_date IS NOT NULL
    ), per_visit AS (
        SELECT l.branch_id,
               l.visit_date < $2::date AS day_closed,
               l.visit_date + ${CONVERSION_WINDOW_DAYS} < $2::date AS window_closed,
               EXISTS (SELECT 1 FROM purchases p WHERE p.unique_customer_id = l.unique_customer_id
                          AND p.purchase_date = l.visit_date) AS bought_same_day,
               EXISTS (SELECT 1 FROM purchases p WHERE p.unique_customer_id = l.unique_customer_id
                          AND p.purchase_date BETWEEN l.visit_date AND l.visit_date + ${CONVERSION_WINDOW_DAYS}) AS bought_in_window,
               EXISTS (SELECT 1 FROM enrolments e WHERE e.branch_id = l.branch_id AND e.cust_id = l.cust_id
                          AND e.enrollment_date = l.visit_date) AS kitty_same_day,
               EXISTS (SELECT 1 FROM enrolments e WHERE e.branch_id = l.branch_id AND e.cust_id = l.cust_id
                          AND e.enrollment_date BETWEEN l.visit_date AND l.visit_date + ${CONVERSION_WINDOW_DAYS}) AS kitty_in_window
          FROM linked l
    )
    SELECT branch_id,
           COUNT(*)::int AS linked_visits,
           COUNT(*) FILTER (WHERE day_closed)::int AS same_day_eligible,
           COUNT(*) FILTER (WHERE NOT day_closed)::int AS same_day_open,
           COUNT(*) FILTER (WHERE day_closed AND bought_same_day)::int AS same_day_converted,
           COUNT(*) FILTER (WHERE window_closed)::int AS seven_day_eligible,
           COUNT(*) FILTER (WHERE NOT window_closed)::int AS seven_day_open,
           COUNT(*) FILTER (WHERE window_closed AND bought_in_window)::int AS seven_day_converted,
           COUNT(*) FILTER (WHERE day_closed AND kitty_same_day)::int AS kitty_same_day_converted,
           COUNT(*) FILTER (WHERE window_closed AND kitty_in_window)::int AS kitty_seven_day_converted
      FROM per_visit
     GROUP BY GROUPING SETS ((branch_id), ())`;

export const METRICS_BASIS = Object.freeze({
    visits: 'reception_register_visits',
    identity: 'Showroom + visit date + mobile number, plus the register serial when the import mapped one; '
        + 'a visit already imported under the other rule (serial mapped or not) is never imported again',
    coverage: 'published import visit-date ranges inside the period; days no import covers are gaps (No data), never 0 visits',
    expected: 'active showrooms that have booked a sale, from their opening date to the earlier of the period end and today',
    distinct_visitors: 'last 10 mobile digits, else the linked customer',
    link: 'exact customer code of the same showroom at import',
    purchase: PURCHASE_HISTORY_BASIS,
    kitty: 'scheme account enrolment date; instalment payments are not conversions',
    window_days: CONVERSION_WINDOW_DAYS,
});

export const COVERAGE_STATES = Object.freeze(['covered', 'partial', 'no_import', 'not_open', 'not_expected']);
const FIGURE_STATES = new Set(['covered', 'partial']);
const EXPECTED_STATES = new Set(['covered', 'partial', 'no_import']);

/** Totals and the coverage verdict over the showroom rows. */
const summarise = (showrooms, overall, conversion) => {
    const codes = (state) => showrooms.filter((row) => row.state === state).map((row) => row.code);
    const withFigures = showrooms.filter((row) => FIGURE_STATES.has(row.state));
    const partial = codes('partial');
    const missing = codes('no_import');
    const coverage = !withFigures.length ? 'none' : (partial.length || missing.length ? 'partial' : 'complete');
    const known = withFigures.length > 0;
    return {
        visits: known ? (overall?.visits ?? 0) : null,
        distinct_visitors: known ? (overall?.distinct_visitors ?? 0) : null,
        unidentified_visits: known ? (overall?.unidentified_visits ?? 0) : null,
        linked_visits: known ? (overall?.linked_visits ?? 0) : null,
        coverage,
        covered_showrooms: codes('covered').length,
        partial_showrooms: partial,
        expected_showrooms: showrooms.filter((row) => EXPECTED_STATES.has(row.state)).length,
        missing_showrooms: missing,
        not_expected_showrooms: codes('not_expected'),
        conversion: known && conversion ? conversionOf(conversion.overall) : null,
    };
};
const kpisOf = (totals) => ({
    walkin_visits: totals.visits,
    walkin_distinct_visitors: totals.distinct_visitors,
    /* 'partial' whenever an expected showroom is only partly imported or not
       imported at all: the figure is then a floor, never the whole scope. */
    walkin_coverage: totals.coverage,
});

/**
 * Walk-in visit figures for a period. Every showroom in scope is a row:
 *   'covered'       published imports cover every expected day: figures shown;
 *   'partial'       imports cover only some expected days: figures for the
 *                   imported days, with coverage.ranges and coverage.gaps;
 *   'no_import'     expected but nothing imported: figures null ("No data"), never 0;
 *   'not_open'      opened after the period, or not yet trading: null, not expected;
 *   'not_expected'  never booked a sale (the KHO warehouse): null, not expected.
 * Expected days run from the later of the period start and the opening date
 * to the earlier of the period end and today.
 * Totals add up the covered and partial showrooms; totals.coverage is
 * 'complete' only when every expected showroom is fully covered, and the
 * partial and missing showrooms are named. kpis.walkin_visits is the
 * visits-based Walk-ins figure for the CRM dashboards (W10-06) with its own
 * basis and kpis.walkin_coverage; never mix it with customer-ID
 * registrations. Conversion is null for roles below admin (OQ-13).
 */
export const visitMetrics = async ({ user, from, to, branchIds } = {}) => {
    assertRole(user);
    const today = todayIST();
    const period = parsePeriod(from, to, today);
    const scope = scopeIds(user);
    const requested = parseBranchIds(branchIds);
    if (scope && requested.some((id) => !scope.includes(id))) {
        fail('Choose showrooms you can see.', 403, { field: 'branchIds', errorCode: 'showroom_out_of_scope' });
    }
    const filterIds = requested.length ? requested : scope;
    const conversionVisible = RECEPTION_CONVERSION_ROLES.includes(user.role);
    const storage = await storageStatus();
    const base = {
        storage,
        ...(storage === 'ok' ? {} : { storage_message: STORAGE_NOT_CONFIGURED_MESSAGE }),
        period: { ...period, as_of: today },
        basis: METRICS_BASIS,
        conversion_visible: conversionVisible,
        ...(conversionVisible ? {} : { conversion_note: CONVERSION_HIDDEN_NOTE }),
    };
    if (Array.isArray(filterIds) && !filterIds.length) {
        const totals = summarise([], null, null);
        return { ...base, showrooms: [], totals, kpis: kpisOf(totals) };
    }

    const storageReady = storage === 'ok';
    const roster = storageReady
        ? (await pool.query(METRICS_ROSTER_SQL, [filterIds, period.from, period.to])).rows
        : (await pool.query(METRICS_ROSTER_ONLY_SQL, [filterIds])).rows;
    const ids = roster.map((row) => Number(row.id));
    const read = async (sql, params) => (storageReady && ids.length ? (await pool.query(sql, params)).rows : []);
    const islands = await read(COVERAGE_SQL, [ids, period.from, period.to]);
    const aggregates = await read(VISIT_AGGREGATE_SQL, [ids, period.from, period.to]);
    const byBranch = new Map(aggregates.filter((row) => row.branch_id !== null).map((row) => [Number(row.branch_id), row]));
    const overall = aggregates.find((row) => row.branch_id === null) || null;
    const rangesBy = new Map();
    for (const island of islands) {
        const id = Number(island.branch_id);
        if (!rangesBy.has(id)) rangesBy.set(id, { ranges: [], batches: 0 });
        const entry = rangesBy.get(id);
        entry.ranges.push({ from: dateOnly(island.covered_from), through: dateOnly(island.covered_through) });
        entry.batches += Number(island.batches);
    }

    let conversion = null;
    if (conversionVisible && storageReady && ids.length) {
        const keys = (await pool.query(LINKED_KEYS_SQL, [ids, period.from, period.to])).rows.map((row) => row.unique_customer_id);
        const rows = keys.length ? (await pool.query(conversionSql(), [keys, today, ids, period.from, period.to])).rows : [];
        conversion = {
            byBranch: new Map(rows.filter((row) => row.branch_id !== null).map((row) => [Number(row.branch_id), row])),
            overall: rows.find((row) => row.branch_id === null) || null,
        };
    }

    const showrooms = roster.map((row) => {
        const id = Number(row.id);
        const since = dateOnly(row.active_since);
        const agg = byBranch.get(id);
        const imported = rangesBy.get(id) || { ranges: [], batches: 0 };
        const coverage = periodCoverage({ ranges: imported.ranges, from: period.from, to: period.to, today, activeSince: since });
        const state = coverageState({
            coverage, hasImport: imported.ranges.length > 0, hasVisits: Boolean(agg), activeSince: since, hasSold: row.has_sold !== false,
        });
        const figures = FIGURE_STATES.has(state);
        return {
            branch_id: id,
            code: row.code,
            name: row.name,
            closed: row.is_active === false,
            active_since: since,
            state,
            coverage,
            /* First and last imported day INSIDE the period (not all time). */
            imported_from: imported.ranges[0]?.from ?? null,
            imported_through: imported.ranges.at(-1)?.through ?? null,
            published_batches: storageReady ? imported.batches : null,
            visits: figures ? (agg?.visits ?? 0) : null,
            distinct_visitors: figures ? (agg?.distinct_visitors ?? 0) : null,
            unidentified_visits: figures ? (agg?.unidentified_visits ?? 0) : null,
            linked_visits: figures ? (agg?.linked_visits ?? 0) : null,
            conversion: figures && conversion ? conversionOf(conversion.byBranch.get(id)) : null,
        };
    });
    const totals = summarise(showrooms, overall, conversion);
    return { ...base, showrooms, totals, kpis: kpisOf(totals) };
};
