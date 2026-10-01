/* W11-01 (CRM-11): reception register (walk-in visit) Excel import.
 * Owner decisions OQ-04 (tables crm.walkin_import_batches and
 * crm.walkin_visits), OQ-03 (one visit = showroom + visit date + mobile,
 * with the register serial when the sheet has one; branch managers and above
 * upload for their own showrooms; same-day and 7-day conversion separately)
 * and OQ-13 (walk-in conversion visible to admin and above). The register's
 * column meanings are still open, so every import maps its columns.
 *
 * Offline part (stubbed pool, no database): role policy before any query,
 * route guards (role before upload), server mount order, parsing (CSV text
 * keeps leading zeros; UTF-8 without a byte-order mark keeps non-ASCII names;
 * a two-cell title row is skipped; day-first dates, Excel serials and
 * date-times; month-first text refused), period coverage (islands, gaps,
 * expected days), source hygiene, the column mapping, row validation (bad date,
 * unknown or other showroom, blank identity, duplicates, warnings), a
 * preview that writes nothing and says storage not_configured without the
 * tables, controller status codes, and migration registration and DDL
 * idempotency shape.
 *
 * PostgreSQL part: an empty loopback sunaar_receptionvisits_test_* database
 * named by RECEPTION_VISITS_TEST_URL. It applies the production DDL plus the
 * new migration twice, seeds synthetic showrooms, customers, bills and Kitty
 * accounts, and proves:
 *   - preview persists nothing and reports row errors (bad date, unknown
 *     showroom, another showroom, no identity) and keeps a leading-zero mobile;
 *   - staging replays by requestKey, refuses a reused key with another
 *     payload, and reuses an identical open staging;
 *   - publish inserts the valid rows once; the same key replays; another key
 *     is refused; re-uploading the same file inserts 0 and the history shows
 *     both batches; a changed re-upload never overwrites a visit;
 *   - the same register uploaded with the serial mapped and unmapped (either
 *     order, even when both are staged first) inserts each visit once;
 *   - a failed publish rolls back completely, leaves prior visits intact,
 *     marks the batch failed, and can be retried;
 *   - discard, closed showroom refusal, branch-manager scope (403 / 404);
 *   - metrics: visits vs distinct visitors, coverage inside the period
 *     ('No data' never 0; partial with gaps; a batch across a month end; a
 *     warehouse that never sold is not expected), same-day and 7-day
 *     purchase conversion and Kitty enrolment by exact customer link, hidden
 *     from branch managers;
 *   - crm.customers is byte-for-byte unchanged and visits cannot be updated.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import xlsx from 'xlsx';
import { pool } from '../src/config/db.js';
import * as svc from '../src/services/receptionVisits.service.js';
import * as ctrl from '../src/controllers/receptionVisits.controller.js';
import visitsRouter from '../src/routes/receptionVisits.routes.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const OWNER = { role: 'super_admin', account_type: 'admin', sub: 1, full_name: 'Synthetic owner' };
const ADMIN = { role: 'admin', account_type: 'admin', sub: 2, full_name: 'Synthetic admin' };
const BM7 = { role: 'branch_manager', account_type: 'employee', sub: 31, full_name: 'Synthetic manager', branch_ids: [7] };
const REFUSED = [
    { role: 'manager', account_type: 'employee', sub: 41, branch_ids: [7] },
    { role: 'floor_manager', account_type: 'employee', sub: 42, branch_ids: [7] },
    { role: 'user', account_type: 'employee', sub: 43, branch_ids: [7], emp_code: '77' },
    { role: 'inventory', account_type: 'employee', sub: 44 },
    { role: 'vendor', account_type: 'vendor', sub: 45 },
];
const key = (label) => `w1101-${label}-${'x'.repeat(16)}`.slice(0, 60);
const csv = (rows, name = 'register.csv') => ({ buffer: Buffer.from(rows.map((row) => row.join(',')).join('\r\n'), 'utf8'), originalname: name });
/* A multer-shaped upload read the way the service reads it. */
const readUpload = (file) => svc.readRegisterFile({ buffer: file.buffer, fileName: file.originalname });
const excelSerial = (ymd, time = 0) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000 + time;
};
const fakeResponse = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
const quietly = async (work) => {
    const { warn, error, log } = console;
    console.warn = () => {}; console.error = () => {}; console.log = () => {};
    try { return await work(); } finally { console.warn = warn; console.error = error; console.log = log; }
};
const WRITE_SQL = /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE|DROP)\b/i;

/* A stub pool: each statement must match a handler; the log keeps every SQL. */
const withStubPool = async (handlers, work) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const statements = [];
    pool.query = async (sql, params = []) => {
        statements.push(sql);
        for (const [pattern, answer] of handlers) if (pattern.test(sql)) return answer(params);
        throw new Error(`Unexpected query: ${String(sql).slice(0, 90)}`);
    };
    pool.connect = async () => { throw new Error('No transaction expected'); };
    try { return await work(statements); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};

/* The synthetic register A for showroom CHK (id 7). File rows start at 2. */
const HEAD_A = ['Date', 'Time', 'Showroom', 'Visitor Name', 'Mobile', 'Customer Code', 'Remarks'];
const ROWS_A = [
    ['05-08-2025', '11:15', 'CHK', 'Asha Synthetic', '09000000001', '0012', 'Bought a chain'],  //  2 linked 7/0012
    ['05-08-2025', '12:00', 'chk', 'Ravi Synthetic', '9000000099', '0099', 'Browsing'],        //  3 linked 7/0099
    ['06-08-2025', '10:00', 'CHK', 'Twelve Synthetic', '9000000012', '12', 'Asked about Kitty'], // 4 linked 7/12 (not 7/0012)
    ['06-08-2025', '10:30 AM', 'CHK', 'Walk-in one', '9876500000', '', ''],                    //  5
    ['06-08-2025', '10:45', 'CHK', 'Walk-in two', '9876500001', '555', ''],                   //  6 warning: code not in master
    ['31-02-2025', '11:00', 'CHK', 'Bad date', '9876500009', '', ''],                          //  7 error: not a date
    ['07-08-2025', '11:00', 'XYZ', 'Unknown showroom', '9876500008', '', ''],                  //  8 error: unknown showroom
    ['07-08-2025', '11:30', 'DLK', 'Other showroom', '9876500007', '', ''],                    //  9 error: another showroom
    ['05-08-2025', '11:20', 'CHK', 'Asha again', '9000000001', '', ''],                        // 10 duplicate of row 2
    ['08-08-2025', 'noon', 'CHK', 'Meera Synthetic', '9876500002', '', ''],                    // 11 warning: time dropped
    ['08-08-2025', '12:30', 'CHK', 'No number', '', '', ''],                                   // 12 error: no identity
    ['08-08-2025', '17:00', '', 'Asha later', '+91 90000 00001', '', 'Came back'],             // 13 valid, same visitor as row 2
];
const FILE_A = () => csv([HEAD_A, ...ROWS_A], 'chk-register-aug.csv');
const MAPPING_A = {
    visit_date: 'Date', visit_time: 'Time', showroom_code: 'Showroom', register_serial: null, visitor_name: 'Visitor Name',
    visitor_mobile: 'Mobile', customer_code: 'Customer Code', outcome: 'Remarks',
};
const STUB_BRANCHES = [{ id: 7, code: 'CHK' }, { id: 8, code: 'DLK' }, { id: 12, code: 'CLS' }];
const STUB_CUSTOMERS = [{ cust_id: '0012', id: 101 }, { cust_id: '0099', id: 102 }, { cust_id: '12', id: 103 }];
const stubHandlers = ({ storageReady = false } = {}) => [
    [/to_regclass\('crm\.walkin_visits'\)/, () => ({ rows: [{ ready: storageReady }] })],
    [/v_active_branches WHERE id = \$1 AND is_active = TRUE/, ([id]) => ({
        rows: STUB_BRANCHES.filter((row) => row.id === id && row.id !== 12).map((row) => ({ ...row, name: `Synthetic ${row.code}`, active_since: '2022-04-01' })),
    })],
    [/^SELECT id, code FROM core\.v_active_branches$/, () => ({ rows: STUB_BRANCHES })],
    [/FROM crm\.customers\s+WHERE branch_id = \$1 AND cust_id = ANY/, ([, codes]) => ({ rows: STUB_CUSTOMERS.filter((row) => codes.includes(row.cust_id)) })],
];

/* ─── Offline contracts ─────────────────────────────────────────────── */

test('policy (OQ-03, OQ-13): branch managers and above use the screen; conversion is admin and above; other roles are refused before any query', async () => {
    assert.deepEqual([...svc.RECEPTION_VISIT_ROLES], ['super_admin', 'admin', 'branch_manager']);
    assert.deepEqual([...svc.RECEPTION_CONVERSION_ROLES], ['super_admin', 'admin']);
    assert.ok(Object.isFrozen(svc.RECEPTION_VISIT_ROLES) && Object.isFrozen(svc.RECEPTION_CONVERSION_ROLES));
    await withStubPool([], async (statements) => {
        for (const user of [...REFUSED, undefined]) {
            const label = JSON.stringify(user);
            const status = user ? 403 : 401;
            await assert.rejects(svc.previewImport({ user, file: FILE_A(), branchId: '7' }), { status }, label);
            await assert.rejects(svc.stageImport({ user, file: FILE_A(), branchId: '7', mapping: MAPPING_A, requestKey: key('policy') }), { status }, label);
            await assert.rejects(svc.publishImport({ user, batchId: '1', requestKey: key('policy') }), { status }, label);
            await assert.rejects(svc.discardImport({ user, batchId: '1' }), { status }, label);
            await assert.rejects(svc.listImports({ user }), { status }, label);
            await assert.rejects(svc.importDetail({ user, batchId: '1' }), { status }, label);
            await assert.rejects(svc.visitMetrics({ user }), { status }, label);
            await assert.rejects(svc.visitOptions({ user }), { status }, label);
        }
        /* A branch manager is refused another showroom before the file is read or any query runs. */
        await assert.rejects(svc.previewImport({ user: BM7, file: { buffer: Buffer.from('x'), originalname: 'bad.txt' }, branchId: '8' }),
            { status: 403, errorCode: 'showroom_out_of_scope' });
        await assert.rejects(svc.stageImport({ user: BM7, file: FILE_A(), branchId: '8', mapping: MAPPING_A, requestKey: key('scope') }),
            { status: 403, errorCode: 'showroom_out_of_scope' });
        await assert.rejects(svc.listImports({ user: BM7, branchId: '8' }), { status: 403 });
        await assert.rejects(svc.visitMetrics({ user: BM7, branchIds: '7,8' }), { status: 403, field: 'branchIds' });
        await assert.rejects(svc.stageImport({ user: { role: 'admin' }, file: FILE_A(), branchId: '7', mapping: MAPPING_A, requestKey: key('actor') }),
            { status: 401 }, 'a role without an account is not an actor');
        assert.deepEqual(statements, [], 'no query ran for a refused request');
    });
});

test('routes: every reception route admits exactly super_admin, admin and branch_manager, and the role guard runs before the upload', () => {
    const roles = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'inventory', 'vendor', null];
    const admitted = (handle) => roles.filter((role) => {
        let passed = false;
        let status = null;
        const res = { status(code) { status = code; return res; }, json() { return res; } };
        handle({ user: role ? { role } : undefined }, res, () => { passed = true; });
        return passed && status === null;
    });
    const expected = [
        ['get', '/options'], ['get', '/metrics'], ['get', '/imports'], ['post', '/imports/preview'], ['post', '/imports'],
        ['get', '/imports/:batchId(\\d+)'], ['post', '/imports/:batchId(\\d+)/publish'], ['post', '/imports/:batchId(\\d+)/discard'],
    ];
    const routes = visitsRouter.stack.filter((layer) => layer.route);
    assert.equal(routes.length, expected.length, 'no unguarded extra route');
    for (const [method, path] of expected) {
        const layer = routes.find((entry) => entry.route.path === path && entry.route.methods[method]);
        assert.ok(layer, `${method.toUpperCase()} ${path} is registered`);
        const handles = layer.route.stack.map((entry) => entry.handle);
        assert.deepEqual(admitted(handles[0]), ['super_admin', 'admin', 'branch_manager'], path);
        const uploads = handles.includes(ctrl.receiveRegisterFile);
        assert.equal(uploads, method === 'post' && ['/imports/preview', '/imports'].includes(path), `${path} upload`);
        if (uploads) assert.equal(handles.indexOf(ctrl.receiveRegisterFile), 1, `${path}: the role guard runs before the upload`);
    }
    assert.ok(visitsRouter.stack.findIndex((layer) => !layer.route) < visitsRouter.stack.findIndex((layer) => layer.route), 'requireAuth first');
});

test('server: /api/crm/visits is mounted before /api/crm; the event stream comment names the ticket', async () => {
    const server = await fs.readFile(new URL('../server.js', import.meta.url), 'utf8');
    const visits = server.indexOf("app.use('/api/crm/visits', receptionVisitsRoutes)");
    assert.ok(visits > 0, 'reception visits router mounted');
    assert.ok(visits < server.indexOf("app.use('/api/crm',     crmRoutes)"), 'mounted before /api/crm');
    assert.match(server, /a 60s ticket from\s+POST \/api\/events\/ticket; the legacy \?token= query parameter works only\s+while ALLOW_SSE_QUERY_TOKEN=1 and is removed next release\./);
    assert.doesNotMatch(server, /Bearer header OR \?token= query/);
});

test('parser: CSV text keeps leading zeros; a title row is skipped; Excel dates, date-times and formatted numbers read as shown', () => {
    const sheet = readUpload(csv([['Reception register CHK'], ['Date', 'Mobile', 'Name'], ['05-08-2025', '09876543210', 'Asha'], ['', '', '']], 'r.csv'));
    assert.equal(sheet.headerRow, 2);
    assert.deepEqual(sheet.headers.map((header) => header.name), ['Date', 'Mobile', 'Name']);
    assert.equal(sheet.rows.length, 1, 'blank rows are skipped');
    assert.equal(sheet.rows[0].row, 3);
    assert.equal(svc.identifierText(sheet.rows[0].cells.get('Mobile')), '09876543210');
    assert.match(sheet.sha256, /^[0-9a-f]{64}$/);
    const bom = readUpload({ buffer: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Date,Mobile\r\n05-08-2025,09876543210')]), originalname: 'bom.csv' });
    assert.deepEqual(bom.headers.map((header) => header.name), ['Date', 'Mobile'], 'a UTF-8 byte-order mark is not part of the first header');
    assert.deepEqual(svc.suggestMapping(bom.headers).visit_date, 'Date');

    /* UTF-8 without a byte-order mark (Google Sheets and most exports) keeps
       non-ASCII names; a Windows-1252 file still reads. Visits are never
       updated, so a garbled name would be stored for good. */
    const utf8 = readUpload({ buffer: Buffer.from('Date,Name,Mobile\r\n05-08-2025,José Müller,09876543210\r\n05-08-2025,राम शर्मा,9876543211', 'utf8'), originalname: 'utf8.csv' });
    assert.deepEqual(utf8.rows.map((row) => svc.cellText(row.cells.get('Name'))), ['José Müller', 'राम शर्मा']);
    assert.equal(svc.identifierText(utf8.rows[0].cells.get('Mobile')), '09876543210', 'decoded CSV text still keeps leading zeros');
    const cp1252 = readUpload({ buffer: Buffer.from('Date,Name,Mobile\r\n05-08-2025,José,9876543210', 'latin1'), originalname: 'excel-ansi.csv' });
    assert.equal(svc.cellText(cp1252.rows[0].cells.get('Name')), 'José');
    assert.equal(svc.csvText(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14])), null, 'a workbook renamed .csv is read as bytes');

    /* A two-cell title row above a three-column register is not the header. */
    const titled = readUpload(csv([['Reception Register', 'CHK'], ['Date', 'Mobile', 'Name'], ['05-08-2025', '9876543210', 'Asha']], 'titled.csv'));
    assert.deepEqual([titled.headerRow, titled.headers.map((header) => header.name), titled.rows.length], [2, ['Date', 'Mobile', 'Name'], 1]);
    const unnamed = readUpload(csv([['Register', 'CHK'], ['Tarikh', 'Phone No', 'Naam'], ['05-08-2025', '9876543210', 'Asha']], 'unnamed.csv'));
    assert.equal(unnamed.headerRow, 2, 'without recognised names the first full-width row is the header');

    const ws = xlsx.utils.aoa_to_sheet([['Synthetic reception register'], [], ['Date', 'Time', 'Mobile', 'Customer Code', 'Name', 'Name']]);
    ws.A4 = { t: 'n', v: excelSerial('2025-08-05'), z: 'dd-mmm-yyyy' };
    ws.B4 = { t: 'n', v: 0.4375, z: 'hh:mm' };
    ws.C4 = { t: 'n', v: 9876543210, z: '00000000000' };
    ws.D4 = { t: 'n', v: 12, z: '0000' };
    ws.E4 = { t: 's', v: 'Asha' };
    ws.A5 = { t: 'n', v: excelSerial('2025-08-06', 0.75), z: 'dd/mm/yyyy hh:mm' };
    ws.C5 = { t: 'n', v: 9876543211 };
    ws['!ref'] = 'A1:F5';
    const book = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(book, ws, 'Register');
    const workbook = svc.readRegisterFile({ buffer: xlsx.write(book, { type: 'buffer', bookType: 'xlsx' }), fileName: 'register.xlsx' });
    assert.equal(workbook.headerRow, 3, 'the one-cell title row and the blank row are skipped');
    assert.deepEqual(workbook.headers.map((header) => header.name), ['Date', 'Time', 'Mobile', 'Customer Code', 'Name', 'Name (2)']);
    const [first, second] = workbook.rows;
    assert.deepEqual(svc.parseVisitDate(first.cells.get('Date')), { date: '2025-08-05', time: null });
    assert.deepEqual(svc.parseVisitTime(first.cells.get('Time')), { time: '10:30:00' });
    assert.equal(svc.identifierText(first.cells.get('Mobile')), '09876543210', 'a zero-padded number keeps its zero');
    assert.equal(svc.identifierText(first.cells.get('Customer Code')), '0012', 'a formatted customer code reads as displayed');
    assert.deepEqual(svc.parseVisitDate(second.cells.get('Date')), { date: '2025-08-06', time: '18:00:00' });
    assert.equal(svc.identifierText(second.cells.get('Mobile')), '9876543211');

    const text = (value) => ({ t: 's', v: value });
    for (const [input, expected] of [
        ['14-09-2025', { date: '2025-09-14', time: null }], ['14/9/25', { date: '2025-09-14', time: null }],
        ['14.09.2025', { date: '2025-09-14', time: null }], ['14-Sep-2025', { date: '2025-09-14', time: null }],
        ['14 September 2025 10:30 AM', { date: '2025-09-14', time: '10:30:00' }], ['2025-09-14', { date: '2025-09-14', time: null }],
        ['2025-09-14T18:05:00.000Z', { date: '2025-09-14', time: '18:05:00' }], ['29-02-2024', { date: '2024-02-29', time: null }],
    ]) assert.deepEqual(svc.parseVisitDate(text(input)), expected, input);
    for (const input of ['09/14/2025', '31-02-2025', '29-02-2025', 'yesterday', '14-Sep', '14-09-2025 later', '45874'])
        assert.deepEqual(svc.parseVisitDate(text(input)), { error: 'invalid' }, input);
    assert.deepEqual(svc.parseVisitDate(text('  ')), { error: 'missing' });
    for (const [input, expected] of [['10:30', '10:30:00'], ['10.30', '10:30:00'], ['12:05 am', '00:05:00'], ['12:05 PM', '12:05:00'], ['2:05 p.m.', '14:05:00'], ['23:59:59', '23:59:59']])
        assert.equal(svc.parseClock(input), expected, input);
    for (const input of ['24:00', '13:00 PM', '10:60', 'noon', '1030']) assert.equal(svc.parseClock(input), null, input);
    assert.deepEqual(svc.normalizeMobile('09876543210'), { last10: '9876543210' });
    assert.deepEqual(svc.normalizeMobile('+91 98765 43210'), { last10: '9876543210' });
    assert.deepEqual(svc.normalizeMobile('98765'), { error: 'short' });
    assert.deepEqual(svc.normalizeMobile('NA'), { last10: null });

    assert.throws(() => svc.readRegisterFile({ buffer: Buffer.from('a,b'), fileName: 'register.txt' }), { status: 400, errorCode: 'file_type' });
    assert.throws(() => svc.readRegisterFile({ buffer: Buffer.alloc(0), fileName: 'register.csv' }), { status: 400, errorCode: 'file_required' });
    assert.throws(() => svc.readRegisterFile({ buffer: Buffer.alloc(svc.MAX_FILE_BYTES + 1, 0x41), fileName: 'register.csv' }), { status: 413 });
    assert.throws(() => readUpload(csv([['Date', 'Mobile']])), { errorCode: 'file_no_rows' });
    const huge = [['Date', 'Mobile'], ...Array.from({ length: svc.MAX_DATA_ROWS + 1 }, (_, i) => ['05-08-2025', String(9000000000 + i)])];
    assert.throws(() => readUpload(csv(huge)), { status: 400, errorCode: 'too_many_rows' });
});

test('mapping: suggested from header names, checked against the file, one column per field; the identity follows the serial column', () => {
    const headers = HEAD_A.map((name) => ({ name }));
    assert.deepEqual(svc.suggestMapping(headers), MAPPING_A);
    assert.deepEqual(svc.suggestMapping(['S.No', 'Dt', 'Contact No', 'Cust ID'].map((name) => ({ name }))), {
        visit_date: 'Dt', visit_time: null, showroom_code: null, register_serial: 'S.No', visitor_name: null,
        visitor_mobile: 'Contact No', customer_code: 'Cust ID', outcome: null,
    });
    assert.deepEqual(svc.parseMapping(JSON.stringify({ visit_date: 'Date', visitor_mobile: 'Mobile', outcome: '' }), headers), {
        visit_date: 'Date', visit_time: null, showroom_code: null, register_serial: null, visitor_name: null,
        visitor_mobile: 'Mobile', customer_code: null, outcome: null,
    });
    for (const bad of ['{not json', '[]', JSON.stringify({ visit_day: 'Date' }), JSON.stringify({ visit_date: 'Missing header' }),
        JSON.stringify({ visit_date: 'Date', visit_time: 'Date' }), JSON.stringify({ visit_date: ['Date'] })]) {
        assert.throws(() => svc.parseMapping(bad, headers), { status: 400, field: 'mapping' }, bad);
    }
    assert.deepEqual(svc.missingMappingFields({ visit_date: null, visitor_mobile: 'Mobile' }), ['visit_date']);
    assert.deepEqual(svc.missingMappingFields({ visit_date: 'Date' }), ['visitor_mobile']);
    assert.deepEqual(svc.missingMappingFields({ visit_date: 'Date', register_serial: 'S.No' }), []);
    assert.equal(svc.identityRuleFor(MAPPING_A), 'showroom_date_mobile');
    assert.equal(svc.identityRuleFor({ ...MAPPING_A, register_serial: 'S.No' }), 'showroom_date_mobile_serial');
    assert.equal(svc.visitKey({ branchId: 7, visitDate: '2025-08-05', mobileLast10: '9000000001', serialMapped: false }), 'v1|7|2025-08-05|m:9000000001');
    assert.equal(svc.visitKey({ branchId: 7, visitDate: '2025-08-05', mobileLast10: null, serial: '14', serialMapped: true }), 'v1|7|2025-08-05|m:|s:14');
    assert.equal(svc.REGISTER_CONTRACT.provisional_columns, true);
    assert.deepEqual(svc.REGISTER_CONTRACT.fields.map((field) => field.key), [...svc.FIELD_KEYS]);
});

test('coverage inside a period: imported islands, gaps and expected days (opening date, today); never the all-time range', () => {
    const since = '2022-04-01';
    const september = svc.periodCoverage({
        ranges: [{ from: '2025-09-01', through: '2025-09-02' }, { from: '2025-09-25', through: '2025-09-30' }],
        from: '2025-09-01', to: '2025-09-30', today: '2026-09-19', activeSince: since,
    });
    assert.deepEqual(september, {
        expected_from: '2025-09-01', expected_through: '2025-09-30', expected_days: 30, covered_days: 8,
        ranges: [{ from: '2025-09-01', through: '2025-09-02' }, { from: '2025-09-25', through: '2025-09-30' }],
        gaps: [{ from: '2025-09-03', through: '2025-09-24' }],
    });
    const opened = svc.periodCoverage({ ranges: [{ from: '2025-09-10', through: '2025-09-30' }], from: '2025-09-01', to: '2025-09-30', today: '2026-09-19', activeSince: '2025-09-10' });
    assert.deepEqual([opened.expected_days, opened.covered_days, opened.gaps], [21, 21, []], 'days before opening are not expected');
    const running = svc.periodCoverage({ ranges: [{ from: '2025-09-01', through: '2025-09-18' }], from: '2025-09-01', to: '2025-09-30', today: '2025-09-20', activeSince: since });
    assert.deepEqual([running.expected_through, running.expected_days, running.covered_days, running.gaps],
        ['2025-09-20', 20, 18, [{ from: '2025-09-19', through: '2025-09-20' }]], 'future days are not expected; unimported days are gaps');
    assert.deepEqual(svc.periodCoverage({ ranges: [], from: '2025-09-01', to: '2025-09-30', today: '2026-09-19', activeSince: null }),
        { expected_from: null, expected_through: null, expected_days: 0, covered_days: 0, ranges: [], gaps: [] });
    assert.deepEqual([...svc.COVERAGE_STATES], ['covered', 'partial', 'no_import', 'not_open', 'not_expected']);
});

test('source hygiene: the reception files hold no literal control or byte-order-mark characters, so code search can read them', async () => {
    for (const relative of ['../src/services/receptionVisits.service.js', '../src/controllers/receptionVisits.controller.js',
        '../src/routes/receptionVisits.routes.js', '../db/migrations/2026_09_22_reception_visits.sql', './receptionVisits.test.js']) {
        const text = await fs.readFile(new URL(relative, import.meta.url), 'utf8');
        const offending = [...text].filter((ch) => { const code = ch.codePointAt(0); return (code < 32 && ![9, 10, 13].includes(code)) || code === 127 || code === 0xfeff; });
        assert.deepEqual(offending.map((ch) => ch.codePointAt(0).toString(16)), [], relative);
    }
});

test('rows: errors (bad or future date, unknown or other showroom, no identity) block a row; warnings (time, unknown customer code) do not; duplicates import once', () => {
    const sheet = readUpload(FILE_A());
    const result = svc.validateRegisterRows({
        sheet, mapping: MAPPING_A, branch: { id: 7, code: 'CHK', active_since: '2022-04-01' },
        branchCodes: new Map(STUB_BRANCHES.map((row) => [row.code, row.id])),
        customerIds: new Map(STUB_CUSTOMERS.map((row) => [row.cust_id, row.id])), today: '2026-09-19',
    });
    assert.deepEqual(result.counts, { total_rows: 12, valid_rows: 7, error_rows: 4, warning_rows: 2, duplicate_in_file: 1, customer_linked: 3 });
    assert.deepEqual(result.issues.map((issue) => [issue.row, issue.severity, issue.field]), [
        [6, 'warning', 'customer_code'], [7, 'error', 'visit_date'], [8, 'error', 'showroom_code'], [9, 'error', 'showroom_code'],
        [10, 'duplicate', null], [11, 'warning', 'visit_time'], [12, 'error', 'visitor_mobile'],
    ]);
    const message = (row) => result.issues.find((issue) => issue.row === row).message;
    assert.match(message(7), /^Visit date "31-02-2025" is not a date/);
    assert.equal(message(8), 'Unknown showroom code "XYZ".');
    assert.match(message(9), /^This row is for showroom DLK; this import is for CHK/);
    assert.equal(message(10), 'Same visit as file row 2; it is imported once.');
    assert.doesNotMatch(result.issues.map((issue) => issue.message).join(' '), /9876500|9000000/, 'issue text never repeats a mobile number');
    assert.deepEqual(result.visits.map((visit) => visit.source_row), [2, 3, 4, 5, 6, 11, 13]);
    const [asha] = result.visits;
    assert.deepEqual({ visitor_mobile: asha.visitor_mobile, mobile_last10: asha.mobile_last10, visit_at: asha.visit_at, key: asha.visit_key },
        { visitor_mobile: '09000000001', mobile_last10: '9000000001', visit_at: '2025-08-05T11:15:00+05:30', key: 'v1|7|2025-08-05|m:9000000001' });
    assert.equal(result.visits.find((visit) => visit.source_row === 5).visit_time, '10:30:00');
    assert.equal(result.visits.find((visit) => visit.source_row === 11).visit_at, null, 'an unreadable time is dropped, the visit kept');
    assert.equal(result.visits.find((visit) => visit.source_row === 13).visitor_mobile, '+91 90000 00001');
    assert.deepEqual([result.first_visit_date, result.last_visit_date], ['2025-08-05', '2025-08-08']);

    const early = svc.validateRegisterRows({ sheet, mapping: MAPPING_A, branch: { id: 7, code: 'CHK', active_since: '2025-08-06' },
        branchCodes: new Map([['CHK', 7], ['DLK', 8]]), customerIds: new Map(), today: '2025-08-07' });
    assert.match(early.issues.find((issue) => issue.row === 2).message, /is before CHK opened \(06-Aug-2025\)/);
    assert.match(early.issues.find((issue) => issue.row === 13).message, /is after today/);

    const serialSheet = readUpload(csv([['S.No', 'Date', 'Mobile'], ['1', '11-08-2025', ''], ['2', '11-08-2025', ''], ['', '11-08-2025', '']]));
    const serial = svc.validateRegisterRows({ sheet: serialSheet, mapping: { visit_date: 'Date', register_serial: 'S.No', visitor_mobile: 'Mobile' },
        branch: { id: 7, code: 'CHK' }, today: '2026-09-19' });
    assert.deepEqual(serial.visits.map((visit) => visit.visit_key), ['v1|7|2025-08-11|m:|s:1', 'v1|7|2025-08-11|m:|s:2']);
    assert.match(serial.issues[0].message, /Mobile number and register serial are both blank/);
});

test('preview writes nothing, reports row errors and keeps a leading-zero mobile; without the approved tables it says not_configured and never guesses 0', async () => {
    await withStubPool(stubHandlers({ storageReady: false }), async (statements) => {
        const preview = await svc.previewImport({ user: BM7, file: FILE_A(), branchId: '7' });
        assert.equal(preview.persisted, false);
        assert.equal(preview.storage, 'not_configured');
        assert.match(preview.storage_message, /cannot be saved yet/);
        assert.equal(preview.mapping_source, 'suggested');
        assert.deepEqual(preview.mapping, MAPPING_A);
        assert.equal(preview.ready, true);
        assert.equal(preview.identity, 'Showroom + visit date + mobile number');
        assert.deepEqual(preview.counts, { total_rows: 12, valid_rows: 7, error_rows: 4, warning_rows: 2, duplicate_in_file: 1,
            customer_linked: 3, already_imported: null, already_imported_other_rule: null, new_visits: null });
        assert.equal(preview.issues_total, 7);
        assert.deepEqual(preview.sample_rows[0], { row: 2, visit_date: '2025-08-05', visit_time: '11:15:00', source_serial: null,
            visitor_name: 'Asha Synthetic', visitor_mobile: '09000000001', customer_code: '0012', customer_linked: true,
            outcome: 'Bought a chain', status: 'not_checked' });
        assert.deepEqual(preview.file.headers.find((header) => header.name === 'Mobile').samples, ['09000000001', '9000000099', '9000000012']);

        const partial = await svc.previewImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify({ visit_date: 'Date' }) });
        assert.equal(partial.ready, false);
        assert.deepEqual(partial.missing_fields, ['visitor_mobile']);
        assert.equal(partial.counts, null, 'unchecked rows are not counted as 0');
        assert.equal(partial.mapping_source, 'chosen');

        await assert.rejects(svc.previewImport({ user: ADMIN, file: FILE_A(), branchId: '12' }), { status: 400, errorCode: 'showroom_not_active' });
        await assert.rejects(svc.stageImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify(MAPPING_A), requestKey: key('nostore') }),
            { status: 409, errorCode: 'storage_not_configured' });
        await assert.rejects(svc.stageImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: '', requestKey: key('nomap') }),
            { status: 400, errorCode: 'mapping_required' });
        await assert.rejects(svc.stageImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify({ visit_date: 'Date' }), requestKey: key('part') }),
            { status: 400, errorCode: 'mapping_incomplete' });
        await assert.rejects(svc.stageImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify(MAPPING_A), requestKey: 'short' }),
            { status: 400, field: 'requestKey' });
        await assert.rejects(svc.publishImport({ user: BM7, batchId: '1', requestKey: key('nostore') }), { status: 409, errorCode: 'storage_not_configured' });
        await assert.rejects(svc.importDetail({ user: BM7, batchId: '1' }), { status: 409, errorCode: 'storage_not_configured' });
        const history = await svc.listImports({ user: BM7 });
        assert.deepEqual({ storage: history.storage, rows: history.rows, total: history.total, perPage: history.perPage },
            { storage: 'not_configured', rows: [], total: null, perPage: PAGINATION_PAGE_SIZE });
        assert.deepEqual(statements.filter((sql) => WRITE_SQL.test(sql)), [], 'no statement writes');
    });

    await withStubPool([...stubHandlers({ storageReady: false }),
        [/FROM core\.v_active_branches r\s+WHERE r\.is_active = TRUE AND/, () => ({ rows: [
            { id: 7, code: 'CHK', name: 'Synthetic CHK', active_since: '2022-04-01', has_sold: true },
            { id: 15, code: 'NEW', name: 'Synthetic NEW', active_since: null, has_sold: false },
            { id: 20, code: 'WHS', name: 'Synthetic warehouse', active_since: '2022-04-01', has_sold: false },
        ] })],
        [/FROM core\.v_active_branches\s+WHERE is_active = TRUE/, () => ({ rows: [
            { id: 7, code: 'CHK', name: 'Synthetic CHK', active_since: '2022-04-01' },
            { id: 15, code: 'NEW', name: 'Synthetic NEW', active_since: null },
        ] })]], async () => {
        const metrics = await svc.visitMetrics({ user: ADMIN, from: '2025-08-01', to: '2025-08-31' });
        assert.equal(metrics.storage, 'not_configured');
        assert.deepEqual(metrics.showrooms.map((row) => [row.code, row.state, row.visits]),
            [['CHK', 'no_import', null], ['NEW', 'not_open', null], ['WHS', 'not_expected', null]]);
        assert.deepEqual({ visits: metrics.totals.visits, expected: metrics.totals.expected_showrooms, missing: metrics.totals.missing_showrooms,
            notExpected: metrics.totals.not_expected_showrooms, coverage: metrics.totals.coverage },
        { visits: null, expected: 1, missing: ['CHK'], notExpected: ['WHS'], coverage: 'none' }, 'a branch that never sold (the KHO warehouse) is not missing');
        assert.deepEqual(metrics.kpis, { walkin_visits: null, walkin_distinct_visitors: null, walkin_coverage: 'none' });
        const options = await svc.visitOptions({ user: BM7 });
        assert.equal(options.conversion_visible, false);
        assert.equal(options.contract.provisional_columns, true);
    });
    await assert.rejects(svc.visitMetrics({ user: ADMIN, from: '2025-09-10', to: '2025-09-01' }), { status: 400, field: 'from' });
    await assert.rejects(svc.visitMetrics({ user: ADMIN, from: '2025-02-30' }), { status: 400, field: 'from' });
    await assert.rejects(svc.visitMetrics({ user: ADMIN, from: '2022-01-01', to: '2025-01-01' }), { status: 400, errorCode: 'period_too_long' });
    assert.deepEqual(svc.parsePeriod(undefined, undefined, '2026-09-19'), { from: '2026-09-01', to: '2026-09-19' });
});

test('controller: a 4xx answers the service message with code and field; a 5xx never shows internal text', async () => {
    const refused = fakeResponse();
    await ctrl.postPreview({ user: REFUSED[0], body: { branchId: '7' }, file: FILE_A() }, refused);
    assert.equal(refused.statusCode, 403);
    assert.equal(refused.body.code, 'reception_forbidden');
    const missing = fakeResponse();
    await withStubPool(stubHandlers(), async () => {
        await ctrl.postPreview({ user: BM7, body: { branchId: '7' } }, missing);
    });
    assert.deepEqual(missing.body, { message: 'Choose a register file (.xlsx, .xls or .csv).', code: 'file_required', field: 'file' });
    assert.equal(missing.statusCode, 400);
    const broken = fakeResponse();
    await quietly(() => withStubPool([[/./, () => { throw Object.assign(new Error('relation "secret_internal_table" failed'), { code: 'XX000' }); }]],
        () => ctrl.getOptions({ user: ADMIN }, broken)));
    assert.equal(broken.statusCode, 500);
    assert.deepEqual(broken.body, { message: 'Reception visit options could not load. Try again.' });
    const bad = fakeResponse();
    await ctrl.getMetrics({ user: ADMIN, query: { from: 'yesterday' } }, bad);
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.field, 'from');
});

test('migration: registered after the customer master and before the roster; schema-qualified and re-runnable', async () => {
    const migrate = await fs.readFile(new URL('../db/migrate.js', import.meta.url), 'utf8');
    const order = (name) => migrate.indexOf(`'${name}'`);
    const file = 'migrations/2026_09_22_reception_visits.sql';
    assert.ok(order(file) > order('crm-schema.sql') && order('crm-schema.sql') > order('schema.sql'));
    assert.ok(order(file) < order('migrations/2026_08_19_branch_roster.sql'));
    const sql = await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8');
    const code = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const statement of code.match(/CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\b[^;]*/gi)) assert.match(statement, /IF NOT EXISTS/i, statement.slice(0, 60));
    for (const statement of code.match(/CREATE\s+(OR\s+REPLACE\s+)?(VIEW|FUNCTION)\b[^(]*/gi)) assert.match(statement, /OR REPLACE/i, statement.slice(0, 60));
    for (const [, name] of code.matchAll(/ADD CONSTRAINT (\w+)/g)) assert.match(code, new RegExp(`DROP CONSTRAINT IF EXISTS ${name}\\b`), name);
    for (const [, name] of code.matchAll(/CREATE TRIGGER (\w+)/g)) assert.match(code, new RegExp(`DROP TRIGGER IF EXISTS ${name}\\b`), name);
    const relations = [/CREATE TABLE IF NOT EXISTS ([\w.]+)/g, /CREATE OR REPLACE FUNCTION ([\w.]+)/g, /ALTER TABLE ([\w.]+)/g,
        /REFERENCES ([\w.]+)/g, /INDEX IF NOT EXISTS \w+\s+ON ([\w.]+)/g, /TRIGGER IF EXISTS \w+ ON ([\w.]+)/g, /BEFORE [A-Z ]+? ON ([\w.]+)/g,
        /COMMENT ON TABLE ([\w.]+)/g, /EXECUTE FUNCTION ([\w.]+)/g]
        .flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[1]));
    assert.ok(relations.length >= 20, 'every DDL target was inspected');
    for (const relation of relations) assert.match(relation, /^(crm|core)\.[a-z_]+$/, `${relation} is schema-qualified`);
    const tables = [...code.matchAll(/CREATE TABLE IF NOT EXISTS ([\w.]+)/g)].map((match) => match[1]).sort();
    assert.deepEqual(tables, ['crm.walkin_import_batches', 'crm.walkin_visits'], 'only the two owner-approved tables');
    assert.doesNotMatch(code, /\bpublic\./);
});

/* ─── PostgreSQL ────────────────────────────────────────────────────── */

// Guard: an empty loopback sunaar_receptionvisits_test_* database named by RECEPTION_VISITS_TEST_URL.
const disposable = await requireDisposableUrl('RECEPTION_VISITS_TEST_URL', /^sunaar_receptionvisits_test_[a-z0-9_]+$/);
const sqlFile = async (relative) => fs.readFile(new URL(relative, import.meta.url), 'utf8');

after(async () => {
    await disposable.close();
    await pool.end().catch(() => {});
});

const SEED_SQL = `
    INSERT INTO core.branches (id, code, name, is_active) VALUES
        (7, 'CHK', 'Synthetic showroom seven', TRUE),
        (8, 'DLK', 'Synthetic showroom eight', TRUE),
        (12, 'CLS', 'Synthetic closed showroom', FALSE),
        (15, 'NEW', 'Synthetic registered showroom', TRUE),
        (20, 'WHS', 'Synthetic warehouse that never sells', TRUE);
    UPDATE core.branches SET opened_on = '2022-04-01' WHERE id IN (7, 8, 12, 20);
    INSERT INTO crm.customers (branch_id, cust_id, name, mobile, rso_name, rso_emp_code, created_date) VALUES
        (7, '0012', 'Asha Synthetic', '9000000001', 'Synthetic RSO', 77, '2024-04-02'),
        (7, '12', 'Twelve Synthetic', '9000000012', 'Synthetic RSO', 77, '2024-04-02'),
        (7, '0099', 'Ravi Synthetic', '9000000099', 'Synthetic RSO', 77, '2024-04-03'),
        (8, '0012', 'Delhi Synthetic', '9000000081', 'Delhi RSO', 66, '2024-04-04');
    INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, _main_category, rsoname) VALUES
        ('2025-08-05', 'CHK', '2001', 'T-1', 1, 10000, 7, 'gold-plain', 'Synthetic RSO-77'),   -- Asha buys on her visit day
        ('2025-08-09', 'CHK', '2002', 'T-2', 1, 5000, 7, 'gold-plain', 'Synthetic RSO-77'),    -- Ravi buys 4 days after his visit
        ('2025-08-20', 'CHK', '2003', 'T-3', 1, 7000, 7, 'gold-plain', 'Synthetic RSO-77'),    -- Twelve buys outside the 7-day window
        ('2025-07-15', 'DLK', '3001', 'T-4', 1, 8000, 8, 'gold-plain', 'Delhi RSO-66');        -- DLK sells (WHS never does)
    INSERT INTO payments.collections (invoice_date, code, invoice_no, doc_id, customer_id, cut_name, rso_name, invoice_amt, cash, _branch_id) VALUES
        ('2025-08-05', 'CHK', '2001', 'D-1', '0012', 'Asha Synthetic', 'Synthetic RSO-77', 10000, 10000, 7),
        ('2025-08-09', 'CHK', '2002', 'D-2', '0099', 'Ravi Synthetic', 'Synthetic RSO-77', 5000, 5000, 7),
        ('2025-08-20', 'CHK', '2003', 'D-3', '12', 'Twelve Synthetic', 'Synthetic RSO-77', 7000, 7000, 7);
    INSERT INTO kitty.scheme_customer_accounts (source_record_key, _branch_id, branch_code, customer_id, customer_name, mobile_number,
            scheme_group_id, scheme_account_no, enrollment_date, last_payment_date, seen_now, is_actionable, group_status) VALUES
        ('7/12/G1/00051/2025-08-06', 7, 'CHK', '12', 'Twelve Synthetic', '9000000012', 'G1', '00051', '2025-08-06', '2025-08-06', TRUE, TRUE, 'Active'),
        ('7/0012/G1/00052/2024-01-01', 7, 'CHK', '0012', 'Asha Synthetic', '9000000001', 'G1', '00052', '2024-01-01', '2025-08-05', TRUE, TRUE, 'Active');`;

const CUSTOMERS_CHECKSUM_SQL = "SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS sum FROM crm.customers t";
const VISITS_CHECKSUM_SQL = "SELECT COUNT(*)::int AS n, md5(COALESCE(string_agg(t::text, '|' ORDER BY t.id), '')) AS sum FROM crm.walkin_visits t";

const ROWS_A2 = ROWS_A.map((row, index) => (index === 0 ? ['05-08-2025', '11:15', 'CHK', 'Asha Renamed', '09000000001', '0012', 'Changed remark'] : row));
const FILE_A2 = () => csv([HEAD_A, ...ROWS_A2, ['10-08-2025', '11:00', 'CHK', 'New visitor', '9876500003', '', '']], 'chk-register-aug-v2.csv');
const HEAD_B = ['S.No', 'Date', 'Mobile', 'Name'];
const FILE_B = () => csv([HEAD_B, ['1', '11-08-2025', '9876500004', 'Serial one'], ['2', '11-08-2025', '9876500005', 'Serial two'],
    ['3', '11-08-2025', '', 'Serial no mobile']], 'chk-register-serial.csv');
const MAPPING_B = { visit_date: 'Date', register_serial: 'S.No', visitor_mobile: 'Mobile', visitor_name: 'Name' };
const FILE_D = () => csv([HEAD_A, ['12-08-2025', '11:00', 'DLK', 'Delhi walk-in', '9876500010', '0012', '']], 'dlk-register.csv');
/* One register uploaded with the serial mapped and without it (OQ-03: the
   serial refines the identity only when the sheet has one). */
const HEAD_S = ['S.No', 'Date', 'Mobile', 'Name'];
const FILE_JUNE = () => csv([HEAD_S,
    ['1', '02-06-2025', '9876511111', 'June one'],
    ['2', '02-06-2025', '9876511112', 'June two'],
    ['3', '02-06-2025', '9876511111', 'June one again'],     // serial rule: a second visit; mobile rule: a duplicate
    ['4', '03-06-2025', '', 'June serial only']], 'chk-june.csv');   // serial rule only
const JULY_ROWS = [['1', '07-07-2025', '9876522221', 'July one'], ['2', '07-07-2025', '9876522222', 'July two'], ['3', '07-07-2025', '9876522221', 'July one again']];
const FILE_JULY = () => csv([HEAD_S, ...JULY_ROWS], 'chk-july.csv');
const FILE_JULY_MORE = () => csv([HEAD_S, ...JULY_ROWS, ['4', '08-07-2025', '9876522223', 'July new']], 'chk-july-v2.csv');
const SERIAL_ON = { visit_date: 'Date', register_serial: 'S.No', visitor_mobile: 'Mobile', visitor_name: 'Name' };
const SERIAL_OFF = { ...SERIAL_ON, register_serial: null };
/* DLK imports with a gap and a batch across a month end. */
const HEAD_V = ['Date', 'Mobile', 'Name'];
const FILE_DLK_EARLY_SEP = () => csv([HEAD_V, ['01-09-2025', '9876533331', 'Sep one'], ['02-09-2025', '9876533332', 'Sep two']], 'dlk-sep-a.csv');
const FILE_DLK_LATE_SEP = () => csv([HEAD_V, ['25-09-2025', '9876533333', 'Sep three'], ['30-09-2025', '9876533334', 'Sep four'],
    ['03-10-2025', '9876533335', 'Oct one']], 'dlk-sep-b.csv');
const MAPPING_V = { visit_date: 'Date', visitor_mobile: 'Mobile', visitor_name: 'Name' };

test('disposable PostgreSQL: staged, idempotent publish on visit_key; re-upload inserts 0; failed publish leaves prior visits intact; scoped history and metrics', {
    skip: disposable.skip,
    timeout: 300000,
}, async (t) => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalLog = console.log;
    try {
        console.log = () => {};
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA inventory; CREATE SCHEMA collections;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, name VARCHAR(120) NOT NULL,
                city TEXT, state VARCHAR(80), is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE inventory.stock_snapshots (_branch_id INTEGER, snapshot_date DATE);
            CREATE TABLE collections.daily_performance (_branch_id INTEGER, collection_date DATE);`);
        // Production DDL in migrate.js order; the roster view has NO is_active filter.
        for (const file of ['../db/sales-schema.sql', '../db/payments-schema.sql', '../db/payments-views.sql', '../db/crm-schema.sql',
            '../db/migrations/2026_09_22_reception_visits.sql', '../db/kitty-schema.sql', '../db/migrations/2026_08_19_branch_roster.sql']) {
            await db.query(await sqlFile(file));
        }
        await db.query(`CREATE TABLE sales.transactions_fixture PARTITION OF sales.transactions DEFAULT;
            CREATE TABLE payments.collections_fixture PARTITION OF payments.collections DEFAULT;`);
        await db.query(SEED_SQL);
        await db.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        const customersBefore = (await db.query(CUSTOMERS_CHECKSUM_SQL)).rows[0].sum;
        const batchCount = async () => (await db.query('SELECT COUNT(*)::int AS n FROM crm.walkin_import_batches')).rows[0].n;
        const visits = async () => (await db.query(VISITS_CHECKSUM_SQL)).rows[0];

        await t.test('the migration re-applies as a no-op; tables, indexes, CHECKs and the no-update trigger exist', async () => {
            await db.query(await sqlFile('../db/migrations/2026_09_22_reception_visits.sql'));
            await db.query(await sqlFile('../db/migrations/2026_09_22_reception_visits.sql'));
            const indexes = (await db.query(`SELECT tablename, indexname FROM pg_indexes WHERE schemaname = 'crm'
                 AND tablename IN ('walkin_visits','walkin_import_batches') ORDER BY tablename, indexname`)).rows.map((row) => row.indexname);
            assert.deepEqual(indexes, ['idx_walkin_import_batches_coverage', 'idx_walkin_import_batches_history', 'ux_walkin_import_batches_open_staging',
                'ux_walkin_import_batches_publish_request', 'ux_walkin_import_batches_stage_request', 'walkin_import_batches_pkey',
                'idx_walkin_visits_batch', 'idx_walkin_visits_branch_date', 'idx_walkin_visits_customer', 'ux_walkin_visits_visit_key', 'walkin_visits_pkey']);
            const objects = (await db.query(`SELECT
                (SELECT COUNT(*)::int FROM pg_constraint WHERE conrelid = 'crm.walkin_import_batches'::regclass AND contype = 'c') AS batch_checks,
                (SELECT COUNT(*)::int FROM pg_constraint WHERE conrelid = 'crm.walkin_visits'::regclass AND contype = 'c') AS visit_checks,
                (SELECT COUNT(*)::int FROM pg_trigger WHERE tgrelid = 'crm.walkin_visits'::regclass AND NOT tgisinternal) AS triggers`)).rows[0];
            assert.deepEqual(objects, { batch_checks: 9, visit_checks: 4, triggers: 1 });
            assert.equal(await batchCount(), 0);
        });

        await t.test('preview persists nothing, reports row errors and keeps the leading-zero mobile', async () => {
            const preview = await svc.previewImport({ user: BM7, file: FILE_A(), branchId: 7 });
            assert.equal(preview.storage, 'ok');
            assert.equal(preview.persisted, false);
            assert.deepEqual(preview.counts, { total_rows: 12, valid_rows: 7, error_rows: 4, warning_rows: 2, duplicate_in_file: 1,
                customer_linked: 3, already_imported: 0, already_imported_other_rule: 0, new_visits: 7 });
            const errors = preview.issues.filter((issue) => issue.severity === 'error');
            assert.deepEqual(errors.map((issue) => [issue.row, issue.field]), [[7, 'visit_date'], [8, 'showroom_code'], [9, 'showroom_code'], [12, 'visitor_mobile']]);
            assert.equal(errors[1].message, 'Unknown showroom code "XYZ".');
            assert.equal(preview.sample_rows[0].visitor_mobile, '09000000001');
            assert.equal(preview.sample_rows[0].status, 'new');
            assert.deepEqual([await batchCount(), (await visits()).n], [0, 0], 'nothing persisted');
        });

        let batchA;
        await t.test('staging replays by request key, refuses a reused key with another payload and reuses an identical open staging', async () => {
            const staged = await svc.stageImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify(MAPPING_A), requestKey: key('stage-a') });
            assert.deepEqual([staged.replayed, staged.reused], [false, false]);
            batchA = staged.batch;
            assert.equal(batchA.status, 'staged');
            assert.deepEqual(batchA.counts, { total_rows: 12, valid_rows: 7, error_rows: 4, warning_rows: 2, duplicate_in_file: 1,
                already_imported_at_stage: 0, customer_linked_rows: 3, inserted_rows: null, skipped_existing_rows: null, linked_inserted_rows: null });
            assert.deepEqual([batchA.first_visit_date, batchA.last_visit_date, batchA.identity_rule], ['2025-08-05', '2025-08-08', 'showroom_date_mobile']);
            assert.deepEqual(batchA.uploaded_by, { type: 'employee', name: 'Synthetic manager', role: 'branch_manager' });
            assert.equal((await visits()).n, 0, 'staging adds no visit');
            const replay = await svc.stageImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify(MAPPING_A), requestKey: key('stage-a') });
            assert.deepEqual([replay.replayed, replay.batch.id], [true, batchA.id]);
            await assert.rejects(svc.stageImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify({ ...MAPPING_A, outcome: null }),
                requestKey: key('stage-a') }), { status: 409, errorCode: 'request_key_reused' });
            const reused = await svc.stageImport({ user: ADMIN, file: FILE_A(), branchId: '7', mapping: JSON.stringify(MAPPING_A), requestKey: key('stage-a-again') });
            assert.deepEqual([reused.reused, reused.batch.id], [true, batchA.id]);
            assert.equal(await batchCount(), 1);
            const detail = await svc.importDetail({ user: BM7, batchId: batchA.id });
            assert.deepEqual([detail.issues.total, detail.issues.perPage, detail.issues.rows[0].row], [7, PAGINATION_PAGE_SIZE, 6]);
        });

        let visitsAfterA;
        await t.test('publish inserts each valid visit once, links only exact customer codes, and replays by request key', async () => {
            const published = await svc.publishImport({ user: BM7, batchId: batchA.id, requestKey: key('publish-a') });
            assert.equal(published.replayed, false);
            assert.equal(published.batch.status, 'published');
            assert.deepEqual([published.batch.counts.inserted_rows, published.batch.counts.skipped_existing_rows, published.batch.counts.linked_inserted_rows], [7, 0, 3]);
            assert.deepEqual(published.batch.published_by, { type: 'employee', name: 'Synthetic manager', role: 'branch_manager' });
            const stored = (await db.query(`SELECT v.source_row, v.visitor_mobile, v.mobile_last10, v.customer_code, c.unique_customer_id, v.visit_at
                  FROM crm.walkin_visits v LEFT JOIN crm.customers c ON c.id = v.customer_id ORDER BY v.source_row`)).rows;
            assert.deepEqual(stored.map((row) => row.source_row), [2, 3, 4, 5, 6, 11, 13]);
            assert.deepEqual(stored.slice(0, 5).map((row) => [row.visitor_mobile, row.customer_code, row.unique_customer_id]), [
                ['09000000001', '0012', '7/0012'], ['9000000099', '0099', '7/0099'], ['9000000012', '12', '7/12'],
                ['9876500000', null, null], ['9876500001', '555', null],
            ]);
            assert.equal(stored[0].visit_at.toISOString(), '2025-08-05T05:45:00.000Z', '11:15 IST');
            assert.equal((await db.query('SELECT staged_rows FROM crm.walkin_import_batches WHERE id = $1', [batchA.id])).rows[0].staged_rows, null);
            const replay = await svc.publishImport({ user: BM7, batchId: batchA.id, requestKey: key('publish-a') });
            assert.equal(replay.replayed, true);
            assert.deepEqual(replay.batch.counts, published.batch.counts);
            await assert.rejects(svc.publishImport({ user: ADMIN, batchId: batchA.id, requestKey: key('publish-a-other') }),
                { status: 409, errorCode: 'batch_already_published' });
            await assert.rejects(svc.discardImport({ user: ADMIN, batchId: batchA.id }), { status: 409, errorCode: 'batch_already_published' });
            visitsAfterA = await visits();
            assert.equal(visitsAfterA.n, 7);
            await assert.rejects(db.query("UPDATE crm.walkin_visits SET visitor_name = 'x' WHERE source_row = 2"), { code: '55000' }, 'visits are never updated');
        });

        await t.test('re-uploading the same file inserts 0 and the history shows both batches; a changed re-upload never overwrites a visit', async () => {
            const preview = await svc.previewImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify(MAPPING_A) });
            assert.deepEqual([preview.counts.already_imported, preview.counts.already_imported_other_rule, preview.counts.new_visits], [7, 0, 0]);
            assert.ok(preview.sample_rows.every((row) => row.status === 'already_imported'));
            const again = await svc.stageImport({ user: BM7, file: FILE_A(), branchId: '7', mapping: JSON.stringify(MAPPING_A), requestKey: key('stage-a2') });
            assert.deepEqual([again.reused, again.replayed], [false, false], 'a published file stages as a new batch');
            assert.notEqual(again.batch.id, batchA.id);
            assert.equal(again.batch.counts.already_imported_at_stage, 7);
            await assert.rejects(svc.publishImport({ user: BM7, batchId: again.batch.id, requestKey: key('publish-a') }),
                { status: 409, errorCode: 'request_key_reused' }, 'a publish key belongs to one batch');
            const published = await svc.publishImport({ user: BM7, batchId: again.batch.id, requestKey: key('publish-a2') });
            assert.deepEqual([published.batch.counts.inserted_rows, published.batch.counts.skipped_existing_rows], [0, 7]);
            assert.deepEqual(await visits(), visitsAfterA, 'no visit added or changed');
            const history = await svc.listImports({ user: BM7 });
            assert.deepEqual(history.rows.map((row) => [row.id, row.file_name, row.status, row.counts.inserted_rows]), [
                [again.batch.id, 'chk-register-aug.csv', 'published', 0],
                [batchA.id, 'chk-register-aug.csv', 'published', 7],
            ]);
            assert.deepEqual([history.total, history.page, history.perPage, history.pages], [2, 1, PAGINATION_PAGE_SIZE, Math.ceil(2 / PAGINATION_PAGE_SIZE)]);

            const changed = await svc.stageImport({ user: BM7, file: FILE_A2(), branchId: '7', mapping: JSON.stringify(MAPPING_A), requestKey: key('stage-a3') });
            const changedPublished = await svc.publishImport({ user: BM7, batchId: changed.batch.id, requestKey: key('publish-a3') });
            assert.deepEqual([changedPublished.batch.counts.inserted_rows, changedPublished.batch.counts.skipped_existing_rows], [1, 7]);
            const asha = (await db.query("SELECT visitor_name, outcome, batch_id FROM crm.walkin_visits WHERE visit_key = 'v1|7|2025-08-05|m:9000000001'")).rows[0];
            assert.deepEqual([asha.visitor_name, asha.outcome, String(asha.batch_id)], ['Asha Synthetic', 'Bought a chain', batchA.id], 'the first import stays');
        });

        await t.test('a failed publish rolls back completely, leaves prior visits intact, marks the batch failed and can be retried', async () => {
            const before = await visits();
            const staged = await svc.stageImport({ user: BM7, file: FILE_B(), branchId: '7', mapping: JSON.stringify(MAPPING_B), requestKey: key('stage-b') });
            assert.deepEqual([staged.batch.identity_rule, staged.batch.counts.valid_rows], ['showroom_date_mobile_serial', 3]);
            await db.query(`UPDATE crm.walkin_import_batches SET staged_rows = jsonb_set(staged_rows, '{1,visit_date}', '"2025-02-30"') WHERE id = $1`, [staged.batch.id]);
            await assert.rejects(svc.publishImport({ user: BM7, batchId: staged.batch.id, requestKey: key('publish-b') }),
                (error) => error.status === 500 && error.errorCode === 'publish_failed' && error.message === svc.PUBLISH_FAILED_MESSAGE);
            assert.deepEqual(await visits(), before, 'prior visits intact, nothing from the failed file');
            const failed = (await svc.importDetail({ user: BM7, batchId: staged.batch.id })).batch;
            assert.deepEqual([failed.status, failed.publish_attempts, failed.failure], ['failed', 1, svc.PUBLISH_FAILED_MESSAGE]);
            assert.equal((await db.query('SELECT failure_code FROM crm.walkin_import_batches WHERE id = $1', [staged.batch.id])).rows[0].failure_code, '22008');
            const res = fakeResponse();
            await quietly(() => ctrl.postPublish({ user: BM7, params: { batchId: staged.batch.id }, body: { requestKey: key('publish-b') } }, res));
            assert.deepEqual([res.statusCode, res.body], [500, { message: svc.PUBLISH_FAILED_MESSAGE }]);

            await db.query(`UPDATE crm.walkin_import_batches SET staged_rows = jsonb_set(staged_rows, '{1,visit_date}', '"2025-08-11"') WHERE id = $1`, [staged.batch.id]);
            const retried = await svc.publishImport({ user: BM7, batchId: staged.batch.id, requestKey: key('publish-b') });
            assert.deepEqual([retried.batch.status, retried.batch.counts.inserted_rows, retried.batch.publish_attempts], ['published', 3, 3]);
            const serialVisit = (await db.query("SELECT visitor_mobile, mobile_last10, source_serial FROM crm.walkin_visits WHERE visit_key = 'v1|7|2025-08-11|m:|s:3'")).rows[0];
            assert.deepEqual(serialVisit, { visitor_mobile: null, mobile_last10: null, source_serial: '3' });
        });

        await t.test('the same register with the serial mapped and unmapped imports each visit once, in either order (brief §23, OQ-03)', async () => {
            const before = await visits();
            /* Serial mapped, then unmapped. Both are staged before either is
               published, so the publish statement itself must skip them. */
            const suggested = await svc.previewImport({ user: BM7, file: FILE_JUNE(), branchId: '7' });
            assert.deepEqual([suggested.mapping.register_serial, suggested.identity_rule], ['S.No', 'showroom_date_mobile_serial'], 'S.No is pre-selected');
            const withSerial = await svc.stageImport({ user: BM7, file: FILE_JUNE(), branchId: '7', mapping: JSON.stringify(SERIAL_ON), requestKey: key('stage-june-s') });
            const withoutSerial = await svc.stageImport({ user: BM7, file: FILE_JUNE(), branchId: '7', mapping: JSON.stringify(SERIAL_OFF), requestKey: key('stage-june-m') });
            assert.deepEqual([withSerial.batch.counts.valid_rows, withoutSerial.batch.counts.valid_rows, withoutSerial.batch.counts.already_imported_at_stage], [4, 2, 0]);
            const first = await svc.publishImport({ user: BM7, batchId: withSerial.batch.id, requestKey: key('publish-june-s') });
            assert.equal(first.batch.counts.inserted_rows, 4);
            const second = await svc.publishImport({ user: BM7, batchId: withoutSerial.batch.id, requestKey: key('publish-june-m') });
            assert.deepEqual([second.batch.counts.inserted_rows, second.batch.counts.skipped_existing_rows], [0, 2], 'no visit inserted twice');
            const again = await svc.previewImport({ user: BM7, file: FILE_JUNE(), branchId: '7', mapping: JSON.stringify(SERIAL_OFF) });
            assert.deepEqual([again.counts.already_imported, again.counts.already_imported_other_rule, again.counts.new_visits], [2, 2, 0]);
            assert.ok(again.sample_rows.every((row) => row.status === 'already_imported_other_rule'));
            const june = await svc.visitMetrics({ user: ADMIN, from: '2025-06-01', to: '2025-06-30', branchIds: '7' });
            assert.deepEqual([june.totals.visits, june.totals.distinct_visitors, june.totals.unidentified_visits], [4, 2, 1], 'June counts the serial import once');

            /* Serial unmapped first, then mapped: the serial rows are held by
               the mobile-rule visits; a genuinely new visit still imports. */
            const mobileFirst = await svc.stageImport({ user: BM7, file: FILE_JULY(), branchId: '7', mapping: JSON.stringify(SERIAL_OFF), requestKey: key('stage-july-m') });
            assert.equal((await svc.publishImport({ user: BM7, batchId: mobileFirst.batch.id, requestKey: key('publish-july-m') })).batch.counts.inserted_rows, 2);
            const serialPreview = await svc.previewImport({ user: BM7, file: FILE_JULY(), branchId: '7', mapping: JSON.stringify(SERIAL_ON) });
            assert.deepEqual([serialPreview.counts.valid_rows, serialPreview.counts.already_imported, serialPreview.counts.already_imported_other_rule, serialPreview.counts.new_visits],
                [3, 3, 3, 0]);
            const serialSecond = await svc.stageImport({ user: BM7, file: FILE_JULY(), branchId: '7', mapping: JSON.stringify(SERIAL_ON), requestKey: key('stage-july-s') });
            assert.equal(serialSecond.batch.counts.already_imported_at_stage, 3);
            const serialPublished = await svc.publishImport({ user: BM7, batchId: serialSecond.batch.id, requestKey: key('publish-july-s') });
            assert.deepEqual([serialPublished.batch.counts.inserted_rows, serialPublished.batch.counts.skipped_existing_rows], [0, 3]);
            const more = await svc.stageImport({ user: BM7, file: FILE_JULY_MORE(), branchId: '7', mapping: JSON.stringify(SERIAL_ON), requestKey: key('stage-july-s2') });
            const morePublished = await svc.publishImport({ user: BM7, batchId: more.batch.id, requestKey: key('publish-july-s2') });
            assert.deepEqual([morePublished.batch.counts.inserted_rows, morePublished.batch.counts.skipped_existing_rows], [1, 3], 'only the new visit is added');
            const july = await svc.visitMetrics({ user: ADMIN, from: '2025-07-01', to: '2025-07-31', branchIds: '7' });
            assert.deepEqual([july.totals.visits, july.totals.distinct_visitors], [3, 3]);
            assert.equal((await visits()).n, before.n + 4 + 2 + 1);
        });

        let batchD;
        await t.test('discard, closed showroom refusal and branch-manager scope', async () => {
            batchD = (await svc.stageImport({ user: ADMIN, file: FILE_D(), branchId: '8', mapping: JSON.stringify(MAPPING_A), requestKey: key('stage-d') })).batch;
            assert.equal(batchD.counts.customer_linked_rows, 1, 'DLK has its own customer 0012');
            await assert.rejects(svc.importDetail({ user: BM7, batchId: batchD.id }), { status: 404 });
            await assert.rejects(svc.publishImport({ user: BM7, batchId: batchD.id, requestKey: key('publish-d-bm') }), { status: 404 });
            await assert.rejects(svc.discardImport({ user: BM7, batchId: batchD.id }), { status: 404 });
            assert.ok((await svc.listImports({ user: BM7 })).rows.every((row) => row.branch_id === 7), 'a branch manager sees only their showroom');
            assert.equal((await svc.listImports({ user: ADMIN, branchId: '8' })).total, 1);
            assert.equal((await svc.listImports({ user: ADMIN, status: 'staged' })).total, 1);
            const discarded = await svc.discardImport({ user: ADMIN, batchId: batchD.id });
            assert.deepEqual([discarded.batch.status, discarded.replayed, discarded.batch.discarded_by_name], ['discarded', false, 'Synthetic admin']);
            assert.equal((await svc.discardImport({ user: ADMIN, batchId: batchD.id })).replayed, true);
            await assert.rejects(svc.publishImport({ user: ADMIN, batchId: batchD.id, requestKey: key('publish-d') }), { status: 409, errorCode: 'batch_discarded' });
            await assert.rejects(svc.stageImport({ user: ADMIN, file: FILE_D(), branchId: '12', mapping: JSON.stringify(MAPPING_A), requestKey: key('stage-closed') }),
                { status: 400, errorCode: 'showroom_not_active' });
            await assert.rejects(svc.publishImport({ user: ADMIN, batchId: '999999', requestKey: key('publish-missing') }), { status: 404 });
            const options = await svc.visitOptions({ user: BM7 });
            assert.deepEqual(options.showrooms.map((row) => row.code), ['CHK']);
            assert.deepEqual((await svc.visitOptions({ user: ADMIN })).showrooms.map((row) => row.code), ['CHK', 'DLK', 'NEW', 'WHS'], 'active roster only');
        });

        await t.test('metrics: visits vs distinct visitors, coverage as No data (never 0), same-day and 7-day conversion by exact link, Kitty separate', async () => {
            const august = await svc.visitMetrics({ user: ADMIN, from: '2025-08-01', to: '2025-08-31' });
            assert.equal(august.storage, 'ok');
            assert.deepEqual(august.showrooms.map((row) => [row.code, row.state, row.visits, row.distinct_visitors]), [
                ['CHK', 'partial', 11, 9], ['DLK', 'no_import', null, null], ['NEW', 'not_open', null, null], ['WHS', 'not_expected', null, null],
            ], 'the closed showroom without visits is not listed; DLK (discarded only) has no data; the warehouse is not expected');
            const chk = august.showrooms[0];
            assert.deepEqual([chk.unidentified_visits, chk.linked_visits, chk.imported_from, chk.imported_through, chk.published_batches],
                [1, 3, '2025-08-05', '2025-08-11', 4], 'in-period coverage; the June and July imports are not counted');
            assert.deepEqual(chk.coverage, {
                expected_from: '2025-08-01', expected_through: '2025-08-31', expected_days: 31, covered_days: 7,
                ranges: [{ from: '2025-08-05', through: '2025-08-11' }],
                gaps: [{ from: '2025-08-01', through: '2025-08-04' }, { from: '2025-08-12', through: '2025-08-31' }],
            });
            assert.deepEqual(chk.conversion, {
                linked_visits: 3,
                same_day: { converted: 1, eligible: 3, open: 0, rate: 33.3 },
                seven_day: { converted: 2, eligible: 3, open: 0, rate: 66.7 },
                kitty_same_day: { converted: 1, eligible: 3, open: 0, rate: 33.3 },
                kitty_seven_day: { converted: 1, eligible: 3, open: 0, rate: 33.3 },
            });
            assert.deepEqual({ ...august.totals, conversion: undefined }, {
                visits: 11, distinct_visitors: 9, unidentified_visits: 1, linked_visits: 3, coverage: 'partial',
                covered_showrooms: 0, partial_showrooms: ['CHK'], expected_showrooms: 2, missing_showrooms: ['DLK'],
                not_expected_showrooms: ['WHS'], conversion: undefined,
            });
            assert.deepEqual(august.totals.conversion, chk.conversion);
            assert.deepEqual(august.kpis, { walkin_visits: 11, walkin_distinct_visitors: 9, walkin_coverage: 'partial' });
            assert.equal(august.basis.purchase, 'observed_qualifying_mis_definition');

            const january = await svc.visitMetrics({ user: ADMIN, from: '2025-01-01', to: '2025-01-31' });
            assert.deepEqual(january.showrooms.map((row) => [row.code, row.state, row.visits]),
                [['CHK', 'no_import', null], ['DLK', 'no_import', null], ['NEW', 'not_open', null], ['WHS', 'not_expected', null]]);
            assert.deepEqual([january.totals.visits, january.kpis.walkin_visits, january.kpis.walkin_coverage], [null, null, 'none'],
                'a period without imports is No data, never 0');

            const manager = await svc.visitMetrics({ user: BM7, from: '2025-08-01', to: '2025-08-31' });
            assert.deepEqual(manager.showrooms.map((row) => [row.code, row.visits, row.conversion]), [['CHK', 11, null]]);
            assert.deepEqual([manager.conversion_visible, manager.totals.conversion], [false, null]);
            assert.match(manager.conversion_note, /admin and above/);
            const one = await svc.visitMetrics({ user: OWNER, from: '2025-08-06', to: '2025-08-06', branchIds: '7' });
            assert.deepEqual([one.showrooms[0].state, one.totals.coverage, one.kpis.walkin_coverage], ['covered', 'complete', 'complete']);
            assert.deepEqual([one.totals.visits, one.totals.conversion.same_day.converted, one.totals.conversion.kitty_same_day.converted], [3, 0, 1]);
        });

        await t.test('coverage inside the period: a gap between imports and a batch across a month end are partial, never complete', async () => {
            for (const [file, label] of [[FILE_DLK_EARLY_SEP, 'sep-a'], [FILE_DLK_LATE_SEP, 'sep-b']]) {
                const staged = await svc.stageImport({ user: ADMIN, file: file(), branchId: '8', mapping: JSON.stringify(MAPPING_V), requestKey: key(`stage-dlk-${label}`) });
                await svc.publishImport({ user: ADMIN, batchId: staged.batch.id, requestKey: key(`publish-dlk-${label}`) });
            }
            const september = await svc.visitMetrics({ user: ADMIN, from: '2025-09-01', to: '2025-09-30' });
            const dlk = september.showrooms.find((row) => row.code === 'DLK');
            assert.deepEqual([dlk.state, dlk.visits, dlk.imported_from, dlk.imported_through, dlk.published_batches], ['partial', 4, '2025-09-01', '2025-09-30', 2],
                'imported through the period end, not the all-time 03-Oct');
            assert.deepEqual([dlk.coverage.covered_days, dlk.coverage.expected_days, dlk.coverage.ranges, dlk.coverage.gaps], [8, 30,
                [{ from: '2025-09-01', through: '2025-09-02' }, { from: '2025-09-25', through: '2025-09-30' }],
                [{ from: '2025-09-03', through: '2025-09-24' }]]);
            assert.deepEqual([september.showrooms.find((row) => row.code === 'CHK').state, september.totals.visits, september.totals.coverage,
                september.totals.partial_showrooms, september.totals.missing_showrooms, september.totals.not_expected_showrooms, september.kpis.walkin_coverage],
            ['no_import', 4, 'partial', ['DLK'], ['CHK'], ['WHS'], 'partial']);

            const october = await svc.visitMetrics({ user: ADMIN, from: '2025-10-01', to: '2025-10-31', branchIds: '8' });
            assert.deepEqual([october.showrooms[0].state, october.showrooms[0].visits, october.showrooms[0].coverage.ranges, october.showrooms[0].coverage.gaps],
                ['partial', 1, [{ from: '2025-10-01', through: '2025-10-03' }], [{ from: '2025-10-04', through: '2025-10-31' }]]);
            assert.equal(october.kpis.walkin_coverage, 'partial');

            const straddle = await svc.visitMetrics({ user: ADMIN, from: '2025-09-25', to: '2025-10-03', branchIds: '8' });
            assert.deepEqual([straddle.showrooms[0].state, straddle.showrooms[0].visits, straddle.showrooms[0].coverage.ranges, straddle.totals.coverage],
                ['covered', 3, [{ from: '2025-09-25', through: '2025-10-03' }], 'complete'], 'a batch across the month end covers both months');
        });

        await t.test('crm.customers is unchanged by every preview, stage and publish', async () => {
            assert.equal((await db.query(CUSTOMERS_CHECKSUM_SQL)).rows[0].sum, customersBefore);
        });
    } finally {
        console.log = originalLog;
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});
