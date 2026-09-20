/* U141 (SEC-19): the client CSVs of the sales audit, the RSO / showroom
 * 13-month trend and the sales category sections open with the report
 * preamble, name every unfiltered dimension, and write identifiers as text
 * so a spreadsheet keeps 0012 as 0012. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { toReportCsv } from '../src/utils/csv.js';
import { AUDIT_EXPORT_COLUMNS, auditExportMeta } from '../src/pages/sales/salesAuditModel.js';
import { RSO_TREND_COLUMNS, rsoTrendExportMeta, rsoTrendExportRows } from '../src/pages/sales/rsoDetailModel.js';
import { CATEGORY_SCOPE_COLUMNS, categoryExportMeta, sourceExportColumns } from '../src/pages/sales/salesCategoryModel.js';

const lines = (csv) => csv.split('\n');
const textKeys = (columns) => columns.filter((column) => column.text === true).map((column) => column.key).sort();

test('the audit CSV names every filter and writes its identifiers as text', () => {
    assert.deepEqual(textKeys(AUDIT_EXPORT_COLUMNS), ['branch_code', 'first_old_rso', 'group_id', 'invno', 'last_new_rso', 'latest_change_id',
        'latest_review_id', 'source_code', 'source_row_id', 'tagid', 'through_change_id', 'unique_bill_id'].sort());
    const meta = auditExportMeta({ from: '2026-09-01', to: '2026-09-14', branchCodes: [], status: 'all', q: '' });
    const csv = lines(toReportCsv(meta, [{ invno: '0012', tagid: 'T1', source_qty: -1 }], AUDIT_EXPORT_COLUMNS));
    assert.equal(csv[0], '# Report,RSO attribution audit');
    assert.ok(csv.includes('# Filter: Showrooms,All historical showrooms'), 'an unfiltered showroom list is named');
    assert.ok(csv.includes('# Filter: Status,All audit items'));
    assert.ok(csv.includes('# Filter: Search,None'));
    assert.ok(csv.includes('# Rows,1'));
    const row = csv.at(-1).split(',');
    assert.equal(row[AUDIT_EXPORT_COLUMNS.findIndex((column) => column.key === 'invno')], '"=""0012"""', 'the invoice keeps its leading zeros');
    assert.equal(row[AUDIT_EXPORT_COLUMNS.findIndex((column) => column.key === 'source_qty')], '-1', 'a signed quantity stays a number');
});

test('the 13-month trend CSV states its subject, showrooms, category and completeness; the RSO and showroom list are text', () => {
    assert.deepEqual(textKeys(RSO_TREND_COLUMNS), ['rso', 'selectedShowrooms']);
    const report = { emp_code: '0042', name: 'Fixture RSO', branches: [{ code: 'BB' }, { code: 'AA' }],
        trendRange: { from: '2025-09-01', to: '2026-09-30' }, metadata: { completeness: 'unverified' },
        trend: [{ month: '2026-09', coverage: true, sourceLines: 3, bills: 2, value: 100.5, byCategory: [] },
            { month: '2026-08', coverage: false, sourceLines: null, bills: null, value: null, byCategory: [] }] };
    const filters = { from: '2026-09-01', to: '2026-09-14', cat: '' };
    const csv = lines(toReportCsv(rsoTrendExportMeta(report, filters, { subject: '0042 Fixture RSO' }),
        rsoTrendExportRows(report, filters), RSO_TREND_COLUMNS));
    assert.equal(csv[0], '# Report,RSO 13-month sales trend · 0042 Fixture RSO');
    assert.ok(csv.includes('# Filter: Showrooms,"AA, BB"'));
    assert.ok(csv.includes('# Filter: Category,All categories'));
    assert.ok(csv.some((line) => /^# Coverage,"?Synchronization completeness: unverified/.test(line)));
    assert.ok(csv.includes('# Rows,2'));
    assert.match(csv.at(-1), /,No data,,,,/, 'a month with no records is blank, never 0');
});

test('the category CSV names the section and search; source identifier columns are text', () => {
    assert.deepEqual(textKeys(CATEGORY_SCOPE_COLUMNS), ['selectedShowrooms']);
    const meta = categoryExportMeta({ from: '2026-09-01', to: '2026-09-14', branchCodes: [] }, 'gold-plain',
        { trendRange: { from: '2025-09-01', to: '2026-09-30' }, metadata: {} }, { section: 'Vendors', search: '  ' });
    const csv = lines(toReportCsv(meta, [], [{ key: 'name', label: 'Vendor' }]));
    assert.equal(csv[0], '# Report,Sales · gold-plain · Vendors');
    assert.ok(csv.includes('# Filter: Showrooms,All authorized showrooms'));
    assert.ok(csv.includes('# Filter: Search,None'));
    assert.ok(csv.some((line) => line.startsWith('# Coverage,') && line.includes('unverified')), 'missing completeness reads unverified');
    assert.deepEqual(textKeys(sourceExportColumns({ source_row_id: 1, invno: 2, tagid: 3, Mobile_No: 4, BRANCH_CODE: 5, value: 6, name: 7, Notice: 8 })),
        ['BRANCH_CODE', 'Mobile_No', 'invno', 'source_row_id', 'tagid'].sort());
});
