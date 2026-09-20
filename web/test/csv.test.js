import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAllPages, istTimestamp, toCsv, toReportCsv, toReportMeta } from '../src/utils/csv.js';

/* RFC 4180 reader for the assertions: quoted cells may hold commas, doubled
   quotes and line breaks, so a split on '\n' cannot count records. */
const parseCsv = (text) => {
    const records = [];
    let record = [];
    let cell = '';
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (quoted) {
            if (char === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
            else if (char === '"') quoted = false;
            else cell += char;
        } else if (char === '"') quoted = true;
        else if (char === ',') { record.push(cell); cell = ''; }
        else if (char === '\n') { record.push(cell); records.push(record); record = []; cell = ''; }
        else cell += char;
    }
    record.push(cell);
    records.push(record);
    return records;
};

const GENERATED = new Date('2026-09-18T08:33:22Z');

test('CSV neutralizes formula-like customer text and column labels', () => {
    for (const value of ['=1+1', '+SUM(A1)', '-1+2', '@SUM(A1)', '  =1+1', '\tformula', '\rformula', '\nformula']) {
        const csv = toCsv([{ value }], [{ key: 'value', label: '=heading' }]);
        assert.ok(csv.startsWith("'=heading\n"));
        assert.ok(csv.split('\n')[1].startsWith("'") || csv.split('\n')[1].startsWith('"\''));
    }
});

test('CSV preserves numerical amounts, IDs and RFC escaping', () => {
    assert.equal(toCsv([{ amount: -12.5, code: '00123', name: 'A, "B"' }], [
        { key: 'amount' }, { key: 'code' }, { key: 'name' },
    ]), 'amount,code,name\n-12.5,00123,"A, ""B"""');
});

/* SEC-18 — the guard used to prefix ANY string opening with '-', so the many
   callers that stringify a figure first (stockCsvNumber, the raw stock tag
   columns) exported returns, deltas and negative stock counts as text that no
   longer summed in the sheet. A numeric literal is a value, not a formula. */
test('CSV exports stringified numbers as numbers and still neutralizes formulas', () => {
    assert.equal(
        toCsv([{ a: '-12.5' }, { a: '=HYPERLINK(1)' }, { a: -3 }, { a: ' +1' }], [{ key: 'a' }]),
        "a\n-12.5\n'=HYPERLINK(1)\n-3\n' +1",
    );
    const cell = (value) => toCsv([{ v: value }], [{ key: 'v' }]).split('\n')[1];
    for (const value of ['-12.5', '-1', '-0', '0', '12', '-1234.5678']) {
        assert.equal(cell(value), value, `${value} must stay a number`);
    }
    /* Not numeric literals — a sign with an expression behind it, a bare sign,
       exponent notation and the formula leaders all stay quarantined. */
    for (const value of ['-1+2', '+1', '-', '-1e5', '=1', '@SUM(1)', ' -1+2']) {
        assert.equal(cell(value), `'${value}`, `${value} must stay neutralized`);
    }
});

test('IST timestamps are fixed-format India time and blank when unknown', () => {
    assert.equal(istTimestamp(GENERATED), '2026-09-18 14:03:22 IST');
    assert.equal(istTimestamp('2026-09-18T18:45:00Z', { seconds: false }), '2026-09-19 00:15 IST');
    for (const value of [null, undefined, '', 'not a date']) assert.equal(istTimestamp(value), '');
});

/* SEC-19 — every client export opens with '# key,value' metadata rows, then a
   blank line, then the table header. */
test('toReportCsv writes the metadata preamble, a blank line, then the table', () => {
    const csv = toReportCsv({
        report: 'Customer follow-up tasks',
        scope: 'Tasks within your access',
        filters: [['Task state', 'Active queue'], ['Showrooms', ['QA · Synthetic', 'QB']], ['Workflow', ''], ['Due from', null]],
        dateBasis: 'Due date and time, India time',
        generatedAt: GENERATED,
        asOf: '2026-09-18T08:00:00Z',
        coverage: '2 of 3 eligible showrooms',
        notes: [['Contact masking', 'Same as the screen']],
    }, [{ id: '7', name: 'Synthetic, Customer' }], [{ key: 'id', label: 'Task ID', text: true }, { key: 'name', label: 'Customer' }]);
    assert.deepEqual(csv.split('\n'), [
        '# Report,Customer follow-up tasks',
        '# Scope,Tasks within your access',
        '# Filter: Task state,Active queue',
        '# Filter: Showrooms,QA · Synthetic; QB',
        '# Date basis,"Due date and time, India time"',
        '# Timezone,Asia/Kolkata',
        '# Generated at,2026-09-18 14:03:22 IST',
        '# As of,2026-09-18 13:30:00 IST',
        '# Coverage,2 of 3 eligible showrooms',
        '# Contact masking,Same as the screen',
        '# Rows,1',
        '',
        'Task ID,Customer',
        '"=""7""","Synthetic, Customer"',
    ]);
});

test('an export without filters says so, and missing coverage is named, never blank', () => {
    const meta = toReportMeta({ report: 'Celebrations', generatedAt: GENERATED });
    assert.match(meta, /^# Report,Celebrations$/m);
    assert.match(meta, /^# Filters,None$/m);
    assert.match(meta, /^# Coverage,Not reported for this export$/m);
    assert.doesNotMatch(meta, /^# Rows,/m, 'the row count belongs to a table');
    assert.doesNotMatch(meta, /^# As of,/m, 'no as-of line without an as-of time');
});

test('metadata keys and values pass the same formula guard as table cells', () => {
    const meta = toReportMeta({ report: '=HYPERLINK("x")', filters: [['Search', '=cmd|calc'], ['@label', '+1']], generatedAt: GENERATED });
    const records = parseCsv(meta);
    assert.deepEqual(records[0], ['# Report', '\'=HYPERLINK("x")']);
    assert.deepEqual(records[1], ['# Filter: Search', "'=cmd|calc"]);
    assert.deepEqual(records[2], ['# Filter: @label', "'+1"]);
});

/* SEC-19 — a spreadsheet reads '0012' as 12. A text column keeps such values
   as the text literal ="0012"; anything that is not number-like stays under
   the ordinary formula guard. */
test('text columns keep number-like identifiers as text and still neutralise formulas', () => {
    const cell = (value) => parseCsv(toCsv([{ v: value }], [{ key: 'v', text: true }]))[1][0];
    for (const value of ['0012', '00123', '9876543210', '919876543210', '+91 98765 43210', '12-05', '1/2', '(12)', '12%', '1,234', '12:30', '1E5', '-7']) {
        assert.equal(cell(value), `="${value}"`, `${value} must stay text`);
    }
    assert.equal(cell(12), '="12"', 'a numeric identifier is text too');
    assert.equal(toCsv([{ v: '0012' }], [{ key: 'v', text: true }]).split('\n')[1], '"=""0012"""');
    for (const value of ['A-12', 'QA1', '2026-27/QA1/000123', 'source-16']) assert.equal(cell(value), value);
    for (const value of ['=cmd', '+SUM(A1)', '@x', '-1+2x', '\t=1']) {
        assert.equal(cell(value), `'${value}`, `${value} must stay neutralised`);
    }
    assert.equal(cell(null), '');
    assert.equal(cell(undefined), '');
    assert.equal(cell(''), '');
    const long = '1'.repeat(256);
    assert.equal(cell(long), long, 'beyond the 255-character formula limit the raw value is written');
    /* Non-text columns are unchanged: IDs there stay raw, as before. */
    assert.equal(toCsv([{ v: '0012' }], [{ key: 'v' }]).split('\n')[1], '0012');
});

/* CRM-25 — a full filtered export walks every page: with 3 mocked pages the
   CSV carries exactly `total` rows under the metadata header. */
test('a 3-page export writes every row under the metadata header', async () => {
    const total = 35;
    const all = Array.from({ length: total }, (_, index) => ({
        id: String(index + 1),
        customer_code: index === 0 ? '0012' : String(1000 + index).padStart(6, '0'),
        name: `Synthetic Customer ${index + 1}`,
        remark: index === 1 ? "=cmd|' /C calc'!A0" : index === 2 ? 'Line one\nline two, "quoted"' : 'Will visit',
    }));
    const calls = [];
    const fetchPage = async ({ page, perPage, ...filters }) => {
        calls.push({ page, perPage, filters });
        const size = 15;
        return { rows: all.slice((page - 1) * size, page * size), total, page, pages: Math.ceil(total / size), perPage: size };
    };
    const result = await fetchAllPages(fetchPage, { state: 'active', branchIds: '7' }, { perPage: 15 });
    assert.deepEqual(calls.map((call) => call.page), [1, 2, 3]);
    assert.ok(calls.every((call) => call.filters.state === 'active' && call.filters.branchIds === '7'), 'every page uses the applied filters');
    const csv = toReportCsv({
        report: 'Customer follow-up tasks', filters: [['Task state', 'Active queue']], generatedAt: GENERATED,
    }, result.rows, [
        { key: 'id', label: 'Task ID', text: true },
        { key: 'customer_code', label: 'Customer code', text: true },
        { key: 'name', label: 'Customer' },
        { key: 'remark', label: 'Remark' },
    ]);
    const records = parseCsv(csv);
    const blank = records.findIndex((record) => record.length === 1 && record[0] === '');
    assert.ok(blank > 0, 'a blank line ends the metadata');
    const meta = records.slice(0, blank);
    assert.ok(meta.every((record) => record[0].startsWith('# ')), 'every preamble row is a # key,value row');
    assert.deepEqual(meta.find((record) => record[0] === '# Rows'), ['# Rows', String(total)]);
    assert.deepEqual(meta.find((record) => record[0] === '# Timezone'), ['# Timezone', 'Asia/Kolkata']);
    assert.deepEqual(records[blank + 1], ['Task ID', 'Customer code', 'Customer', 'Remark']);
    const body = records.slice(blank + 2);
    assert.equal(body.length, total, 'CSV rows equal the reported total');
    assert.ok(body.every((record) => record.length === 4), 'every row keeps its four cells');
    assert.equal(body[0][1], '="0012"', "'0012' stays text");
    assert.equal(body[1][3], "'=cmd|' /C calc'!A0", "'=cmd' is neutralised");
    assert.equal(body[2][3], 'Line one\nline two, "quoted"');
    assert.deepEqual(body.map((record) => record[0]), all.map((row) => `="${row.id}"`));
});
