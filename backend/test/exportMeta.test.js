/* W7-04 / SEC-19: every server XLSX export opens with a 'Report info' sheet.
 *
 * Pure tests for utils/exportMeta.js, then an XLSX readback of each writer
 * this package owns: the showroom-range and Vendor Turn workbooks, the
 * advance-orders export, the vendor fulfilment register, the vendor list,
 * the training report and the daily-ledger export (whose coverage lines are
 * measured against the active roster, U096). Every writer runs
 * against a synthetic pool (no database); each readback asserts the first
 * sheet is 'Report info', that it carries Generated (IST) and the applied
 * showroom filter, and that a leading-zero code such as '0012' survives as
 * text.
 *
 * The last test runs the new as-of SQL (Vendor Turn freshness, advance-order
 * sync time) on real PostgreSQL. It runs only with EXPORT_META_TEST_URL naming
 * a newly created, empty loopback database sunaar_export_meta_test_*, with
 * DB_* pointing at the same database; otherwise it skips.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import {
    REPORT_INFO_SHEET,
    appendReportInfoSheet,
    exportId,
    exportNumericId,
    exportText,
    formatIstDateTime,
    formatIstIso,
    reportInfoRows,
    salesScopeLabel,
} from '../src/utils/exportMeta.js';
import { showroomsByRangeExportXlsx, vendorTurnExportXlsx } from '../src/services/salesInsights.service.js';
import { exportOrdersXlsx } from '../src/services/advanceOrdersQuery.service.js';
import { exportVendorFulfilmentsXlsx } from '../src/services/fulfilment.service.js';
import { exportVendorsXlsx } from '../src/services/vendor.service.js';
import { buildTrainingReportWorkbook } from '../src/services/training.service.js';
import { exportLedgerXlsx } from '../src/controllers/ledger.controller.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* Resolved before any test is registered: the guard queries the application
   pool, which the synthetic tests below temporarily replace. */
const disposable = await requireDisposableUrl('EXPORT_META_TEST_URL', /^sunaar_export_meta_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => {
    await disposable.close();
    await pool.end().catch(() => {});
});

const GENERATED_AT = new Date('2026-09-14T06:30:15.000Z');   // 14-Sep-2026 12:00:15 IST
const IST_STAMP = /^\d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2}:\d{2} IST$/;

/* â”€â”€â”€ helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

/** Read a workbook buffer and return its Report info as a Map, after the
 *  checks every export shares: first sheet, header, text-only cells, IST. */
const readInfo = (buffer) => {
    const book = XLSX.read(buffer, { type: 'buffer' });
    assert.equal(book.SheetNames[0], REPORT_INFO_SHEET, 'Report info is the first sheet');
    assert.equal(book.SheetNames.filter((name) => name === REPORT_INFO_SHEET).length, 1, 'exactly one Report info sheet');
    const sheet = book.Sheets[REPORT_INFO_SHEET];
    for (const [ref, cell] of Object.entries(sheet)) {
        if (!ref.startsWith('!')) assert.equal(cell.t, 's', `Report info cell ${ref} is a text cell`);
    }
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true });
    assert.deepEqual(rows[0], ['Field', 'Value']);
    const labels = rows.slice(1).map((row) => row[0]);
    assert.equal(new Set(labels).size, labels.length, 'every Report info label is unique');
    const info = new Map(rows.slice(1));
    assert.match(info.get('Generated (IST)'), IST_STAMP);
    assert.ok(Number.isFinite(Date.parse(info.get('Generated (ISO 8601)'))), 'the ISO stamp parses');
    assert.match(info.get('Generated (ISO 8601)'), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30$/);
    assert.equal(info.get('Timezone'), 'Asia/Kolkata (IST)');
    for (const key of ['Report', 'Access scope', 'Date basis', 'Coverage']) {
        assert.ok(info.get(key), `Report info has ${key}`);
    }
    assert.ok(labels.some((label) => /^Filter: Showroom/.test(label)), 'the showroom filter is stated');
    for (const value of info.values()) assert.notEqual(String(value).trim(), '', 'no blank metadata value');
    return { book, info, rows };
};

const cellOf = (sheet, header, rowIndex = 1) => {
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true });
    const column = rows[0].indexOf(header);
    assert.ok(column >= 0, `column ${header} exists`);
    return sheet[XLSX.utils.encode_cell({ r: rowIndex, c: column })];
};

/** Run `work` with pool.query replaced, and pool.connect routed to it with
 *  transaction statements answered, as a reporting snapshot needs. */
const withPool = async (handler, work) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        return handler(sql, params);
    };
    pool.connect = async () => ({
        query: (sql, params = []) => (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) ? { rows: [] } : pool.query(sql, params)),
        release() {},
    });
    try {
        return await work(calls);
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
};

const responseHarness = () => {
    const state = { status: 200, body: null, headers: {}, ended: null };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return body; },
        setHeader(name, value) { state.headers[String(name).toLowerCase()] = value; return res; },
        end(buffer) { state.ended = buffer; return buffer; },
    };
    return { res, state };
};

/* â”€â”€â”€ utils/exportMeta.js â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('appendReportInfoSheet writes a first, text-only Report info sheet whatever the call order', () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['Code'], ['0012']]), 'Data');
    appendReportInfoSheet(workbook, {
        title: 'Synthetic report',
        generatedAt: GENERATED_AT,
        scopeLabel: 'Assigned showrooms',
        dateBasis: 'Sale date 2026-09-01 to 2026-09-13',
        asOf: [['Sales data as of', new Date('2026-09-13T12:30:00.000Z')], ['Stock snapshot date', null]],
        filters: [['Showroom', '0012'], ['Search', '=HYPERLINK("https://bad.example")'], ['Categories', ['Gold Plain', 'PJWS']],
            ['Minimum pieces', 0], ['Vendor', null], ['Showroom ID', 12]],
        coverage: ['Observed records only.', 'Completeness is not verified.'],
        details: [['Rows exported', 0]],
    });
    assert.deepEqual(workbook.SheetNames, [REPORT_INFO_SHEET, 'Data']);

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const { book, info } = readInfo(buffer);
    assert.deepEqual(book.SheetNames, [REPORT_INFO_SHEET, 'Data']);
    assert.equal(info.get('Report'), 'Synthetic report');
    assert.equal(info.get('Generated (IST)'), '14-Sep-2026 12:00:15 IST');
    assert.equal(info.get('Generated (ISO 8601)'), '2026-09-14T12:00:15+05:30');
    assert.equal(Date.parse(info.get('Generated (ISO 8601)')), GENERATED_AT.getTime(), 'exact to the second');
    assert.equal(info.get('Sales data as of'), '13-Sep-2026 18:00:00 IST');
    assert.equal(info.get('Stock snapshot date'), 'Not available', 'an unknown as-of is never a time or zero');
    assert.equal(info.get('Filter: Showroom'), '0012', 'a leading-zero code survives');
    assert.equal(book.Sheets.Data.A2.v, '0012');
    assert.equal(info.get('Filter: Search'), `'=HYPERLINK("https://bad.example")`, 'formula text is neutralised');
    assert.equal(info.get('Filter: Categories'), 'Gold Plain, PJWS');
    assert.equal(info.get('Filter: Minimum pieces'), '0', 'a recorded zero stays zero, as text');
    assert.equal(info.get('Filter: Vendor'), 'Not set', 'a missing filter is not set, never 0');
    assert.equal(info.get('Filter: Showroom ID'), '12', 'IDs are text');
    assert.equal(info.get('Coverage'), 'Observed records only. Completeness is not verified.', 'plain coverage sentences share one row');
    assert.equal(info.get('Rows exported'), '0');

    assert.throws(() => appendReportInfoSheet(workbook, { title: 'Again' }), /already has a 'Report info' sheet/);
});

test('reportInfoRows validates its inputs and never invents values', () => {
    assert.throws(() => reportInfoRows({}), /title is required/);
    assert.throws(() => reportInfoRows({ title: 'X', timezone: 'UTC' }), /Asia\/Kolkata only/);
    assert.throws(() => reportInfoRows({ title: 'X', generatedAt: 'not a date' }), /generatedAt must be a valid date/);
    assert.throws(() => reportInfoRows({ title: 'X', filters: ['bad'] }), /\[label, value\] pair/);
    assert.throws(() => reportInfoRows({ title: 'X', details: [['Report', 'duplicate']] }), /appears twice/);
    assert.throws(() => reportInfoRows({ title: 'X', coverage: ['text', ['Label', 'value']] }), /mixes plain values/);
    const rows = new Map(reportInfoRows({ title: 'X', generatedAt: GENERATED_AT, filters: { Showroom: 'All showrooms' } }).slice(1));
    assert.equal(rows.get('Access scope'), 'Not available');
    assert.equal(rows.get('Date basis'), 'Not available');
    assert.equal(rows.get('Data as of'), 'Not available');
    assert.equal(rows.get('Coverage'), 'Not available');
    assert.equal(rows.get('Filter: Showroom'), 'All showrooms');
});

test('cell helpers keep IDs as text and IST stamps exact', () => {
    assert.equal(exportId('0012'), '0012');
    assert.equal(exportId(12), '12');
    assert.equal(exportId(12345678901234567890n), '12345678901234567890');
    assert.equal(exportId(null), '');
    assert.equal(exportId(Number.NaN), '');
    assert.equal(exportId('-12'), "'-12", 'a leading minus is formula-escaped');
    assert.equal(exportText(' \t=2+2'), "' \t=2+2");
    assert.equal(exportText('\u00a0@SUM(1)'), "'\u00a0@SUM(1)");
    assert.equal(exportText('a\u0000b'), 'ab');
    assert.equal(formatIstDateTime('2026-09-13T19:05:00.000Z'), '14-Sep-2026 00:35:00 IST');
    assert.equal(formatIstDateTime(null), '');
    assert.equal(formatIstIso(GENERATED_AT), '2026-09-14T12:00:15+05:30');
    assert.equal(salesScopeLabel({ role: 'admin' }), 'All authorized showrooms');
    assert.equal(salesScopeLabel({ role: 'user', branch_ids: [1] }), 'Own sales in assigned showrooms');
    assert.equal(salesScopeLabel({ role: 'branch_manager', branch_ids: [1] }), 'Assigned showrooms');
});

test('exportNumericId writes a surrogate id as a number and falls back to text (owner decision U139)', () => {
    assert.equal(exportNumericId(12), 12, 'a number stays a number');
    assert.equal(exportNumericId('12'), 12, 'a numeric string (a pg bigint column) becomes a number');
    assert.equal(exportNumericId(' 10 '), 10, 'surrounding spaces are ignored');
    assert.equal(exportNumericId(12n), 12, 'a safe bigint becomes a number');
    assert.equal(exportNumericId(12345678901234567890n), '12345678901234567890', 'an unsafe bigint stays exact text');
    assert.equal(exportNumericId('12345678901234567890'), '12345678901234567890', 'an unsafe numeric string stays exact text');
    assert.equal(exportNumericId(null), '', 'blank stays blank');
    assert.equal(exportNumericId(undefined), '');
    assert.equal(exportNumericId(''), '');
    assert.equal(exportNumericId('0012'), '0012', 'a code keeps its leading zeros as text');
    assert.equal(exportNumericId('V-12'), 'V-12', 'a non-numeric value falls back to text');
    assert.equal(exportNumericId('=1+1'), "'=1+1", 'the text fallback is still formula-escaped');
    assert.equal(exportNumericId(Number.NaN), '', 'a non-finite number is blank, as exportId');
    assert.equal(exportNumericId(1.5), '1.5', 'a fraction is not an id: text, as exportId');

    /* Sorting is the point: number cells order 1, 2, 10. */
    const sheet = XLSX.utils.aoa_to_sheet([['ID'], ...['10', '2', '1'].map((id) => [exportNumericId(id)])]);
    const ids = XLSX.utils.sheet_to_json(sheet).map((row) => row.ID);
    assert.deepEqual(ids.map((id) => typeof id), ['number', 'number', 'number']);
    assert.deepEqual([...ids].sort((a, b) => a - b), [1, 2, 10]);
});

/* â”€â”€â”€ Sales: showroom-range workbook â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('showroom workbook: Report info first, one metadata sheet, applied showroom filter and IST time', async () => {
    const roster = [{ id: 12, code: '0012', name: 'Zero Twelve', active_since: '2020-01-01' }];
    const handler = (sql, params) => {
        if (/SELECT id, code, name, active_since/.test(sql)) {
            assert.match(sql, /FROM core\.v_active_branches WHERE is_active = TRUE/);
            return { rows: roster.filter((row) => params[0] == null || params[0].includes(row.id)) };
        }
        if (/SELECT \* FROM per_branch/.test(sql)) return { rows: [] };
        if (/FROM per_branch \/\* authorized network \*\//.test(sql)) {
            return { rows: [{ total: 1, total_value: null, total_bills: null, total_pieces: null, observed_showrooms: 0,
                eligible_showrooms: 1, missing_showrooms: 1, registered_showrooms: 0, not_open_showrooms: 0 }] };
        }
        if (/FROM per_branch/.test(sql)) {
            assert.match(sql, /_branch_id = ANY\(\$\d+::int\[\]\)/, 'the selected showroom narrows the rows');
            return { rows: [{ total: 0, total_value: null, total_bills: null, total_pieces: null, observed_showrooms: 0,
                eligible_showrooms: 0, missing_showrooms: 0, registered_showrooms: 0, not_open_showrooms: 0 }] };
        }
        throw new Error(`Unexpected SQL in showroom export test: ${sql}`);
    };
    const file = await withPool(handler, () => showroomsByRangeExportXlsx({
        user: { role: 'super_admin' }, from: '2026-09-01', to: '2026-09-13',
        branchCodes: ['0012'], q: 'unmatched', sortBy: 'bills_desc', generatedAt: GENERATED_AT,
    }));
    const { book, info } = readInfo(file.buffer);
    assert.deepEqual(book.SheetNames, [REPORT_INFO_SHEET, 'Headline', 'Overall', 'By Category', 'Summary']);
    assert.equal(info.get('Report'), 'Sales Overview â€” Showroom Performance');
    assert.equal(info.get('Generated (IST)'), '14-Sep-2026 12:00:15 IST');
    assert.equal(info.get('Generated (ISO 8601)'), '2026-09-14T12:00:15+05:30');
    assert.equal(info.get('Access scope'), 'All authorized showrooms');
    assert.equal(info.get('Sales data as of'), 'Sync time unavailable');
    assert.equal(info.get('Filter: Showroom'), '0012', 'the applied showroom filter keeps its leading zeros');
    assert.equal(info.get('Filter: From'), '2026-09-01');
    assert.equal(info.get('Filter: To'), '2026-09-13');
    assert.equal(info.get('Filter: Search'), 'unmatched');
    assert.equal(info.get('Filter: Sort'), 'Bills, high to low');
    assert.match(info.get('Date basis'), /^Sale date \(bill date\), 2026-09-01 to 2026-09-13 inclusive/);
    assert.match(info.get('Coverage'), /^Observed records only/);
    assert.match(info.get('Showroom coverage (authorized network)'), /^0 of 1 open showrooms have sales records; 1 open with no records/);

    const summary = new Map(XLSX.utils.sheet_to_json(book.Sheets.Summary, { header: 1 }).slice(1));
    for (const moved of ['Report', 'Timezone', 'Generated at', 'Generated at (ISO 8601)', 'Access scope', 'Sales data as of', 'Showroom filter', 'Coverage']) {
        assert.equal(summary.has(moved), false, `${moved} lives only on Report info`);
    }
    assert.equal(summary.get('Matching showrooms'), 0);
    assert.match(summary.get('Target columns'), /^Not included/);
});

/* â”€â”€â”€ Sales: Vendor Turn workbook â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const vendorTurnRow = {
    vendor: '0012 GOLD', received: 60, sold_lifetime: 40, sold_window: 5, in_stock: 20, value_lifetime: 1000,
    value_window: 100, stock_value: 500, avg_rotation_days: 30, avg_age_today: 45, pieces_normal: 20,
    pieces_monitor: 0, pieces_push: 0, pieces_clearance: 0, pieces_dead: 0, first_arrival: '2024-07-15',
    months_rel: 26, sell_through_pct: 66.7, turn_pct_per_month: 2.6, stuck_pct: 0, dead_stock_pct: 0, verdict: 'green',
};

const vendorTurnHandler = ({ freshnessFails = false } = {}) => (sql, params) => {
    if (/stock_snapshot_date/.test(sql)) {
        /* ROSTER scope contract: the caller's active showrooms only. */
        assert.match(sql, /FROM inventory\.stock_snapshots/);
        assert.match(sql, /JOIN core\.v_active_branches b/);
        assert.match(sql, /b\.is_active = TRUE/);
        assert.match(sql, /\$1::int\[\] IS NULL OR b\.id = ANY\(\$1::int\[\]\)/);
        assert.deepEqual(params, [[12]]);
        if (freshnessFails) throw new Error('synthetic freshness failure');
        return { rows: [{ stock_snapshot_date: '2026-09-13', sales_last_sync_at: '2026-09-13T12:30:00.000Z' }] };
    }
    if (/LIMIT \$\d+ OFFSET \$\d+/.test(sql)) return { rows: [vendorTurnRow] };
    if (/AS count_green/.test(sql)) return { rows: [{ vendor_count: 1 }] };
    throw new Error(`Unexpected SQL in Vendor Turn export test: ${sql}`);
};

test('Vendor Turn workbook: Report info first with filters, scope, stock and sales as-of', async () => {
    const user = { role: 'branch_manager', branch_ids: [12] };
    const file = await withPool(vendorTurnHandler(), () => vendorTurnExportXlsx({
        user, from: '2026-09-01', to: '2026-09-13', q: '0012', sortBy: 'rotation', minPieces: 50,
        verdicts: ['green', 'red'], mainCategories: ['pjws'], basis: 'weight', generatedAt: GENERATED_AT,
    }));
    const { book, info } = readInfo(file.buffer);
    assert.deepEqual(book.SheetNames, [REPORT_INFO_SHEET, 'Overall', 'Diamond Jewellery', 'Gold Plain', 'PJWS', 'Others']);
    assert.equal(info.get('Report'), 'Vendor Turn â€” Sell-through and Rotation');
    assert.equal(info.get('Generated (IST)'), '14-Sep-2026 12:00:15 IST');
    assert.equal(info.get('Access scope'), 'Assigned showrooms');
    assert.equal(info.get('Stock snapshot date'), '2026-09-13');
    assert.equal(info.get('Sales data as of'), '13-Sep-2026 18:00:00 IST');
    assert.match(info.get('Filter: Showroom'), /^All showrooms in the access scope/);
    assert.equal(info.get('Filter: From'), '2026-09-01');
    assert.equal(info.get('Filter: To'), '2026-09-13');
    assert.equal(info.get('Filter: Search'), '0012');
    assert.equal(info.get('Filter: Main categories (Overall sheet)'), 'Antique / PJWS');
    assert.equal(info.get('Filter: Verdicts'), 'Fast, Slow');
    assert.equal(info.get('Filter: Minimum pieces received'), '50');
    assert.equal(info.get('Filter: Sort'), 'Avg rotation days');
    assert.equal(info.get('Filter: Basis'), 'Weight');
    assert.equal(info.get('Vendors on Overall'), '1');
    assert.match(info.get('Coverage'), /^Vendors with at least 50 pieces received/);
    assert.equal(cellOf(book.Sheets.Overall, 'Vendor').v, '0012 GOLD');
});

test('Vendor Turn workbook still ships when freshness cannot be read, and says so', async () => {
    const originalError = console.error;
    console.error = () => {};
    try {
        const file = await withPool(vendorTurnHandler({ freshnessFails: true }), () => vendorTurnExportXlsx({
            user: { role: 'branch_manager', branch_ids: [12] }, from: '2026-09-01', to: '2026-09-13',
        }));
        const { info } = readInfo(file.buffer);
        assert.equal(info.get('Stock snapshot date'), 'Not available');
        assert.equal(info.get('Sales data as of'), 'Not available');
        assert.equal(info.get('Filter: Search'), 'None');
        assert.equal(info.get('Filter: Main categories (Overall sheet)'), 'All categories');
        assert.equal(info.get('Filter: Verdicts'), 'All verdicts');
    } finally {
        console.error = originalError;
    }
});

/* â”€â”€â”€ Advance orders â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const advanceRow = (overrides = {}) => ({
    branch_code: '0012', fy_year: 2026, order_no: '0012', order_date: '2026-09-02', delivery_date: null,
    customer_id: '0012', product_name: 'Ring', category: 'pjws', stage: 'pending_send', assigned_vendor: null,
    notification_status: null, send_due_at: '2026-09-03T04:00:00.000Z', is_delayed: true, total_order_wt: '5.5',
    weight_range: '5-6', size: '12', making_per: null, tag_id_no: '0012', src_vendor_name: 'Vendor',
    src_vendor_tag: '0012', qty: 1, goldrate: null, rate_freeze: null, rso_name: 'RSO', emp_code: '0012',
    image_status: 'none', status: 'open', synced_at: '2026-09-13T06:30:00.000Z', ...overrides,
});

const advanceHandler = (rows) => (sql) => {
    if (/FROM orders\.advance_order_detail d/.test(sql) && /d\.synced_at/.test(sql)) return { rows };
    if (/SELECT/i.test(sql) && /FROM orders\.advance_order_detail d/.test(sql)) {
        throw new Error(`Unexpected SQL in advance-orders export test: ${sql}`);
    }
    return { rows: [] };                                            // ensureSchema DDL
};

test('advance-orders export: Report info first, the applied showroom filter, scope and source as-of', async () => {
    const rso = { role: 'user', branch_ids: [12], emp_code: 'E0012' };
    const rows = [advanceRow(), advanceRow({ order_no: '0013', customer_id: 12, synced_at: '2026-09-13T07:45:10.000Z' })];
    const file = await withPool(advanceHandler(rows), async (calls) => {
        const result = await exportOrdersXlsx({
            user: rso, sourceStatus: 'open', branch: '0012', month: '2026-09', q: 'ring',
            queue: 'needs_send', attention: 'delayed', sortBy: 'date_asc', generatedAt: GENERATED_AT,
        });
        const exportCall = calls.find(({ sql }) => /d\.synced_at/.test(sql));
        assert.ok(exportCall.params.includes('0012'), 'the showroom filter reaches the query unchanged');
        return result;
    });
    const { book, info } = readInfo(file.buffer);
    assert.deepEqual(book.SheetNames, [REPORT_INFO_SHEET, 'Advance Orders']);
    assert.equal(info.get('Report'), 'Advance Orders');
    assert.equal(info.get('Generated (IST)'), '14-Sep-2026 12:00:15 IST');
    assert.equal(info.get('Access scope'), 'Own orders in assigned showrooms');
    assert.equal(info.get('Source data as of'), '13-Sep-2026 13:15:10 IST', 'the latest sync of the exported orders');
    assert.equal(info.get('Filter: Showroom'), '0012');
    assert.equal(info.get('Filter: Source status'), 'Open');
    assert.equal(info.get('Filter: Month (order date)'), '2026-09');
    assert.equal(info.get('Filter: Search'), 'ring');
    assert.equal(info.get('Filter: Queue'), 'Pending Send');
    assert.equal(info.get('Filter: Attention'), 'Send overdue (over 24 hours)');
    assert.equal(info.get('Filter: Sort'), 'Order date, oldest first');
    assert.equal(info.get('Orders exported'), '2');
    assert.match(info.get('Date basis'), /Month filter: orders booked in 2026-09/);
    assert.match(file.filename, /^advance-orders-pending-send-delayed-2026-09-14\.xlsx$/);

    const sheet = book.Sheets['Advance Orders'];
    for (const header of ['Showroom', 'Order No', 'Customer ID', 'Tag ID', 'Vendor Tag', 'RSO Emp']) {
        const cell = cellOf(sheet, header);
        assert.equal(cell.t, 's', `${header} is a text cell`);
        assert.equal(cell.v, '0012', `${header} keeps its leading zeros`);
    }
    assert.equal(cellOf(sheet, 'Customer ID', 2).t, 's', 'a numeric customer ID is written as text');
    assert.equal(cellOf(sheet, 'Customer ID', 2).v, '12');
    assert.equal(cellOf(sheet, 'Weight (g)').t, 'n', 'measures stay numeric');
});

test('advance-orders export with no rows reports no sync time instead of inventing one', async () => {
    const file = await withPool(advanceHandler([]), () => exportOrdersXlsx({ user: { role: 'admin' }, generatedAt: GENERATED_AT }));
    const { info } = readInfo(file.buffer);
    assert.equal(info.get('Source data as of'), 'No orders in this view, so no sync time');
    assert.equal(info.get('Access scope'), 'All showrooms');
    assert.equal(info.get('Filter: Showroom'), 'All showrooms in the access scope');
    assert.equal(info.get('Filter: Source status'), 'All (open and closed)');
    assert.equal(info.get('Filter: Month (order date)'), 'All months');
    assert.equal(info.get('Filter: Queue'), 'All queues');
    assert.equal(info.get('Filter: Attention'), 'None');
    assert.equal(info.get('Orders exported'), '0');
});

/* â”€â”€â”€ Vendor fulfilment register (vendor portal) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('vendor fulfilment export: vendor-safe Report info first with the status and showroom filter', async () => {
    const handler = (sql) => {
        if (/SELECT\s+f\.id,\s*f\.fy_year/i.test(sql)) {
            return { rows: [{ id: 81, fy_year: 2026, branch_code: '0012', order_id: 49, order_no: '0012', stage: 'dispatched',
                sent_at: '2026-07-22T20:30:00.000Z', confirmed_at: null, rejected_at: null, dispatched_at: null,
                inventory_remark: null, requested_category: null, product: 'Ring', order_date: '2026-07-20',
                delivery_date: null, total_order_wt: '8.125', weight_range: null, size: null, qty: 1,
                dest_branch_name: 'Zero Twelve', photo_count: 0 }] };
        }
        return { rows: [] };                                        // ensureSchema DDL
    };
    const file = await withPool(handler, () => exportVendorFulfilmentsXlsx({
        user: { role: 'vendor', sub: '7' }, status: 'history', generatedAt: GENERATED_AT,
    }));
    const { book, info, rows } = readInfo(file.buffer);
    assert.deepEqual(book.SheetNames, [REPORT_INFO_SHEET, 'Advance Orders']);
    assert.equal(info.get('Report'), 'Vendor Advance Orders');
    assert.equal(info.get('Generated (IST)'), '14-Sep-2026 12:00:15 IST');
    assert.equal(info.get('Access scope'), 'Advance orders assigned to your vendor account only');
    assert.equal(info.get('Filter: Status'), 'History (rejected or dispatched)');
    assert.equal(info.get('Filter: Showroom'), 'All showrooms on your assigned orders');
    assert.equal(info.get('Orders exported'), '1');
    assert.match(file.filename, /^vendor-advance-orders-history-2026-09-14\.xlsx$/);
    assert.doesNotMatch(rows.flat().join('|'), /sync|SP_|customer|rso|inventory/i, 'no internal detail reaches a vendor');
    assert.equal(cellOf(book.Sheets['Advance Orders'], 'Order No').v, '0012');
    assert.equal(cellOf(book.Sheets['Advance Orders'], 'Branch Code').v, '0012');
});

/* â”€â”€â”€ Vendor list â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('vendor list export: Report info first; Vendor ID is a number cell (U139), Mobile is text', async () => {
    const vendor = { id: 12, vendor_name: 'Zero Twelve Jewels', contact_person: 'Contact', email: 'vendor@example.test',
        mobile: '0012345678', is_active: false, main_categories: ['pjws'], last_login_at: null,
        created_at: new Date('2026-07-23T00:00:00.000Z'), updated_at: new Date('2026-07-23T12:34:56.000Z') };
    const file = await withPool(() => ({ rows: [vendor] }), async (calls) => {
        const result = await exportVendorsXlsx(
            { q: '=cmd', is_active: 'false', main_categories: 'pjws,gold-plain,pjws,not-a-category' },
            { generatedAt: GENERATED_AT },
        );
        assert.equal(calls.length, 1, 'the Report info needs no extra query');
        return result;
    });
    const { book, info } = readInfo(file.buffer);
    assert.deepEqual(book.SheetNames, [REPORT_INFO_SHEET, 'Vendor List']);
    assert.equal(info.get('Report'), 'Vendor List');
    assert.equal(info.get('Generated (IST)'), '14-Sep-2026 12:00:15 IST');
    assert.match(info.get('Filter: Showroom'), /^Not applicable/);
    assert.equal(info.get('Filter: Search'), "'=cmd", 'search text is formula-escaped');
    assert.equal(info.get('Filter: Status'), 'Inactive');
    assert.match(info.get('Filter: Main categories'), /PJWS/);
    assert.match(info.get('Filter: Main categories'), /Gold Plain/);
    assert.doesNotMatch(info.get('Filter: Main categories'), /not-a-category/);
    assert.equal(info.get('Vendors exported'), '1');
    assert.match(file.filename, /^vendor-list-2026-09-14\.xlsx$/);
    const sheet = book.Sheets['Vendor List'];
    assert.equal(cellOf(sheet, 'Vendor ID').t, 'n', 'Vendor ID is a number, so it sorts 1, 2, 10 (owner decision U139)');
    assert.equal(cellOf(sheet, 'Vendor ID').v, 12);
    assert.equal(cellOf(sheet, 'Mobile').t, 's');
    assert.equal(cellOf(sheet, 'Mobile').v, '0012345678', 'a phone keeps its leading zeros');
});

/* â”€â”€â”€ Training report â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('training report: Report info first with the session-snapshot showroom filter; Summary keeps the figures', () => {
    const branches = [{ id: 2, code: '0012', name: 'Andheri' }];
    const buffer = buildTrainingReportWorkbook({
        generatedAt: GENERATED_AT,
        filters: { from: '2026-07-01', to: '2026-07-20', resourceId: 5, branchId: 2, type: 'video', role: 'user', q: '0012' },
        summary: {
            kpis: { uniqueViewers: 1, sessions: 1, resourcesViewed: 1, totalActiveSeconds: 30 },
            byResource: [{ resourceId: 5, title: 'Demo', topic: 'CRM', resourceType: 'video', sessions: 1,
                uniqueViewers: 1, totalActiveSeconds: 30, averageActiveSeconds: 30 }],
            byUser: [{ userName: 'Test User', employeeCode: '0012', role: 'user', branchIds: [2], branches,
                sessions: 1, resourcesViewed: 1, totalActiveSeconds: 30 }],
        },
        sessions: [{ sessionId: 10, userName: 'Test User', employeeCode: '0012', role: 'user', branchIds: [2], branches,
            resourceId: 5, resourceTitle: 'Demo', topic: 'CRM', resourceType: 'video',
            startedAt: '2026-07-20T10:00:00+05:30', endedAt: '2026-07-20T10:00:45+05:30', elapsedSeconds: 45,
            activeSeconds: 30, lastPositionSeconds: 30, status: 'ended', endReason: 'ended' }],
    });
    const { book, info } = readInfo(buffer);
    assert.deepEqual(book.SheetNames, [REPORT_INFO_SHEET, 'Summary', 'Session Details']);
    assert.equal(info.get('Report'), 'Training Engagement Report');
    assert.equal(info.get('Generated (IST)'), '14-Sep-2026 12:00:15 IST');
    assert.equal(info.get('Access scope'), 'All staff training sessions (Super Admin and Admin only)');
    assert.equal(info.get('Date basis'), 'Session start time in IST, 2026-07-01 to 2026-07-20 inclusive.');
    assert.equal(info.get('Filter: Showroom (session snapshot)'), '0012 â€” Andheri (ID 2)');
    assert.equal(info.get('Filter: Resource'), 'Demo (ID 5)');
    assert.equal(info.get('Filter: Resource type'), 'video');
    assert.equal(info.get('Filter: Role'), 'user');
    assert.equal(info.get('Filter: User search'), '0012');
    assert.equal(info.get('Sessions exported'), '1');

    const summary = XLSX.utils.sheet_to_json(book.Sheets.Summary, { header: 1 });
    assert.ok(!summary.some((row) => row[0] === 'Period (IST)'), 'the period lives only on Report info');
    assert.ok(summary.some((row) => row[0] === 'Sessions' && row[1] === 1), 'Summary keeps the figures');
    const details = book.Sheets['Session Details'];
    assert.equal(cellOf(details, 'Session ID').t, 'n', 'the session ID is a number, so it sorts 1, 2, 10 (owner decision U139)');
    assert.equal(cellOf(details, 'Session ID').v, 10);
    assert.equal(cellOf(details, 'Employee Code').t, 's', 'an employee code stays text');
    assert.equal(cellOf(details, 'Employee Code').v, '0012');

    const unfiltered = readInfo(buildTrainingReportWorkbook({
        filters: { from: '2026-07-01', to: '2026-07-20', branchId: 9, resourceId: null },
        summary: { kpis: { uniqueViewers: 0, sessions: 0, resourcesViewed: 0, totalActiveSeconds: 0 }, byResource: [], byUser: [] },
        sessions: [],
    })).info;
    assert.equal(unfiltered.get('Filter: Showroom (session snapshot)'), 'Showroom ID 9', 'no snapshot: the bare ID, not a guess');
    assert.equal(unfiltered.get('Filter: Resource'), 'All resources');
    assert.equal(unfiltered.get('Filter: User search'), 'None');
});

test('training branch-name read is a schema-qualified, commented HISTORICAL lookup', () => {
    const source = fs.readFileSync(new URL('../src/services/training.service.js', import.meta.url), 'utf8');
    const lines = source.split(/\r?\n/);
    const reads = lines.map((line, index) => ({ line, index })).filter(({ line }) => /\bFROM\s+core\.branches\b/.test(line));
    assert.ok(reads.length >= 1);
    for (const { index } of reads) {
        assert.match(lines.slice(Math.max(0, index - 3), index).join('\n'), /HISTORICAL/, `line ${index + 1} says why it has no is_active filter`);
    }
    assert.doesNotMatch(source, /\bFROM\s+branches\b/, 'no unqualified branches read');
});

/* â”€â”€â”€ Daily ledger â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

/* The live roster the export's coverage lines are measured against (U096:
   rosterFor reads core.v_active_branches WHERE is_active = TRUE; the stub
   returns active rows only, as that filter would). N18 opened 15-Aug-2026,
   so it is expected on 13-Sep; 'LATE' opens after the date and is not. */
const LEDGER_ROSTER = [
    { id: 12, code: '0012', name: 'Zero Twelve', city: 'Delhi', active_since: '2020-01-01' },
    { id: 13, code: 'N18', name: 'Showroom N18', city: 'Noida', active_since: '2026-08-15' },
    { id: 15, code: 'LATE', name: 'Opens later', city: 'Delhi', active_since: '2026-12-01' },
];
const SUPER_ADMIN = { role: 'super_admin' };

/* Every read exportLedgerXlsx issues: the ledger slice, the movement
   events, the receipt-verification probe, the active roster and, for a
   filtered export only, the date's full built-showroom set. Anything else
   is a new read this stub must learn about, so it fails loudly. */
const ledgerHandler = (ledgerRows, { builtRows = [] } = {}) => (sql, params) => {
    if (/has_table_privilege/.test(sql)) return { rows: [{ available: false }], rowCount: 1 };
    if (/FROM\s+core\.v_active_branches/i.test(sql)) {
        assert.match(sql, /WHERE is_active = TRUE/, 'the coverage roster is active showrooms only');
        assert.equal(params[0], null, 'a Super Admin export reads the whole roster');
        return { rows: LEDGER_ROSTER, rowCount: LEDGER_ROSTER.length };
    }
    if (/FROM\s+analytics\.daily_stock_ledger\s+d\b/i.test(sql)) {
        assert.match(sql, /SELECT DISTINCT d\._branch_id/, 'built showrooms are read for the whole date, not the slice');
        assert.equal(params.length, 1, 'the built set takes the date alone, whatever the filters');
        return { rows: builtRows, rowCount: builtRows.length };
    }
    if (/FROM\s+analytics\.daily_stock_ledger\s+l\b/i.test(sql)) {
        assert.match(sql, /l\.computed_at/, 'the export reads the ledger computed-at time');
        return { rows: ledgerRows, rowCount: ledgerRows.length };
    }
    if (/FROM\s+analytics\.tag_movement_events\s+e/i.test(sql)) {
        return { rows: [{ _tag_id: '0012', event_type: 'arrival', from_branch_code: '', from_branch_name: '',
            to_branch_code: '0012', to_branch_name: 'Zero Twelve', main_category: 'pjws', net_weight: '2.5', carat: null,
            value: null, source: 'snapshot', confidence: 'high', detected_at: '2026-09-13T19:05:00.000Z' }], rowCount: 1 };
    }
    throw new Error(`Unexpected SQL in ledger export test: ${sql}`);
};

const rosterReads = (calls) => calls.filter(({ sql }) => /FROM\s+core\.v_active_branches/i.test(sql)).length;
const builtReads = (calls) => calls.filter(({ sql }) => /FROM\s+analytics\.daily_stock_ledger\s+d\b/i.test(sql)).length;

test('ledger export: Report info first with date, showroom and category filters and the computed-at time', async () => {
    invalidateRoster();   // rosterFor caches per scope; each test reads its roster through the stub
    const rows = [{ _branch_id: 12, branch_code: '0012', branch_name: 'Zero Twelve', main_category: 'pjws', open_pcs: 4,
        new_arrival_pcs: 1, close_pcs: 5, recon_status: 'OK', computed_at: '2026-09-13T19:05:00.000Z' }];
    const builtRows = [{ _branch_id: 12, branch_code: '0012', branch_name: 'Zero Twelve' }];
    const { state } = await withPool(ledgerHandler(rows, { builtRows }), async (calls) => {
        const harness = responseHarness();
        await exportLedgerXlsx({ user: SUPER_ADMIN, query: { date: '2026-09-13', branchId: '12', mainCategory: 'pjws' } }, harness.res);
        assert.equal(rosterReads(calls), 1, 'coverage reads the active roster once');
        assert.equal(builtReads(calls), 1, 'a filtered export reads the date\'s built showrooms separately');
        return harness;
    });
    assert.equal(state.status, 200, `the export succeeded: ${JSON.stringify(state.body)}`);
    assert.ok(Buffer.isBuffer(state.ended), 'the workbook was sent');
    const { book, info } = readInfo(state.ended);
    assert.deepEqual(book.SheetNames, [REPORT_INFO_SHEET, 'Overall', 'Gold-Plain', 'Diamond-Jewellery', 'PJWS', 'Others',
        'Movement Events', 'Anomalies']);
    assert.equal(info.get('Report'), 'Daily Stock Movement Ledger');
    assert.equal(info.get('Access scope'), 'All showrooms (Super Admin only)');
    assert.equal(info.get('Ledger computed at'), '14-Sep-2026 00:35:00 IST');
    assert.equal(info.get('Filter: Date'), '2026-09-13');
    assert.equal(info.get('Filter: Showroom'), '0012 â€” Zero Twelve (ID 12)');
    assert.equal(info.get('Filter: Main category'), 'Antique / PJWS');
    assert.match(info.get('Receipt verification'), /^Unavailable: .*blank, not zero/);
    assert.match(info.get('Coverage'), /^1 showrooms have ledger rows for 2026-09-13/);
    assert.match(info.get('Coverage'), /Built for 1 of 1 expected showrooms \(the selected showroom\): Expected: active showrooms/,
        'coverage is narrowed to the selected showroom');
    assert.equal(info.get('Missing showrooms'), 'None: every expected showroom has ledger rows for 2026-09-13.');
    assert.equal(info.get('Ledger rows'), '1');
    assert.equal(info.get('Movement events'), '1');
    assert.match(state.headers['content-disposition'], /stock-ledger-2026-09-13-branch-12-pjws\.xlsx/);
    const tag = cellOf(book.Sheets['Movement Events'], 'Tag ID');
    assert.equal(tag.t, 's');
    assert.equal(tag.v, '0012', 'a tag ID keeps its leading zeros');
});

test('ledger export without rows says the showroom and computed time are unknown, and names a defaulted date', async () => {
    invalidateRoster();
    const { state } = await withPool(ledgerHandler([]), async () => {
        const harness = responseHarness();
        await exportLedgerXlsx({ user: SUPER_ADMIN, query: { branchId: '99' } }, harness.res);
        return harness;
    });
    assert.equal(state.status, 200, `the export succeeded: ${JSON.stringify(state.body)}`);
    assert.ok(Buffer.isBuffer(state.ended), 'the workbook was sent');
    const { info } = readInfo(state.ended);
    assert.match(info.get('Filter: Date'), /^\d{4}-\d{2}-\d{2} \(default: today in IST\)$/);
    assert.equal(info.get('Filter: Showroom'), 'Showroom ID 99 (no ledger rows for this date)');
    assert.equal(info.get('Filter: Main category'), 'All categories');
    assert.equal(info.get('Ledger computed at'), 'Not available: no ledger rows in this slice');
    assert.match(info.get('Coverage'), /^0 showrooms have ledger rows/);
    assert.match(info.get('Coverage'), /Built for 0 of 0 expected showrooms \(the selected showroom\)/,
        'a showroom outside the active roster is not expected');
});

test('ledger export coverage names the active roster: an open showroom without rows is missing, one that opens later is not expected', async () => {
    invalidateRoster();
    const rows = ['gold-plain', 'pjws'].map((mainCategory) => ({ _branch_id: 12, branch_code: '0012', branch_name: 'Zero Twelve',
        main_category: mainCategory, open_pcs: 4, new_arrival_pcs: 0, close_pcs: 4, recon_status: 'OK',
        computed_at: '2026-09-13T19:05:00.000Z' }));
    const { state } = await withPool(ledgerHandler(rows), async (calls) => {
        const harness = responseHarness();
        await exportLedgerXlsx({ user: SUPER_ADMIN, query: { date: '2026-09-13' } }, harness.res);
        assert.equal(rosterReads(calls), 1, 'coverage reads the active roster once');
        assert.equal(builtReads(calls), 0, 'an unfiltered export takes its built showrooms from the ledger rows it already read');
        return harness;
    });
    assert.equal(state.status, 200, `the export succeeded: ${JSON.stringify(state.body)}`);
    const { info } = readInfo(state.ended);
    assert.equal(info.get('Filter: Showroom'), 'All showrooms with ledger rows');
    assert.match(info.get('Coverage'), /^1 showrooms have ledger rows for 2026-09-13 in this slice\. Built for 1 of 2 expected showrooms: Expected:/,
        '0012 and N18 are open on 13-Sep; LATE opens later and is not expected');
    assert.doesNotMatch(info.get('Coverage'), /selected showroom/);
    assert.equal(info.get('Missing showrooms'),
        'N18 â€” Showroom N18: no ledger rows for 2026-09-13. They are not in any sheet; their figures are unknown, not zero.');
    assert.doesNotMatch(info.get('Missing showrooms'), /LATE|0012/);
    assert.equal(info.get('Ledger rows'), '2');
});

/* â”€â”€â”€ Real PostgreSQL: the as-of SQL on a disposable database â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('real PostgreSQL: Vendor Turn as-of reads only active showrooms in scope; advance-order as-of is the latest exported sync', {
    skip: disposable.skip,
    timeout: 60000,
}, async () => {
    const db = disposable.pool;
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA sales; CREATE SCHEMA inventory; CREATE SCHEMA vendors;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE, active_since DATE);
            -- Production shape: the view exposes is_active and does NOT filter on it.
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b;
            CREATE TABLE sales.branch_day_sync(sale_date DATE NOT NULL, branch_code TEXT NOT NULL,
                last_sync_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (sale_date, branch_code));
            CREATE TABLE sales.transactions(vendorname TEXT, qty INTEGER, sale_date DATE, finalsalepricewithtax NUMERIC,
                age_in_ho INTEGER, nw NUMERIC, dmdwt NUMERIC, _branch_id INTEGER, _main_category TEXT, rsoname TEXT);
            CREATE TABLE inventory.stock_snapshots(snapshot_date DATE, "VENDERNAME" TEXT, "QTY" TEXT, "Stock_Value" TEXT,
                "AGE_HO" TEXT, "NW" TEXT, "Carat" TEXT, _branch_id INTEGER, _main_category TEXT);
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY, vendor_name TEXT, email TEXT, is_active BOOLEAN);`);
        // The real advance-order schema, exactly as the application applies it.
        await db.query(fs.readFileSync(new URL('../db/orders-schema.sql', import.meta.url), 'utf8'));
        await db.query(`INSERT INTO core.branches VALUES
                (12, '0012', 'Zero Twelve', TRUE, '2020-01-01'),
                (13, 'N18', 'Showroom N18', TRUE, '2026-08-15'),
                (14, 'OLD', 'Closed showroom', FALSE, '2020-01-01');
            INSERT INTO sales.branch_day_sync VALUES
                ('2026-09-12', '0012', '2026-09-13T06:30:00Z'),
                ('2026-09-12', 'N18', '2026-09-13T08:00:00Z'),
                ('2026-09-12', 'OLD', '2026-09-13T10:00:00Z');
            INSERT INTO sales.transactions VALUES
                ('0012 GOLD', 1, '2026-09-05', 1000, 30, 5, NULL, 12, 'gold-plain', 'RSO-1'),
                ('N18 GOLD', 1, '2026-09-06', 2000, 10, 4, NULL, 13, 'gold-plain', 'RSO-2');
            INSERT INTO inventory.stock_snapshots VALUES
                ('2026-09-12', '0012 GOLD', '1', '500', '40', '5', NULL, 12, 'gold-plain'),
                ('2026-09-13', '0012 GOLD', '1', '500', '41', '5', NULL, 12, 'gold-plain');
            INSERT INTO orders.advance_order_detail
                (branch_code, order_no, _branch_id, order_date, fy_year, customer_id, tag_id_no, emp_code, rso_key, status, synced_at)
            VALUES ('0012', '0012', 12, '2026-09-02', 2026, 12, '0012', '0012', 'E:12', 'open', '2026-09-13T06:30:00Z'),
                   ('0012', '0013', 12, '2026-09-03', 2026, NULL, NULL, NULL, 'E:12', 'open', '2026-09-13T07:45:10Z'),
                   ('N18', '2001', 13, '2026-09-04', 2026, NULL, NULL, NULL, 'E:2', 'open', '2026-09-13T09:00:00Z');`);

        const range = { from: '2026-09-01', to: '2026-09-13', minPieces: 0, generatedAt: GENERATED_AT };
        const scoped = readInfo((await vendorTurnExportXlsx({ ...range, user: { role: 'branch_manager', branch_ids: [12] } })).buffer);
        assert.equal(scoped.info.get('Stock snapshot date'), '2026-09-13', 'the latest snapshot, as the stock columns use');
        assert.equal(scoped.info.get('Sales data as of'), '13-Sep-2026 12:00:00 IST', 'only showrooms in the caller scope');
        assert.equal(scoped.info.get('Vendors on Overall'), '1');
        const network = readInfo((await vendorTurnExportXlsx({ ...range, user: { role: 'admin' } })).buffer);
        assert.equal(network.info.get('Sales data as of'), '13-Sep-2026 13:30:00 IST', 'N18 counts; the closed showroom does not');

        const orders = readInfo((await exportOrdersXlsx({ user: { role: 'admin' }, branch: '0012', generatedAt: GENERATED_AT })).buffer);
        assert.equal(orders.info.get('Source data as of'), '13-Sep-2026 13:15:10 IST', 'the latest sync among the exported orders only');
        assert.equal(orders.info.get('Filter: Showroom'), '0012');
        assert.equal(orders.info.get('Orders exported'), '2');
        const sheet = orders.book.Sheets['Advance Orders'];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true });
        const first = rows.findIndex((row) => row[rows[0].indexOf('Order No')] === '0012');
        assert.ok(first > 0, 'order 0012 is exported with its leading zeros');
        assert.equal(cellOf(sheet, 'Customer ID', first).v, '12', 'an INTEGER customer ID becomes a text cell');
        assert.equal(cellOf(sheet, 'Customer ID', first).t, 's');
        assert.equal(cellOf(sheet, 'RSO Emp', first).v, '0012');
    } finally {
        await db.query('DROP SCHEMA IF EXISTS orders, vendors, inventory, sales, core CASCADE').catch(() => {});
    }
});
