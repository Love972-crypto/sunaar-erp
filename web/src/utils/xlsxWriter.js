/* A small .xlsx writer — no external lib (same rule as csv.js).

   Owner 22-Oct-2026: Sales → Incentive (₹) keeps its "Download CSV" exactly as
   it is and gets a "Download Excel" beside it: Report info, Payout, one
   column-wise sheet per head and What you could get. The workbook is built in
   the browser from the payout already on screen, so the file always equals the
   screen, and no npm package is pulled in for it.

   What this writes, and why each choice:
   - An Office Open XML workbook (a ZIP of XML parts) that Excel on Windows,
     LibreOffice, Google Sheets and WPS / Excel on Android open with no repair
     prompt. The parts are the minimum Excel itself expects: content types,
     package rels, core + app properties, the workbook (+ bookViews, first sheet
     active), its rels, styles and one worksheet per sheet. Worksheet elements
     are written in schema order (dimension, sheetViews, sheetFormatPr, cols,
     sheetData, pageMargins) — Excel refuses a file whose elements are out of
     order.
   - Text is written as inline strings, never shared strings and never a
     formula: a cell that starts with "=" stays the words it is, and '0012'
     keeps its zeros. Characters XML 1.0 does not allow (control characters
     other than tab / line feed / carriage return, U+FFFE, U+FFFF, a lone half
     of a surrogate pair) are dropped; ₹, —, →, · and emoji are kept (UTF-8).
     Text over Excel's 32,767-character cell limit is cut and ends with '…'.
   - Figures are numbers, so they add up in the sheet: 'money' is #,##0 for a
     whole rupee figure and #,##0.00 when it has paise (Excel draws the commas
     with the PC's own digit grouping, so an Indian-locale Windows shows
     12,34,567). 'pct' holds the percent figure itself (72.1 means 72.1%) and
     shows at least one and at most three decimals, so a 0.25% slab rate reads
     0.25, never a rounded 0.3. A missing figure (null, '', NaN, Infinity) is
     an empty cell, never 0.
   - The ZIP is deterministic (fixed 1-Jan-1980 timestamps): the same sheets
     always give the same bytes. Parts are deflated with
     CompressionStream('deflate-raw') where the runtime has it (browsers,
     Node ≥ 18) and stored otherwise — both are ordinary ZIP methods every
     spreadsheet app reads.

   buildXlsx uses no DOM, so node tests import it; only downloadXlsx touches
   the page. */
import { downloadBlob } from './workbookDownload.js';

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const MAX_ROWS = 1048576;
const MAX_COLUMNS = 16384;
const MAX_CELL_TEXT = 32767;
const MAX_SHEET_NAME = 31;
const WIDTH_CAP = 60;
const WRAP_WIDTH_CAP = 48;
const MIN_WIDTH = 8;
const ZIP_LIMIT = 0xffffffff;               // a size / offset field this full means "see ZIP64", so it must stay below

const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/* ---------- text ---------- */

const isHighSurrogate = code => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = code => code >= 0xdc00 && code <= 0xdfff;

/* Drop every character XML 1.0 does not allow. Written as a char-code walk
   (not a regex of escapes) so no escaped control character sits in source. */
const xmlSafe = (text) => {
    let out = '';
    let start = 0;
    for (let index = 0; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        let bad = false;
        if (code < 0x20) bad = code !== 0x09 && code !== 0x0a && code !== 0x0d;
        else if (isHighSurrogate(code)) {
            if (isLowSurrogate(text.charCodeAt(index + 1))) { index += 1; continue; }
            bad = true;
        } else if (isLowSurrogate(code)) bad = true;
        else if (code === 0xfffe || code === 0xffff) bad = true;
        if (bad) {
            out += text.slice(start, index);
            start = index + 1;
        }
    }
    return start === 0 ? text : out + text.slice(start);
};

/* Cut to at most `max` UTF-16 units without splitting an emoji's pair. */
const cutUnits = (text, max) => {
    if (text.length <= max) return text;
    let end = max;
    if (isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
    return text.slice(0, end);
};

/* A cell's words: XML-safe, one kind of line break (CRLF / CR → LF, which is
   what Excel itself stores), and within the 32,767-character cell limit. */
const cellText = (value) => {
    const text = xmlSafe(value).replace(/\r\n?/g, '\n');
    return text.length > MAX_CELL_TEXT ? `${cutUnits(text, MAX_CELL_TEXT - 1)}…` : text;
};

const escapeXml = text => text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/* Spreadsheet text decodes _xHHHH_ as a character code (Excel, SheetJS), so a
   literal "_x0041_" would come back as "A". Its underscore is written as
   _x005F_ — the escape Excel itself uses — and the words round-trip. The
   underscore is matched with a lookahead, so the closing underscore of one
   code can open the next: "_x0041_x0042_" is written _x005F_x0041_x005F_x0042_,
   byte for byte what Excel 16 saves for it (a consuming match left the second
   code bare and Excel showed "_x0041B"). Excel decodes a lowercase x only
   ("_X0041_" stays as typed in Excel), but SheetJS and other readers decode
   an uppercase X too ("_X0041_" came back as "A"), so that form is escaped
   as well: Excel reads _x005F_X0041_ as "_X0041_", the same words. Sheet
   names are decoded the same way (a sheet named "_x0041_" showed as "A"). */
const escapeXstring = text => escapeXml(text).replace(/_(?=[xX][0-9A-Fa-f]{4}_)/g, '_x005F_');

/* ---------- references ---------- */

/** A1 column letters for a 0-based column index: 0 → A, 25 → Z, 26 → AA, 16383 → XFD. */
export const xlsxColumnName = (index) => {
    let n = Math.floor(index) + 1;
    if (!(n >= 1)) throw new Error(`xlsx column index ${index} is not a column.`);
    let name = '';
    while (n > 0) {
        const rest = (n - 1) % 26;
        name = String.fromCharCode(65 + rest) + name;
        n = (n - 1 - rest) / 26;
    }
    return name;
};

/* ---------- sheet names ---------- */

/* Excel's rules: 1–31 characters, none of [ ] : * ? / \, not starting or
   ending with an apostrophe, unique ignoring case. "History" is reserved by
   Excel (its change-tracking sheet), so it counts as taken. */
const trimSheetName = name => name.replace(/^[\s']+|[\s']+$/g, '');

const tidySheetName = (raw) => {
    const text = xmlSafe(String(raw ?? ''));
    let spaced = '';
    for (let index = 0; index < text.length; index += 1) {
        spaced += text.charCodeAt(index) < 0x20 ? ' ' : text[index];
    }
    return trimSheetName(spaced.replace(/[[\]:*?\/\\]/g, ' ').replace(/\s+/g, ' '));
};

const uniqueSheetNames = (sheets) => {
    const taken = new Set(['history']);
    return sheets.map((sheet, index) => {
        const base = trimSheetName(cutUnits(tidySheetName(sheet?.name), MAX_SHEET_NAME)) || `Sheet${index + 1}`;
        let name = base;
        for (let copy = 2; taken.has(name.toLowerCase()); copy += 1) {
            const suffix = ` (${copy})`;
            name = trimSheetName(cutUnits(base, MAX_SHEET_NAME - suffix.length)) + suffix;
        }
        taken.add(name.toLowerCase());
        return name;
    });
};

/* ---------- styles ---------- */

/* cellXfs: 0 = default, 1 = header (bold, light grey fill, thin bottom
   border, wrapped so a long heading in a narrow column still shows). From 2
   on: one xf per number format × bold × wrap, every one top-aligned so a
   wrapped Detail line and the figures beside it start on the same line. */
const NUM_FMT_IDS = [0, 3, 4, 164];        // General · #,##0 · #,##0.00 · 0.0##
const FMT = { general: 0, whole: 1, paise: 2, pct: 3 };
const HEADER_STYLE = 1;
const styleIndex = (fmt, bold, wrap) => 2 + fmt * 4 + (bold ? 2 : 0) + (wrap ? 1 : 0);

const stylesXml = () => {
    const xfs = [
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>',
    ];
    for (let fmt = 0; fmt < NUM_FMT_IDS.length; fmt += 1) {
        for (const bold of [false, true]) {
            for (const wrap of [false, true]) {
                xfs.push(`<xf numFmtId="${NUM_FMT_IDS[fmt]}" fontId="${bold ? 1 : 0}" fillId="0" borderId="0" xfId="0"`
                    + `${fmt ? ' applyNumberFormat="1"' : ''}${bold ? ' applyFont="1"' : ''} applyAlignment="1">`
                    + `<alignment vertical="top"${wrap ? ' wrapText="1"' : ''}/></xf>`);
            }
        }
    }
    return `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">`
        + '<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0##"/></numFmts>'
        + '<fonts count="2">'
        + '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'
        + '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>'
        + '</fonts>'
        + '<fills count="3">'
        + '<fill><patternFill patternType="none"/></fill>'
        + '<fill><patternFill patternType="gray125"/></fill>'
        + '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/><bgColor indexed="64"/></patternFill></fill>'
        + '</fills>'
        + '<borders count="2">'
        + '<border><left/><right/><top/><bottom/><diagonal/></border>'
        + '<border><left/><right/><top/><bottom style="thin"><color rgb="FFBFBFBF"/></bottom><diagonal/></border>'
        + '</borders>'
        + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        + `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>`
        + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
        + '<dxfs count="0"/><tableStyles count="0"/>'
        + '</styleSheet>';
};

/* ---------- cells ---------- */

const KNOWN_TYPES = new Set(['text', 'number', 'money', 'pct']);
const NUMERIC_LITERAL = /^-?\d+(\.\d+)?$/;

/* One cell → { n, fmt, style } (a number) | { s, style } (text) | null (no
   cell). A cell object's own type / bold / wrap win over the column's. A
   plain numeric string ('1234.50') in a number / money / pct column is the
   figure; any other string there ('—', 'not reported') stays words. A
   'text' column writes even a number as words. */
const resolveCell = (raw, columnType, columnWrap) => {
    let value = raw;
    let type = columnType;
    let bold = false;
    let wrap = columnWrap;
    if (value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'v')) {
        if (KNOWN_TYPES.has(value.type)) type = value.type;
        bold = value.bold === true;
        if (typeof value.wrap === 'boolean') wrap = value.wrap;
        value = value.v;
    }
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    const numeric = type === 'number' || type === 'money' || type === 'pct' || (type == null && typeof value === 'number');
    if (numeric) {
        let n = null;
        if (typeof value === 'number') n = value;
        else if (typeof value === 'string' && NUMERIC_LITERAL.test(value.trim())) n = Number(value.trim());
        if (n !== null && Number.isFinite(n)) {
            const fmt = type === 'money' ? (Number.isInteger(n) ? FMT.whole : FMT.paise)
                : type === 'pct' ? FMT.pct : FMT.general;
            return { n: Object.is(n, -0) ? 0 : n, fmt, style: styleIndex(fmt, bold, wrap) };
        }
    }
    const s = cellText(typeof value === 'string' ? value : String(value));
    return s === '' ? null : { s, style: styleIndex(FMT.general, bold, wrap) };
};

const groupedLength = (n, decimals) => {
    const digits = String(Math.trunc(Math.abs(Math.round(n * 100) / 100))).length;
    return digits + Math.floor((digits - 1) / 3) + (decimals ? decimals + 1 : 0) + (n < 0 ? 1 : 0);
};

/* Roughly how many characters a cell shows — for a column's default width. */
const shownLength = (cell) => {
    if (cell.s != null) {
        let longest = 0;
        for (const line of cell.s.split('\n')) longest = Math.max(longest, line.length);
        return longest;
    }
    if (cell.fmt === FMT.whole) return groupedLength(cell.n, 0);
    if (cell.fmt === FMT.paise) return groupedLength(cell.n, 2);
    if (cell.fmt === FMT.pct) return String(Math.round(cell.n * 1000) / 1000).length;
    return Math.min(String(cell.n).length, 11);
};

const cellXml = (ref, cell) => (cell.s != null
    ? `<c r="${ref}" s="${cell.style}" t="inlineStr"><is><t xml:space="preserve">${escapeXstring(cell.s)}</t></is></c>`
    : `<c r="${ref}" s="${cell.style}"><v>${String(cell.n)}</v></c>`);

/* ---------- worksheet ---------- */

const worksheetXml = (sheet, sheetIndex, sheetName) => {
    const columns = Array.isArray(sheet?.columns) ? sheet.columns : [];
    const top = Array.isArray(sheet?.top) ? sheet.top : [];
    const body = Array.isArray(sheet?.rows) ? sheet.rows : [];
    const hasHeader = columns.length > 0;
    const totalRows = top.length + (hasHeader ? 1 : 0) + body.length;
    if (totalRows > MAX_ROWS) throw new Error(`Sheet "${sheetName}" has ${totalRows} rows; an .xlsx sheet holds at most ${MAX_ROWS}.`);

    const colType = columns.map(column => (KNOWN_TYPES.has(column?.type) ? column.type : null));
    const colWrap = columns.map(column => column?.wrap === true);
    const longest = columns.map(column => Math.ceil(String(column?.header ?? '').length * 1.1));
    const rowsXml = [];
    let lastRow = 0;
    let lastCol = 0;
    const checkWidth = (count) => {
        if (count > MAX_COLUMNS) throw new Error(`Sheet "${sheetName}" has ${count} columns; an .xlsx sheet holds at most ${MAX_COLUMNS}.`);
    };
    const pushRow = (rowNumber, cells) => {
        if (!cells.length) return;
        rowsXml.push(`<row r="${rowNumber}">${cells.join('')}</row>`);
        lastRow = rowNumber;
    };

    let rowNumber = 0;
    for (const values of top) {
        rowNumber += 1;
        const list = Array.isArray(values) ? values : [];
        checkWidth(list.length);
        const cells = [];
        list.forEach((value, col) => {
            const cell = resolveCell(value, null, false);
            if (!cell) return;
            cells.push(cellXml(`${xlsxColumnName(col)}${rowNumber}`, cell));
            lastCol = Math.max(lastCol, col + 1);
        });
        pushRow(rowNumber, cells);
    }
    if (hasHeader) {
        rowNumber += 1;
        checkWidth(columns.length);
        const cells = columns.map((column, col) => {
            const header = cellText(String(column?.header ?? ''));
            const ref = `${xlsxColumnName(col)}${rowNumber}`;
            return header === ''
                ? `<c r="${ref}" s="${HEADER_STYLE}"/>`
                : `<c r="${ref}" s="${HEADER_STYLE}" t="inlineStr"><is><t xml:space="preserve">${escapeXstring(header)}</t></is></c>`;
        });
        lastCol = Math.max(lastCol, columns.length);
        pushRow(rowNumber, cells);
    }
    const headerRow = rowNumber;
    for (const values of body) {
        rowNumber += 1;
        const list = Array.isArray(values) ? values : [];
        checkWidth(list.length);
        const cells = [];
        list.forEach((value, col) => {
            const cell = resolveCell(value, colType[col] ?? null, colWrap[col] ?? false);
            if (!cell) return;
            cells.push(cellXml(`${xlsxColumnName(col)}${rowNumber}`, cell));
            lastCol = Math.max(lastCol, col + 1);
            if (col < longest.length) longest[col] = Math.max(longest[col], shownLength(cell));
        });
        pushRow(rowNumber, cells);
    }

    const cols = columns.map((column, col) => {
        const given = Number(column?.width);
        const width = Number.isFinite(given) && given > 0
            ? Math.min(given, 255)
            : Math.min(Math.max(longest[col] + 2, MIN_WIDTH), colWrap[col] ? WRAP_WIDTH_CAP : WIDTH_CAP);
        return `<col min="${col + 1}" max="${col + 1}" width="${Math.round(width * 100) / 100}" customWidth="1"/>`;
    });

    const freezeGiven = Number(sheet?.freeze);
    const freeze = sheet?.freeze != null && Number.isInteger(freezeGiven) && freezeGiven >= 0
        ? Math.min(freezeGiven, MAX_ROWS - 1)
        : headerRow;
    /* Owner 22-Oct-2026 (round 3, one sheet per head): Emp Code, Name and
       Showroom stay on screen while the head's columns scroll sideways, so
       freezeCols (columns to freeze from the left, default 0 = none) pins
       them beside the frozen rows. Written as Excel itself saves a frozen
       pane: one <pane> with xSplit / ySplit and the selection of each pane. */
    const freezeColsGiven = Number(sheet?.freezeCols);
    const freezeCols = sheet?.freezeCols != null && Number.isInteger(freezeColsGiven) && freezeColsGiven > 0
        ? Math.min(freezeColsGiven, MAX_COLUMNS - 1)
        : 0;
    const selected = sheetIndex === 0 ? ' tabSelected="1"' : '';
    const firstFree = xlsxColumnName(freezeCols);
    let view = `<sheetView workbookViewId="0"${selected}/>`;
    if (freeze > 0 && freezeCols > 0) {
        view = `<sheetView workbookViewId="0"${selected}><pane xSplit="${freezeCols}" ySplit="${freeze}" topLeftCell="${firstFree}${freeze + 1}" activePane="bottomRight" state="frozen"/>`
            + `<selection pane="topRight" activeCell="${firstFree}1" sqref="${firstFree}1"/>`
            + `<selection pane="bottomLeft" activeCell="A${freeze + 1}" sqref="A${freeze + 1}"/>`
            + `<selection pane="bottomRight" activeCell="${firstFree}${freeze + 1}" sqref="${firstFree}${freeze + 1}"/></sheetView>`;
    } else if (freeze > 0) {
        view = `<sheetView workbookViewId="0"${selected}><pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" activePane="bottomLeft" state="frozen"/>`
            + `<selection pane="bottomLeft" activeCell="A${freeze + 1}" sqref="A${freeze + 1}"/></sheetView>`;
    } else if (freezeCols > 0) {
        view = `<sheetView workbookViewId="0"${selected}><pane xSplit="${freezeCols}" topLeftCell="${firstFree}1" activePane="topRight" state="frozen"/>`
            + `<selection pane="topRight" activeCell="${firstFree}1" sqref="${firstFree}1"/></sheetView>`;
    }
    const dimension = lastRow && lastCol && (lastRow > 1 || lastCol > 1)
        ? `A1:${xlsxColumnName(lastCol - 1)}${lastRow}`
        : 'A1';

    return `${XML_HEAD}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`
        + `<dimension ref="${dimension}"/>`
        + `<sheetViews>${view}</sheetViews>`
        + '<sheetFormatPr defaultRowHeight="15"/>'
        + (cols.length ? `<cols>${cols.join('')}</cols>` : '')
        + `<sheetData>${rowsXml.join('')}</sheetData>`
        + '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'
        + '</worksheet>';
};

/* ---------- package parts ---------- */

const contentTypesXml = sheetCount => `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + Array.from({ length: sheetCount }, (_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    + '</Types>';

const rootRelsXml = () => `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">`
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
    + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
    + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
    + '</Relationships>';

/* No created / modified date on purpose: the same sheets give the same bytes. */
const coreXml = () => `${XML_HEAD}<cp:coreProperties`
    + ' xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"'
    + ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"'
    + ' xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + '<dc:creator>Sunaar ERP</dc:creator></cp:coreProperties>';

const appXml = () => `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"`
    + ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + '<Application>Sunaar ERP</Application></Properties>';

const workbookXml = names => `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`
    + '<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="12300" activeTab="0"/></bookViews>'
    + `<sheets>${names.map((name, index) => `<sheet name="${escapeXstring(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets>`
    + '</workbook>';

const workbookRelsXml = sheetCount => `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">`
    + Array.from({ length: sheetCount }, (_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')
    + `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + '</Relationships>';

/* ---------- ZIP ---------- */

let crcTable = null;
const crc32 = (bytes) => {
    if (!crcTable) {
        crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n += 1) {
            let c = n;
            for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            crcTable[n] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for (let index = 0; index < bytes.length; index += 1) crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
};

const joinBytes = (chunks, size) => {
    const out = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
};

/* Raw DEFLATE through the platform's CompressionStream, or null when this
   runtime has none / lacks 'deflate-raw' (older WebViews): the part is then
   stored. Write and read run together so a large part cannot stall on the
   stream's backpressure. */
const canDeflate = () => {
    const Stream = globalThis.CompressionStream;
    if (typeof Stream !== 'function') return false;
    try { new Stream('deflate-raw'); return true; } catch { return false; }
};

const deflateRaw = async (bytes) => {
    const stream = new globalThis.CompressionStream('deflate-raw');
    const writer = stream.writable.getWriter();
    const written = writer.write(bytes).then(() => writer.close());
    written.catch(() => { /* surfaced by the await below */ });
    const reader = stream.readable.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        chunks.push(value);
        size += value.length;
    }
    await written;
    return joinBytes(chunks, size);
};

const zipEntry = async (name, data, deflate) => {
    let method = 0;
    let stored = data;
    if (deflate) {
        try {
            const packed = await deflateRaw(data);
            if (packed.length < data.length) { method = 8; stored = packed; }
        } catch { /* keep it stored */ }
    }
    return { name: new TextEncoder().encode(name), method, crc: crc32(data), size: data.length, stored };
};

const DOS_TIME = 0;                          // 00:00:00
const DOS_DATE = (0 << 9) | (1 << 5) | 1;    // 1-Jan-1980: fixed, so the bytes are deterministic
const UTF8_FLAG = 0x0800;

const zipArchive = (entries) => {
    if (entries.length >= 0xffff) throw new Error('The workbook has too many parts to save as one .xlsx file.');
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const entry of entries) {
        if (entry.size >= ZIP_LIMIT || entry.stored.length >= ZIP_LIMIT) throw new Error('The workbook is too large to save as one .xlsx file (over 4 GB).');
        const local = new Uint8Array(30 + entry.name.length);
        const view = new DataView(local.buffer);
        view.setUint32(0, 0x04034b50, true);
        view.setUint16(4, 20, true);
        view.setUint16(6, UTF8_FLAG, true);
        view.setUint16(8, entry.method, true);
        view.setUint16(10, DOS_TIME, true);
        view.setUint16(12, DOS_DATE, true);
        view.setUint32(14, entry.crc, true);
        view.setUint32(18, entry.stored.length, true);
        view.setUint32(22, entry.size, true);
        view.setUint16(26, entry.name.length, true);
        view.setUint16(28, 0, true);
        local.set(entry.name, 30);

        const record = new Uint8Array(46 + entry.name.length);
        const cview = new DataView(record.buffer);
        cview.setUint32(0, 0x02014b50, true);
        cview.setUint16(4, 20, true);
        cview.setUint16(6, 20, true);
        cview.setUint16(8, UTF8_FLAG, true);
        cview.setUint16(10, entry.method, true);
        cview.setUint16(12, DOS_TIME, true);
        cview.setUint16(14, DOS_DATE, true);
        cview.setUint32(16, entry.crc, true);
        cview.setUint32(20, entry.stored.length, true);
        cview.setUint32(24, entry.size, true);
        cview.setUint16(28, entry.name.length, true);
        cview.setUint16(30, 0, true);            // extra
        cview.setUint16(32, 0, true);            // comment
        cview.setUint16(34, 0, true);            // disk
        cview.setUint16(36, 0, true);            // internal attributes
        cview.setUint32(38, 0, true);            // external attributes
        cview.setUint32(42, offset, true);
        record.set(entry.name, 46);

        chunks.push(local, entry.stored);
        central.push(record);
        offset += local.length + entry.stored.length;
        if (offset >= ZIP_LIMIT) throw new Error('The workbook is too large to save as one .xlsx file (over 4 GB).');
    }
    const centralSize = central.reduce((sum, record) => sum + record.length, 0);
    if (offset + centralSize >= ZIP_LIMIT) throw new Error('The workbook is too large to save as one .xlsx file (over 4 GB).');
    const end = new Uint8Array(22);
    const eview = new DataView(end.buffer);
    eview.setUint32(0, 0x06054b50, true);
    eview.setUint16(4, 0, true);
    eview.setUint16(6, 0, true);
    eview.setUint16(8, entries.length, true);
    eview.setUint16(10, entries.length, true);
    eview.setUint32(12, centralSize, true);
    eview.setUint32(16, offset, true);
    eview.setUint16(20, 0, true);
    return joinBytes([...chunks, ...central, end], offset + centralSize + end.length);
};

/* ---------- public ---------- */

/** sheets: [{ name, columns: [{ header, width?, type?, wrap? }], rows: [[cell, ...]], top?, freeze?, freezeCols? }]
 *  type: 'text' | 'number' | 'money' | 'pct' (default: by value — number → number, else text)
 *  cell: string | number | null | undefined | { v, type?, bold? }   (null/undefined/'' → empty cell)
 *  The header row is `columns[].header` (bold), written as row 1 — unless the sheet passes
 *  `top: [[...], ...]`: rows written ABOVE the header (e.g. a note, an as-of line); the header then
 *  follows them. freeze: rows to freeze from the top (default: through the header row; 0 = none).
 *  freezeCols: columns to freeze from the left (default 0 = none), e.g. 3 keeps Emp Code / Name /
 *  Showroom on screen while the other columns scroll.
 *  columns[].wrap: true wraps that column's text (long Detail / Needs columns).
 *  A row that is not an array (or has no filled cell) is a blank row.
 *  compress: false stores every part instead of deflating it (tests; the default deflates when it can).
 *  Resolves to a Uint8Array holding a valid .xlsx (Office Open XML ZIP). */
export const buildXlsx = async ({ sheets, compress = true } = {}) => {
    if (!Array.isArray(sheets) || sheets.length === 0) throw new Error('An .xlsx workbook needs at least one sheet.');
    const names = uniqueSheetNames(sheets);
    const parts = [
        ['[Content_Types].xml', contentTypesXml(sheets.length)],
        ['_rels/.rels', rootRelsXml()],
        ['docProps/core.xml', coreXml()],
        ['docProps/app.xml', appXml()],
        ['xl/workbook.xml', workbookXml(names)],
        ['xl/_rels/workbook.xml.rels', workbookRelsXml(sheets.length)],
        ['xl/styles.xml', stylesXml()],
        ...sheets.map((sheet, index) => [`xl/worksheets/sheet${index + 1}.xml`, worksheetXml(sheet, index, names[index])]),
    ];
    const deflate = compress !== false && canDeflate();
    const encoder = new TextEncoder();
    const entries = await Promise.all(parts.map(([name, xml]) => zipEntry(name, encoder.encode(xml), deflate)));
    return zipArchive(entries);
};

/** Save it in the browser (Blob + anchor; uses downloadBlob from utils/workbookDownload.js). */
export const downloadXlsx = (filename, bytes) => {
    const name = String(filename || 'workbook');
    downloadBlob(new Blob([bytes], { type: XLSX_MIME }), /\.xlsx$/i.test(name) ? name : `${name}.xlsx`);
};
