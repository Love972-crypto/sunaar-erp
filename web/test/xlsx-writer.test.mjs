import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { buildXlsx, xlsxColumnName, XLSX_MIME } from '../src/utils/xlsxWriter.js';

/* The Incentive "Download Excel" (owner 22-Oct-2026) is written by our own
   dependency-free writer. These tests unzip its bytes by hand (every part's
   CRC checked), read the workbook back with SheetJS from the backend's
   node_modules (never a web dependency) and check the XML the way a strict
   parser does, so a file Excel would "repair" fails here first. */

const backendRequire = createRequire(new URL('../../backend/package.json', import.meta.url));
const webRequire = createRequire(new URL('../package.json', import.meta.url));
const optional = (load) => { try { return load(); } catch { return null; } };
const XLSX = optional(() => backendRequire('xlsx'));
const sax = optional(() => webRequire('sax'));
const NEEDS_SHEETJS = XLSX ? false : 'SheetJS (xlsx) is not installed in backend/node_modules — read-back skipped';
const NEEDS_SAX = sax ? false : 'sax is not installed in web/node_modules — strict XML check skipped';

/* ---------- a ZIP reader written for the test, independent of the writer ---------- */

let table = null;
const crc32 = (bytes) => {
    if (typeof zlib.crc32 === 'function') return zlib.crc32(bytes) >>> 0;
    if (!table) {
        table = Array.from({ length: 256 }, (_, n) => {
            let c = n;
            for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            return c >>> 0;
        });
    }
    let crc = 0xffffffff;
    for (const byte of bytes) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
};

const unzip = (bytes) => {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
    let end = -1;
    for (let at = buf.length - 22; at >= 0; at -= 1) {
        if (buf.readUInt32LE(at) === 0x06054b50) { end = at; break; }
    }
    assert.ok(end >= 0, 'end of central directory record found');
    assert.equal(end, buf.length - 22, 'no ZIP comment and nothing after the end record');
    const count = buf.readUInt16LE(end + 10);
    assert.equal(buf.readUInt16LE(end + 8), count, 'entries on this disk = total entries');
    const centralSize = buf.readUInt32LE(end + 12);
    const centralOffset = buf.readUInt32LE(end + 16);
    assert.equal(centralOffset + centralSize, end, 'the central directory ends where the end record starts');
    const parts = new Map();
    let at = centralOffset;
    let nextLocal = 0;
    for (let index = 0; index < count; index += 1) {
        assert.equal(buf.readUInt32LE(at), 0x02014b50, 'central directory header signature');
        const flags = buf.readUInt16LE(at + 8);
        const method = buf.readUInt16LE(at + 10);
        const dosTime = buf.readUInt16LE(at + 12);
        const dosDate = buf.readUInt16LE(at + 14);
        const crc = buf.readUInt32LE(at + 16);
        const packedSize = buf.readUInt32LE(at + 20);
        const size = buf.readUInt32LE(at + 24);
        const nameLength = buf.readUInt16LE(at + 28);
        const extra = buf.readUInt16LE(at + 30);
        const comment = buf.readUInt16LE(at + 32);
        const localOffset = buf.readUInt32LE(at + 42);
        const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
        at += 46 + nameLength + extra + comment;

        // Entries sit back to back from byte 0, in central-directory order, with no gap.
        assert.equal(localOffset, nextLocal, `${name}: local header where the previous entry ended`);
        assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `${name}: local header signature`);
        assert.equal(buf.readUInt16LE(localOffset + 6), flags, `${name}: local flags = central flags`);
        assert.equal(flags & 0x0008, 0, `${name}: no data descriptor (sizes are in the headers)`);
        assert.equal(buf.readUInt16LE(localOffset + 8), method, `${name}: local method = central method`);
        assert.deepEqual([buf.readUInt16LE(localOffset + 10), buf.readUInt16LE(localOffset + 12)], [dosTime, dosDate], `${name}: local time/date = central`);
        assert.deepEqual([dosTime, dosDate], [0, 0x21], `${name}: fixed 00:00 1-Jan-1980 stamp`);
        assert.equal(buf.toString('utf8', localOffset + 30, localOffset + 30 + buf.readUInt16LE(localOffset + 26)), name, `${name}: local name = central name`);
        assert.equal(buf.readUInt32LE(localOffset + 14), crc, `${name}: local CRC = central CRC`);
        assert.equal(buf.readUInt32LE(localOffset + 18), packedSize, `${name}: local compressed size = central`);
        assert.equal(buf.readUInt32LE(localOffset + 22), size, `${name}: local size = central`);
        const localName = buf.readUInt16LE(localOffset + 26);
        const localExtra = buf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localName + localExtra;
        const packed = buf.subarray(dataStart, dataStart + packedSize);
        assert.ok(method === 0 || method === 8, `${name}: method ${method} is stored or deflate`);
        const data = method === 8 ? zlib.inflateRawSync(packed) : Buffer.from(packed);
        assert.equal(data.length, size, `${name}: unpacked size`);
        assert.equal(crc32(data), crc, `${name}: CRC-32 matches the data`);
        assert.equal(flags & 0x0800, 0x0800, `${name}: UTF-8 name flag`);
        if (method === 8) assert.ok(packedSize < size, `${name}: deflated only when it is smaller`);
        parts.set(name, { method, xml: data.toString('utf8') });
        nextLocal = dataStart + packedSize;
    }
    assert.equal(nextLocal, centralOffset, 'the central directory starts right after the last entry');
    return parts;
};

/* A strict, namespace-aware parse of every XML part: a part that is not
   well-formed throws here, as it would make Excel offer a repair. */
const assertWellFormed = (parts) => {
    if (!sax) return;
    for (const [name, { xml }] of parts) {
        const parser = sax.parser(true, { xmlns: true });
        let failure = null;
        parser.onerror = (error) => { failure = error; parser.resume(); };
        parser.write(xml).close();
        assert.equal(failure, null, `${name} is well-formed XML${failure ? `: ${failure.message}` : ''}`);
    }
};

const read = bytes => XLSX.read(Buffer.from(bytes), { type: 'buffer', cellNF: true });
const control = code => String.fromCharCode(code);

const SAMPLE = () => ({
    sheets: [
        {
            name: 'Report info',
            columns: [{ header: 'Field' }, { header: 'Value', wrap: true }],
            rows: [['Report', 'Incentive (₹) — RSO'], ['Month', 'Oct 2026'], ['Sheets', 'Payout · Details · Slab ladder → If conditions met']],
        },
        {
            name: 'Payout',
            top: [['Every figure is worked out on today\'s values.'], ['As of 22 Oct 2026']],
            columns: [
                { header: 'Emp Code', type: 'text' },
                { header: 'Name' },
                { header: 'Amount (₹)', type: 'money' },
                { header: 'Ach %', type: 'pct' },
                { header: 'Count', type: 'number' },
                { header: 'Detail', wrap: true },
            ],
            rows: [
                ['0012', 'Asha', 1358, 72.1, 3, 'Store sale was below 80% → slab down'],
                ['0255', '=SUM(A1:A9)', 1629.5, 0.25, 0, null],
                [],
                ['0300', 'Ravi 💎 ₹', -450, 80, '', `line one${control(1)}${control(8)}\r\nline two`],
                [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, ''],
                ['0400', { v: 'Total', bold: true }, { v: 36071, bold: true }, '—', '17', { v: 12, type: 'text' }],
            ],
        },
        { name: 'Details', columns: [{ header: 'Head' }], rows: [['Diamond']] },
    ],
});

test('XLSX_MIME is the spreadsheet media type', () => {
    assert.equal(XLSX_MIME, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
});

test('column letters: A..Z, AA.., ZZ, AAA, XFD', () => {
    assert.deepEqual([0, 1, 25, 26, 27, 29, 51, 52, 701, 702, 16383].map(xlsxColumnName),
        ['A', 'B', 'Z', 'AA', 'AB', 'AD', 'AZ', 'BA', 'ZZ', 'AAA', 'XFD']);
});

test('the package holds every part Excel expects, each with a correct CRC, all well-formed', async () => {
    const bytes = await buildXlsx(SAMPLE());
    assert.ok(bytes instanceof Uint8Array);
    const parts = unzip(bytes);
    assert.deepEqual([...parts.keys()], [
        '[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml',
        'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml',
        'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml',
    ]);
    assertWellFormed(parts);
    const types = parts.get('[Content_Types].xml').xml;
    for (const index of [1, 2, 3]) assert.match(types, new RegExp(`PartName="/xl/worksheets/sheet${index}.xml"`));
    assert.match(parts.get('xl/_rels/workbook.xml.rels').xml, /Id="rId4"[^>]+relationships\/styles" Target="styles.xml"/);
    assert.match(parts.get('xl/workbook.xml').xml, /<bookViews><workbookView [^>]*activeTab="0"\/><\/bookViews><sheets>/);
    // First sheet active, the others not.
    assert.match(parts.get('xl/worksheets/sheet1.xml').xml, /<sheetView workbookViewId="0" tabSelected="1">/);
    assert.doesNotMatch(parts.get('xl/worksheets/sheet2.xml').xml, /tabSelected/);
    // No shared strings: every text cell is an inline string, and no formula anywhere.
    assert.equal(parts.has('xl/sharedStrings.xml'), false);
    for (const index of [1, 2, 3]) assert.doesNotMatch(parts.get(`xl/worksheets/sheet${index}.xml`).xml, /<f[ >]/);
});

test('styles.xml: the mandatory fills come first and every count matches its children', async () => {
    const xml = unzip(await buildXlsx(SAMPLE())).get('xl/styles.xml').xml;
    const block = tag => new RegExp(`<${tag} count="(\\d+)">([\\s\\S]*?)</${tag}>`).exec(xml);
    for (const [tag, child] of [['numFmts', 'numFmt'], ['fonts', 'font'], ['fills', 'fill'], ['borders', 'border'],
        ['cellStyleXfs', 'xf'], ['cellXfs', 'xf'], ['cellStyles', 'cellStyle']]) {
        const match = block(tag);
        assert.ok(match, `${tag} present`);
        const children = match[2].match(new RegExp(`<${child}[ />]`, 'g')) || [];
        assert.equal(children.length, Number(match[1]), `${tag} count = number of <${child}>`);
    }
    const fills = block('fills')[2];
    assert.ok(fills.indexOf('patternType="none"') < fills.indexOf('patternType="gray125"'));
    assert.ok(fills.indexOf('patternType="gray125"') < fills.indexOf('patternType="solid"'));
    const order = ['<numFmts', '<fonts', '<fills', '<borders', '<cellStyleXfs', '<cellXfs', '<cellStyles', '<dxfs', '<tableStyles'];
    const at = order.map(tag => xml.indexOf(tag));
    assert.deepEqual([...at].sort((a, b) => a - b), at, 'styleSheet children in schema order');
    assert.match(xml, /<numFmt numFmtId="164" formatCode="0.0##"\/>/);
    // Every s="n" a sheet uses points at an existing xf.
    const xfCount = Number(block('cellXfs')[1]);
    const sheet = unzip(await buildXlsx(SAMPLE())).get('xl/worksheets/sheet2.xml').xml;
    for (const [, s] of sheet.matchAll(/ s="(\d+)"/g)) assert.ok(Number(s) < xfCount, `style ${s} exists`);
});

test('worksheet elements are in schema order, with a dimension and a frozen header', async () => {
    const parts = unzip(await buildXlsx(SAMPLE()));
    const xml = parts.get('xl/worksheets/sheet2.xml').xml;
    const order = ['<dimension ', '<sheetViews>', '<sheetFormatPr ', '<cols>', '<sheetData>', '<pageMargins '];
    const at = order.map(tag => xml.indexOf(tag));
    assert.ok(at.every(index => index > 0), 'every element present');
    assert.deepEqual([...at].sort((a, b) => a - b), at, 'schema order');
    assert.match(xml, /<dimension ref="A1:F9"\/>/);
    // Two top rows + the header → three rows frozen, scrolling starts at row 4.
    assert.match(xml, /<pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"\/><selection pane="bottomLeft" activeCell="A4" sqref="A4"\/>/);
    // No top rows → only the header row frozen.
    assert.match(parts.get('xl/worksheets/sheet1.xml').xml, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/);
    // freeze: 0 → no pane; freeze: 5 → five rows.
    const frozen = unzip(await buildXlsx({ sheets: [
        { name: 'A', columns: [{ header: 'x' }], rows: [[1]], freeze: 0 },
        { name: 'B', columns: [{ header: 'x' }], rows: [[1]], freeze: 5 },
    ] }));
    assert.doesNotMatch(frozen.get('xl/worksheets/sheet1.xml').xml, /<pane /);
    assert.match(frozen.get('xl/worksheets/sheet2.xml').xml, /<pane ySplit="5" topLeftCell="A6" /);
});

test('freezeCols: Emp Code / Name / Showroom stay on screen — columns frozen beside the rows, alone, or not at all', async () => {
    /* Owner 22-Oct-2026 (round 3): one sheet per head, many columns, so the three who-columns are frozen too.
       Written as Excel saves a frozen pane: xSplit / ySplit, the first free cell, and each pane's selection. */
    const parts = unzip(await buildXlsx({ sheets: [
        { name: 'Both', top: [['Possibility columns are worked out only while the month is running.']], columns: [{ header: 'Emp Code' }, { header: 'Name' }, { header: 'Showroom' }, { header: 'Diamond (₹)' }], rows: [['0012', 'Asha', 'QA1', 1358]], freezeCols: 3 },
        { name: 'Cols only', columns: [{ header: 'a' }, { header: 'b' }], rows: [[1, 2]], freeze: 0, freezeCols: 1 },
        { name: 'Rows only', columns: [{ header: 'a' }], rows: [[1]], freezeCols: 0 },
        { name: 'Bad', columns: [{ header: 'a' }], rows: [[1]], freezeCols: -2 },
        { name: 'Fraction', columns: [{ header: 'a' }], rows: [[1]], freezeCols: 1.5 },
    ] }));
    assertWellFormed(parts);
    const both = parts.get('xl/worksheets/sheet1.xml').xml;
    assert.match(both, /<sheetView workbookViewId="0" tabSelected="1"><pane xSplit="3" ySplit="2" topLeftCell="D3" activePane="bottomRight" state="frozen"\/>/);
    assert.match(both, /<selection pane="topRight" activeCell="D1" sqref="D1"\/><selection pane="bottomLeft" activeCell="A3" sqref="A3"\/><selection pane="bottomRight" activeCell="D3" sqref="D3"\/><\/sheetView>/);
    assert.equal((both.match(/<pane /g) || []).length, 1);
    assert.match(parts.get('xl/worksheets/sheet2.xml').xml,
        /<sheetView workbookViewId="0"><pane xSplit="1" topLeftCell="B1" activePane="topRight" state="frozen"\/><selection pane="topRight" activeCell="B1" sqref="B1"\/><\/sheetView>/);
    // No column freeze (0, a negative, a fraction): exactly the row freeze it always wrote.
    for (const index of [3, 4, 5]) {
        assert.match(parts.get(`xl/worksheets/sheet${index}.xml`).xml,
            /<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/><selection pane="bottomLeft" activeCell="A2" sqref="A2"\/><\/sheetView>/);
        assert.doesNotMatch(parts.get(`xl/worksheets/sheet${index}.xml`).xml, /xSplit/);
    }
    // The bytes of a sheet without freezeCols are what they were before the option.
    const plain = { name: 'P', columns: [{ header: 'x' }], rows: [[1]] };
    assert.deepEqual(await buildXlsx({ sheets: [plain] }), await buildXlsx({ sheets: [{ ...plain, freezeCols: 0 }] }));
    if (XLSX) assert.deepEqual(read(await buildXlsx({ sheets: [{ ...plain, freezeCols: 3 }] })).SheetNames, ['P']);
});

test('read back: sheet names and order, top rows, header, text, numbers and formats', { skip: NEEDS_SHEETJS }, async () => {
    const book = read(await buildXlsx(SAMPLE()));
    assert.deepEqual(book.SheetNames, ['Report info', 'Payout', 'Details']);
    const ws = book.Sheets.Payout;
    assert.equal(ws.A1.v, 'Every figure is worked out on today\'s values.');
    assert.equal(ws.A2.v, 'As of 22 Oct 2026');
    assert.deepEqual(['A3', 'B3', 'C3', 'D3', 'E3', 'F3'].map(ref => ws[ref].v),
        ['Emp Code', 'Name', 'Amount (₹)', 'Ach %', 'Count', 'Detail']);

    // Leading zeros stay text.
    assert.equal(ws.A4.t, 's');
    assert.equal(ws.A4.v, '0012');
    // Money: whole rupees #,##0, paise #,##0.00; pct 0.0##; number General.
    assert.deepEqual([ws.C4.t, ws.C4.v, ws.C4.z], ['n', 1358, '#,##0']);
    assert.deepEqual([ws.C5.t, ws.C5.v, ws.C5.z], ['n', 1629.5, '#,##0.00']);
    assert.deepEqual([ws.C7.v, ws.C7.z], [-450, '#,##0']);
    assert.deepEqual([ws.D4.t, ws.D4.v, ws.D4.z], ['n', 72.1, '0.0##']);
    assert.equal(ws.D5.w, '0.25', 'a 0.25% slab rate is never shown rounded to 0.3');
    assert.deepEqual([ws.E4.t, ws.E4.v, ws.E4.z], ['n', 3, 'General']);
    assert.deepEqual([ws.E5.t, ws.E5.v], ['n', 0], 'a real 0 is written');
    // A plain numeric string in a number column is the figure; other words stay words.
    assert.deepEqual([ws.E9.t, ws.E9.v], ['n', 17]);
    assert.deepEqual([ws.D9.t, ws.D9.v], ['s', '—']);
    // A cell's own type wins: { v: 12, type: 'text' } is words.
    assert.deepEqual([ws.F9.t, ws.F9.v], ['s', '12']);
    assert.deepEqual([ws.C9.t, ws.C9.v, ws.C9.z], ['n', 36071, '#,##0']);
});

test('read back: a string starting with "=" is text, never a formula', { skip: NEEDS_SHEETJS }, async () => {
    const bytes = await buildXlsx(SAMPLE());
    const ws = read(bytes).Sheets.Payout;
    assert.equal(ws.B5.t, 's');
    assert.equal(ws.B5.v, '=SUM(A1:A9)');
    assert.equal(ws.B5.f, undefined);
    assert.doesNotMatch(unzip(bytes).get('xl/worksheets/sheet2.xml').xml, /'=SUM/, 'no apostrophe added');
});

test('read back: ₹, —, →, · and emoji round-trip; control characters are dropped; escapes are safe', { skip: NEEDS_SHEETJS }, async () => {
    const lone = String.fromCharCode(0xd83d);
    const bytes = await buildXlsx({ sheets: [{
        name: 'Text',
        columns: [{ header: 'Words' }],
        rows: [
            ['Ravi 💎 ₹1,23,456 — slab → 3 · ok'],
            [`a${control(0)}b${control(1)}c${control(0x0b)}d${control(0x1f)}e`],
            [`tab${control(9)}kept`],
            [`x${lone}y${String.fromCharCode(0xdc00)}z${String.fromCharCode(0xfffe)}${String.fromCharCode(0xffff)}!`],
            ['a & <b> "q" \'s\''],
            ['_x0041_ stays as typed'],
            [`${control(1)}${control(2)}`],
            ['  padded  '],
            [`one\r\ntwo\rthree\nfour`],
        ],
    }] });
    const ws = read(bytes).Sheets.Text;
    assert.equal(ws.A2.v, 'Ravi 💎 ₹1,23,456 — slab → 3 · ok');
    assert.equal(ws.A3.v, 'abcde');
    assert.equal(ws.A4.v, `tab${control(9)}kept`);
    assert.equal(ws.A5.v, 'xyz!');
    assert.equal(ws.A6.v, 'a & <b> "q" \'s\'');
    assert.equal(ws.A7.v, '_x0041_ stays as typed');
    assert.equal(ws.A8, undefined, 'a cell of nothing but control characters is an empty cell');
    assert.equal(ws.A9.v, '  padded  ');
    assert.equal(ws.A10.v, 'one\ntwo\nthree\nfour');
    const xml = unzip(bytes).get('xl/worksheets/sheet1.xml').xml;
    assert.match(xml, /_x005F_x0041_ stays as typed/);
    assert.match(xml, /a &amp; &lt;b&gt; &quot;q&quot; &apos;s&apos;/);
});

test('empty cells are absent: null, undefined, \'\', NaN and ±Infinity write no <c>', { skip: NEEDS_SHEETJS }, async () => {
    const bytes = await buildXlsx(SAMPLE());
    const ws = read(bytes).Sheets.Payout;
    for (const ref of ['F5', 'A8', 'B8', 'C8', 'D8', 'E8', 'F8', 'E7', 'A6', 'B6']) assert.equal(ws[ref], undefined, `${ref} empty`);
    const xml = unzip(bytes).get('xl/worksheets/sheet2.xml').xml;
    assert.doesNotMatch(xml, /<row r="6">/, 'a blank row writes no <row>');
    assert.doesNotMatch(xml, /<row r="8">/, 'a row of empties writes no <row>');
    for (const ref of ['F5', 'A8', 'C8', 'E7']) assert.doesNotMatch(xml, new RegExp(`<c r="${ref}"`));
    assert.doesNotMatch(xml, /NaN|Infinity/);
});

test('30 columns: refs run through AD, the dimension too', { skip: NEEDS_SHEETJS }, async () => {
    const columns = Array.from({ length: 30 }, (_, index) => ({ header: `H${index + 1}` }));
    const rows = [Array.from({ length: 30 }, (_, index) => index + 1)];
    const bytes = await buildXlsx({ sheets: [{ name: 'Wide', columns, rows }] });
    const ws = read(bytes).Sheets.Wide;
    assert.equal(ws['!ref'], 'A1:AD2');
    assert.equal(ws.AD1.v, 'H30');
    assert.equal(ws.AD2.v, 30);
    assert.equal(ws.Z2.v, 26);
    assert.equal(ws.AA2.v, 27);
    assert.match(unzip(bytes).get('xl/worksheets/sheet1.xml').xml, /<col min="30" max="30" /);
});

test('sheet names are fixed: illegal characters, length, quotes, blanks, duplicates, History', { skip: NEEDS_SHEETJS }, async () => {
    const names = ['Payout', 'payout', 'PAYOUT', 'a/b:c*d?e[f]g\\h', 'A very long sheet name that goes past thirty-one',
        'A very long sheet name that goes past thirty-one', '\'Quoted\'', '   ', '', null, 'History', 'Tom & Jerry <x>', `tab${control(9)}name${control(1)}`];
    const bytes = await buildXlsx({ sheets: names.map(name => ({ name, columns: [{ header: 'x' }], rows: [[1]] })) });
    const got = read(bytes).SheetNames;
    assert.deepEqual(got, [
        'Payout', 'payout (2)', 'PAYOUT (3)', 'a b c d e f g h', 'A very long sheet name that goe',
        'A very long sheet name that (2)', 'Quoted', 'Sheet8', 'Sheet9', 'Sheet10', 'History (2)', 'Tom & Jerry <x>', 'tab name',
    ]);
    const seen = new Set();
    for (const name of got) {
        assert.ok(name.length >= 1 && name.length <= 31, `${name}: 1–31 characters`);
        assert.doesNotMatch(name, /[[\]:*?/\\]/);
        assert.doesNotMatch(name, /^'|'$/);
        assert.equal(seen.has(name.toLowerCase()), false, `${name}: unique ignoring case`);
        seen.add(name.toLowerCase());
    }
    assert.match(unzip(bytes).get('xl/workbook.xml').xml, /<sheet name="Tom &amp; Jerry &lt;x&gt;" sheetId="12" r:id="rId12"\/>/);
});

test('deflate and stored ZIPs both parse; the output is deterministic', { skip: NEEDS_SHEETJS }, async (t) => {
    const big = () => ({ sheets: [{
        name: 'Rows',
        columns: [{ header: 'Emp Code', type: 'text' }, { header: 'Amount (₹)', type: 'money' }],
        rows: Array.from({ length: 300 }, (_, index) => [String(index).padStart(4, '0'), index * 101.5]),
    }] });

    const deflated = await buildXlsx(big());
    const canDeflate = (() => {
        try { new globalThis.CompressionStream('deflate-raw'); return true; } catch { return false; }
    })();
    const methods = [...unzip(deflated).values()].map(part => part.method);
    if (canDeflate) assert.ok(methods.includes(8), 'large parts are deflated where CompressionStream has deflate-raw');
    else t.diagnostic('this runtime has no deflate-raw CompressionStream: deflate path not exercised');
    assert.equal(read(deflated).Sheets.Rows.B301.v, 299 * 101.5);
    assert.deepEqual(await buildXlsx(big()), deflated, 'same sheets → same bytes');

    const stored = await buildXlsx({ ...big(), compress: false });
    assert.ok([...unzip(stored).values()].every(part => part.method === 0), 'compress: false stores every part');
    assert.equal(read(stored).Sheets.Rows.A301.v, '0299');

    const original = globalThis.CompressionStream;
    try {
        globalThis.CompressionStream = undefined;
        const noStream = await buildXlsx(big());
        assert.ok([...unzip(noStream).values()].every(part => part.method === 0), 'no CompressionStream → stored');
        assert.deepEqual(noStream, stored);
        globalThis.CompressionStream = class { constructor() { throw new TypeError('Unsupported compression format: deflate-raw'); } };
        assert.deepEqual(await buildXlsx(big()), stored, 'a runtime without deflate-raw → stored');
    } finally {
        globalThis.CompressionStream = original;
    }
});

test('column widths: given widths kept, defaults from the longest cell, capped (wrap columns narrower)', async () => {
    const long = 'x'.repeat(200);
    const xml = unzip(await buildXlsx({ sheets: [{
        name: 'W',
        columns: [{ header: 'Given', width: 22.5 }, { header: 'Short' }, { header: 'Long' }, { header: 'Wrapped', wrap: true }, { header: 'Money', type: 'money' }],
        rows: [['a', 'b', long, long, 1234567.25]],
        top: [[long]],
    }] })).get('xl/worksheets/sheet1.xml').xml;
    assert.match(xml, /<col min="1" max="1" width="22.5" customWidth="1"\/>/, 'a top note does not widen its column');
    assert.match(xml, /<col min="2" max="2" width="8" customWidth="1"\/>/);
    assert.match(xml, /<col min="3" max="3" width="60" customWidth="1"\/>/);
    assert.match(xml, /<col min="4" max="4" width="48" customWidth="1"\/>/);
    assert.match(xml, /<col min="5" max="5" width="14" customWidth="1"\/>/, '1,234,567.25 is 12 characters + 2');
    assert.match(xml, /<c r="D3" s="3" t="inlineStr">/, 'the wrap column\'s cells use the wrap style');
});

test('bold cells and the header use the bold font', async () => {
    const parts = unzip(await buildXlsx(SAMPLE()));
    const xfs = [.../<cellXfs count="\d+">([\s\S]*?)<\/cellXfs>/.exec(parts.get('xl/styles.xml').xml)[1]
        .matchAll(/<xf ([^>]*?)\/?>/g)].map(match => match[1]);
    const fontOf = s => Number(/fontId="(\d+)"/.exec(xfs[s])[1]);
    const numFmtOf = s => Number(/numFmtId="(\d+)"/.exec(xfs[s])[1]);
    const xml = parts.get('xl/worksheets/sheet2.xml').xml;
    const styleOf = ref => Number(new RegExp(`<c r="${ref}" s="(\\d+)"`).exec(xml)[1]);
    assert.equal(fontOf(styleOf('A3')), 1, 'header bold');
    assert.equal(fontOf(styleOf('B9')), 1, '{ v, bold: true } text is bold');
    assert.equal(fontOf(styleOf('C9')), 1, 'a bold money figure is bold');
    assert.equal(numFmtOf(styleOf('C9')), 3, 'and keeps #,##0');
    assert.equal(fontOf(styleOf('B4')), 0, 'other cells are not bold');
});

test('text over 32,767 characters is cut and ends with …', { skip: NEEDS_SHEETJS }, async () => {
    const pairAtCut = `${'y'.repeat(32765)}💎zz`;          // the emoji's two halves sit on the cut
    const ws = read(await buildXlsx({ sheets: [{ name: 'Long', columns: [{ header: 'x' }], rows: [['y'.repeat(40000)], ['z'.repeat(32767)], [pairAtCut]] }] })).Sheets.Long;
    assert.equal(ws.A2.v.length, 32767);
    assert.ok(ws.A2.v.endsWith('y…'));
    assert.equal(ws.A3.v, 'z'.repeat(32767), 'exactly at the limit is kept whole');
    assert.equal(ws.A4.v, `${'y'.repeat(32765)}…`, 'an emoji is never split in half at the cut');
});

test('a workbook needs at least one sheet; a sheet with no columns has no header row', { skip: NEEDS_SHEETJS }, async () => {
    await assert.rejects(buildXlsx({ sheets: [] }), /at least one sheet/);
    await assert.rejects(buildXlsx({}), /at least one sheet/);
    const bytes = await buildXlsx({ sheets: [{ name: 'Note', rows: [['Worked out on live figures only: use View live on the page']] }] });
    const parts = unzip(bytes);
    assertWellFormed(parts);
    const xml = parts.get('xl/worksheets/sheet1.xml').xml;
    assert.doesNotMatch(xml, /<pane |<cols>/);
    assert.match(xml, /<dimension ref="A1"\/>/);
    assert.equal(read(bytes).Sheets.Note.A1.v, 'Worked out on live figures only: use View live on the page');
});

/* Added by the second check of the writer (22-Oct-2026). The texts, sheet
   names and numbers below were also written into workbooks opened in this
   laptop's real Excel 16 (its own hidden instance, read-only, normal load —
   the mode in which Excel refuses a file it would have to repair: a wrong
   element order, an unknown style, rows out of order and a bad <v> were all
   refused). Each opened with no repair and showed the words / figures these
   tests expect. */

test('text that looks like an _xHHHH_ code comes back as typed — either case of x — in cells, headers and sheet names', { skip: NEEDS_SHEETJS }, async () => {
    const words = ['_x0041_', '_X0041_', '_x0041_x0042_', '_X0041_x0042_', '__x0041__', '_x00e9_', 'A_x005F_B', '_x12_', '_X004_'];
    const bytes = await buildXlsx({ sheets: [
        { name: 'Words', columns: [{ header: '_X0041_ head' }], rows: words.map(word => [word]) },
        { name: '_X0041_', columns: [{ header: 'x' }], rows: [[1]] },
        { name: 'x_x0041_y', columns: [{ header: 'x' }], rows: [[1]] },
    ] });
    // SheetJS decodes _xHHHH_ with either case of x, so before the uppercase
    // form was escaped "_X0041_" came back from it as "A".
    const book = read(bytes);
    assert.deepEqual(book.SheetNames, ['Words', '_X0041_', 'x_x0041_y']);
    assert.equal(book.Sheets.Words.A1.v, '_X0041_ head');
    words.forEach((word, index) => assert.equal(book.Sheets.Words[`A${index + 2}`].v, word));
    // The lowercase forms are written byte for byte as Excel 16 saves them; the
    // uppercase form gets the same escape, and Excel 16 shows it as "_X0041_".
    const parts = unzip(bytes);
    const xml = parts.get('xl/worksheets/sheet1.xml').xml;
    for (const written of ['>_x005F_x0041_<', '>_x005F_X0041_<', '>_x005F_x0041_x005F_x0042_<', '>_x005F_X0041_x005F_x0042_<',
        '>__x005F_x0041__<', '>A_x005F_x005F_B<', '>_x12_<', '>_X004_<', '>_x005F_X0041_ head<']) {
        assert.ok(xml.includes(written), `written as ${written}`);
    }
    assert.match(parts.get('xl/workbook.xml').xml, /<sheet name="_x005F_X0041_" sheetId="2" r:id="rId2"\/><sheet name="x_x005F_x0041_y" sheetId="3" r:id="rId3"\/>/);
});

test('characters XML 1.0 allows are kept: DEL, NEL, BOM, line separator, U+10FFFF, no-break space', { skip: NEEDS_SHEETJS }, async () => {
    const kept = `del${control(0x7f)}nel${control(0x85)}bom${control(0xfeff)}ls${control(0x2028)}max${String.fromCodePoint(0x10ffff)}nbsp${control(0xa0)}end`;
    const bytes = await buildXlsx({ sheets: [{ name: 'Kept', columns: [{ header: 'x' }], rows: [[kept]] }] });
    assertWellFormed(unzip(bytes));
    assert.equal(read(bytes).Sheets.Kept.A2.v, kept);
});

test('numbers: negative, paise, 1e21, tiny, -0 and the largest double are written so Excel reads the same figure', { skip: NEEDS_SHEETJS }, async () => {
    const values = [-450, 1629.25, -0.5, 1e21, -1e21, 1e-7, -0, 0.1 + 0.2, 2 ** 53 + 2, 1.7976931348623157e308];
    const bytes = await buildXlsx({ sheets: [{
        name: 'N',
        columns: [{ header: 'General', type: 'number' }, { header: 'Money', type: 'money' }],
        rows: values.map(n => [n, n]),
    }] });
    const xml = unzip(bytes).get('xl/worksheets/sheet1.xml').xml;
    // The shortest text that reads back as the same double (Excel 16 opens every one of these; -0 is written 0).
    assert.deepEqual([...xml.matchAll(/<c r="A\d+" s="\d+"><v>([^<]*)<\/v><\/c>/g)].map(match => match[1]),
        ['-450', '1629.25', '-0.5', '1e+21', '-1e+21', '1e-7', '0', '0.30000000000000004', '9007199254740994', '1.7976931348623157e+308']);
    assert.doesNotMatch(xml, /<v>-0<\/v>/);
    const ws = read(bytes).Sheets.N;
    values.forEach((n, index) => {
        const cell = ws[`A${index + 2}`];
        assert.equal(cell.t, 'n');
        assert.ok(Object.is(cell.v, Object.is(n, -0) ? 0 : n), `${n} reads back as ${cell.v}`);
    });
    // Money: a whole figure (1e21 and -0 too) is #,##0, a figure with paise #,##0.00.
    assert.deepEqual(values.map((_, index) => ws[`B${index + 2}`].z),
        ['#,##0', '#,##0.00', '#,##0.00', '#,##0', '#,##0', '#,##0.00', '#,##0', '#,##0.00', '#,##0', '#,##0']);
});

test('workbook, rels and content types agree: sheet ids, r:ids, targets, overrides, docProps', async () => {
    const parts = unzip(await buildXlsx(SAMPLE()));
    const types = parts.get('[Content_Types].xml').xml;
    const overrides = new Map([...types.matchAll(/<Override PartName="\/([^"]+)" ContentType="([^"]+)"\/>/g)].map(match => [match[1], match[2]]));
    for (const name of parts.keys()) {
        if (name === '[Content_Types].xml' || name.endsWith('.rels')) continue;
        assert.ok(overrides.has(name), `${name} has a content-type override`);
    }
    for (const name of overrides.keys()) assert.ok(parts.has(name), `override ${name} names a part in the package`);
    assert.equal(overrides.get('xl/workbook.xml'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml');
    assert.equal(overrides.get('xl/styles.xml'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml');
    assert.equal(overrides.get('docProps/core.xml'), 'application/vnd.openxmlformats-package.core-properties+xml');
    assert.equal(overrides.get('docProps/app.xml'), 'application/vnd.openxmlformats-officedocument.extended-properties+xml');

    const root = parts.get('_rels/.rels').xml;
    assert.match(root, /relationships\/officeDocument" Target="xl\/workbook.xml"/);
    assert.match(root, /metadata\/core-properties" Target="docProps\/core.xml"/);
    assert.match(root, /relationships\/extended-properties" Target="docProps\/app.xml"/);
    assert.match(parts.get('docProps/core.xml').xml, /<dc:creator>Sunaar ERP<\/dc:creator>/);
    assert.match(parts.get('docProps/app.xml').xml, /<Application>Sunaar ERP<\/Application>/);

    const rels = new Map([...parts.get('xl/_rels/workbook.xml.rels').xml.matchAll(/<Relationship Id="([^"]+)" Type="[^"]+\/([a-zA-Z]+)" Target="([^"]+)"\/>/g)]
        .map(match => [match[1], { type: match[2], target: `xl/${match[3]}` }]));
    const sheets = [...parts.get('xl/workbook.xml').xml.matchAll(/<sheet name="[^"]*" sheetId="(\d+)" r:id="([^"]+)"\/>/g)];
    assert.deepEqual(sheets.map(match => Number(match[1])), [1, 2, 3], 'sheetIds 1..n, unique');
    for (const [, , rid] of sheets) {
        const rel = rels.get(rid);
        assert.equal(rel?.type, 'worksheet', `${rid} is a worksheet relationship`);
        assert.ok(parts.has(rel.target), `${rid} → ${rel.target} is in the package`);
        assert.equal(overrides.get(rel.target), 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml');
    }
    assert.deepEqual([...rels.values()].filter(rel => rel.type === 'styles').map(rel => rel.target), ['xl/styles.xml']);
    assert.equal(rels.size, sheets.length + 1, 'one relationship per sheet + styles, nothing dangling');
});

test('buildXlsx touches no DOM: it builds with document, window, Blob, FileReader and URL trapped', async () => {
    const trapped = ['document', 'window', 'self', 'Blob', 'FileReader', 'URL', 'location'];
    const saved = new Map();
    for (const name of trapped) {
        const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
        if (descriptor && !descriptor.configurable) continue;
        saved.set(name, descriptor);
        Object.defineProperty(globalThis, name, { configurable: true, get() { throw new Error(`buildXlsx touched ${name}`); } });
    }
    let bytes;
    try {
        bytes = await buildXlsx(SAMPLE());
    } finally {
        for (const [name, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else delete globalThis[name];
        }
    }
    assert.ok(saved.size >= 5, 'the DOM globals were trapped');
    assert.equal(unzip(bytes).size, 10);
});
