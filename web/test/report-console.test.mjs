import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReportParameters, reportParameterError, validateReportResponse, reportCell, reportCellText, reportExactValue, reportCsvColumns, reportCsvMeta } from '../src/utils/reportConsole.js';
import { toCsv, toReportCsv } from '../src/utils/csv.js';

test('report parameters reject malformed dates, partial optional periods, coercive counts and unavailable routing', () => {
    const report = { needsDates: true }, values = { fromDate: '2026-09-02', toDate: '2026-09-01' };
    assert.equal(reportParameterError(report, values).field, 'fromDate');
    assert.equal(reportParameterError(report, { ...values, fromDate: '2026-02-30' }).field, 'fromDate');
    assert.equal(reportParameterError(report, { fromDate: '0000-01-01', toDate: '0000-01-02' }).field, 'fromDate');
    assert.equal(reportParameterError({ ...report, datesOptional: true }, { fromDate: '', toDate: '' }), null);
    assert.equal(reportParameterError({ ...report, datesOptional: true }, { fromDate: '', toDate: '2026-09-01' }).field, 'fromDate');
    for (const value of ['1.5', '2x', '', '0']) assert.ok(reportParameterError({ needsPrematuredInstNo: true }, { prematuredInstNo: value }));
    assert.ok(reportParameterError({ needsBoid: true }, { boid: '2' }, [{ boid: 2, status: 'mapping_ambiguous' }]));
});

test('exact source values, dotted columns, unknowns, zero and leading IDs survive export', () => {
    const data = validateReportResponse({ rows: [{ ID: '0000123', 'source.amount': '9007199254740993.17', missing: null }, { ID: '=DANGER()', zero: 0 }], columns: ['ID'], rowCount: 2 });
    assert.deepEqual(data.columns, ['ID', 'source.amount', 'missing', 'zero']);
    const csv = toCsv(data.rows, reportCsvColumns(data.columns));
    /* SEC-19 (U141): ID is an identifier column, so it is written as a text
       literal that keeps its leading zeros; the amount stays exact. */
    assert.match(csv, /"=""0000123""",9007199254740993\.17,,/);
    assert.match(csv, /'=DANGER\(\),,,0/);
    assert.equal(reportCellText(1234567.891), '1.23M');
    assert.equal(reportExactValue(1234.5678), '1,234.5678');
    assert.equal(reportCellText(null), 'No data');
    assert.equal(reportCellText(0), '0');
    assert.throws(() => validateReportResponse({ rows: [], columns: [], rowCount: 2 }));
});

test('identifier-looking source columns are text columns; amounts and notes are not (U141)', () => {
    const flags = Object.fromEntries(reportCsvColumns(['ID', 'BRANCH_CODE', 'bill.no', 'Mobile', 'customer phone', 'InvNo', 'source.amount', 'note', 'Notice', 'video', 'Kind'])
        .map(column => [column.key, column.text === true]));
    assert.deepEqual(flags, { ID: true, BRANCH_CODE: true, 'bill.no': true, Mobile: true, 'customer phone': true, InvNo: true,
        'source.amount': false, note: false, Notice: false, video: false, Kind: false });
});

test('the report CSV opens with the SEC-19 preamble: report, period, showroom, source, coverage and rows (U141)', () => {
    const result = { name: 'Payment collection', parameters: { fromDate: '2026-09-01', toDate: '2026-09-14', boid: '', prematuredInstNo: '' },
        source: 'mssql-live', cached: true, cacheAgeMs: 12000, receivedAt: '2026-09-14T06:30:00.000Z', columns: ['ID'], rows: [{ ID: '007' }, { ID: '=X()' }] };
    const csv = toReportCsv(reportCsvMeta(result), result.rows, reportCsvColumns(result.columns));
    const lines = csv.split('\n');
    assert.equal(lines[0], '# Report,Payment collection');
    assert.ok(lines.includes('# Filter: Period,2026-09-01 → 2026-09-14'));
    assert.ok(lines.includes('# Filter: Showroom source ID,All showrooms the source returns'), 'an unrequested showroom is named');
    assert.ok(lines.some(line => /^# Generated at,\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} IST$/.test(line)));
    assert.ok(lines.includes('# As of,2026-09-14 12:00:00 IST'));
    assert.ok(lines.includes('# Source,"Head-office source · cached, 12s old"'), 'a value with a comma is quoted');
    assert.ok(lines.includes('# Coverage,Source reporting window and full showroom coverage are not independently confirmed.'));
    assert.ok(lines.includes('# Rows,2'));
    const blank = lines.indexOf('');
    assert.deepEqual(lines.slice(blank + 1), ['ID', '"=""007"""', "'=X()"]);
});

test('unsupported bookmarked parameters cannot describe a range or showroom never sent to the source', () => {
    const bookmarked = { fromDate: '2026-01-01', toDate: '2026-02-01', boid: '2', prematuredInstNo: '6' };
    assert.deepEqual(normalizeReportParameters({}, bookmarked), { fromDate: '', toDate: '', boid: '', prematuredInstNo: '' });
    assert.deepEqual(normalizeReportParameters({ needsDates: true }, bookmarked), { ...bookmarked, boid: '', prematuredInstNo: '' });
    assert.deepEqual(normalizeReportParameters({ needsBoid: true }, bookmarked), { fromDate: '', toDate: '', boid: '2', prematuredInstNo: '' });
});

/* RPT-02 (restored 25-Sep-2026): a record card shows compact numbers (123.46K),
   so the exact source value must stay reachable - on hover and, on a phone, in
   the opened record. It is offered only when the display changed the value. */
test('a compacted or rounded number carries its exact source value; anything shown as-is does not repeat itself', () => {
    assert.deepEqual(reportCell(123456.78), { text: '123.46K', exact: '1,23,456.78' });
    assert.deepEqual(reportCell(-2500000), { text: '-2.5M', exact: '-25,00,000' });
    assert.deepEqual(reportCell(1234.5678), { text: '1,234.57', exact: '1,234.5678' });
    for (const value of [1234, 0, -7, 'QA note', '9007199254740993.17', '0000123', null, '']) {
        assert.equal(reportCell(value).exact, null, `${JSON.stringify(value)} is shown as it is`);
    }
    assert.equal(reportCell(null).text, 'No data', 'a missing value is never 0');
    assert.equal(reportCell(0).text, '0', 'a real zero stays 0');
});
