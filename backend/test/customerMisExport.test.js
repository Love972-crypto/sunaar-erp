import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Writable } from 'node:stream';
import { pool } from '../src/config/db.js';
import { openCustomerMisExport } from '../src/services/customerMis.service.js';
import { exportCustomerMis } from '../src/controllers/customerMis.controller.js';
import { rowsToCsv } from '../src/services/bulkImport.service.js';

const CEO = { role: 'super_admin' };
const PERIOD = { from: '2026-09-01', to: '2026-09-10', now: new Date('2026-09-11T08:00:00Z') };
test.after(async () => { await pool.end(); });

const mockClient = ({ batches = [], roster = [{ id: 7 }], failDeclare = false } = {}) => {
    const calls = [];
    const releases = [];
    return {
        calls, releases,
        query: async (sql, params) => {
            calls.push({ sql, params });
            if (sql.startsWith('SELECT id')) return { rows: roster };
            if (sql.startsWith('DECLARE') && failDeclare) throw new Error('private SQL connection details');
            if (sql.startsWith('FETCH')) return { rows: batches.shift() || [] };
            return { rows: [] };
        },
        release: (destroy) => { releases.push(destroy); },
    };
};

class Response extends Writable {
    constructor({ disconnect = false } = {}) {
        super({ highWaterMark: 1 });
        this.headers = {};
        this.parts = [];
        this.headersSent = false;
        this.disconnect = disconnect;
        this.on('error', () => {});
    }
    setHeader(key, value) { this.headers[key] = value; }
    status(status) { this.statusCode = status; return this; }
    json(body) { this.body = body; this.end(JSON.stringify(body)); }
    _write(chunk, encoding, callback) {
        this.headersSent = true;
        this.parts.push(chunk.toString());
        setImmediate(() => {
            if (this.disconnect) this.destroy();
            callback();
        });
    }
}

test('CSV defaults stay compatible; typed signed decimals stay exact and strict text guards formulas', () => {
    const columns = [{ key: 'name', header: 'Name' }, { key: 'amount', header: 'Amount' }];
    assert.equal(rowsToCsv([{ name: '=FORMULA()', amount: -12 }], columns), "Name,Amount\r\n'=FORMULA(),'-12");
    const typed = [{ key: 'name' }, { key: 'amount', type: 'number' }, { key: 'missing' }];
    assert.equal(rowsToCsv([{ name: '  =FORMULA()', amount: '-1234567890123456789.1234', missing: null }], typed,
        { includeHeader: false, strictText: true }), "'  =FORMULA(),-1234567890123456789.1234,");
    assert.equal(rowsToCsv([{ name: 'A, "B"\nC', amount: '=FORMULA()' }], typed,
        { includeHeader: false, strictText: true }), '"A, ""B""\nC",\'=FORMULA(),');
    for (const name of ['\tcommand', '\ncommand', ' \t@command', '\uFEFF-command']) {
        assert.ok(rowsToCsv([{ name }], [{ key: 'name' }], { includeHeader: false, strictText: true }).includes("'"));
    }
});

test('export denies non-CEO and malformed filters before opening any connection', async () => {
    const original = pool.connect;
    let connections = 0;
    try {
        pool.connect = async () => { connections += 1; throw new Error('must not connect'); };
        for (const role of [undefined, 'admin', 'branch_manager', 'user']) {
            await assert.rejects(openCustomerMisExport({ user: role ? { role } : undefined, ...PERIOD }),
                (error) => error.status === 403);
        }
        await assert.rejects(openCustomerMisExport({ user: CEO, ...PERIOD, branchIds: '7,0' }),
            (error) => error.status === 400);
        assert.equal(connections, 0);
    } finally { pool.connect = original; }
});

test('full export uses the shared filtered cohort in a read-only snapshot and never applies page limits', async () => {
    const original = pool.connect;
    const client = mockClient({ roster: [{ id: 7 }, { id: 8 }], batches: [[{ customer_id: 'A' }]] });
    try {
        pool.connect = async () => client;
        const report = await openCustomerMisExport({ user: CEO, ...PERIOD,
            branchIds: '7,8,7', q: 'A_%', rso: 'unassigned', segment: 'no_purchase', page: 'bad ignored page' });
        assert.match(client.calls[0].sql, /REPEATABLE READ READ ONLY/);
        assert.ok(client.calls.some(({ sql }) => /statement_timeout='30000ms'/.test(sql)));
        assert.ok(client.calls.some(({ sql }) => /idle_in_transaction_session_timeout='60000ms'/.test(sql)));
        const declaration = client.calls.find(({ sql }) => sql.startsWith('DECLARE'));
        assert.match(declaration.sql, /shared filtered facts/);
        assert.match(declaration.sql, /FROM filtered f/);
        // $14 is the page placeholder: the export must never be page-limited.
        assert.doesNotMatch(declaration.sql, /LIMIT 15|OFFSET|\$14/);
        assert.deepEqual(declaration.params, ['2026-09-01', '2026-09-10', '2026-09-11', [7, 8],
            ['unassigned'], '%A\\_\\%%', 'no_purchase', null, null, null, null, null, null]);
        assert.equal(report.metadata.filter_branch_id, '7,8');
        assert.equal(report.metadata.filter_query, 'A_%');
        assert.equal((await report.readBatch()).length, 1);
        assert.deepEqual(await report.readBatch(), []);
        assert.equal(client.calls.filter(({ sql }) => sql === 'FETCH FORWARD 1000 FROM customer_mis_export_cursor').length, 2);
        await report.close();
        await report.close();
        report.cancel();
        assert.equal(client.calls.at(-1).sql, 'ROLLBACK');
        assert.deepEqual(client.releases, [false]);
    } finally { pool.connect = original; }
});

test('unknown selected branches and setup errors rollback and release; cancellation destroys the dedicated connection', async () => {
    const original = pool.connect;
    try {
        const missing = mockClient();
        pool.connect = async () => missing;
        await assert.rejects(openCustomerMisExport({ user: CEO, ...PERIOD, branchIds: '7,8' }),
            (error) => error.status === 400);
        assert.equal(missing.calls.at(-1).sql, 'ROLLBACK');
        assert.deepEqual(missing.releases, [false]);
        const failed = mockClient({ failDeclare: true });
        pool.connect = async () => failed;
        await assert.rejects(openCustomerMisExport({ user: CEO, ...PERIOD }), /private SQL/);
        assert.equal(failed.calls.at(-1).sql, 'ROLLBACK');
        assert.deepEqual(failed.releases, [false]);
        const cancelled = mockClient();
        pool.connect = async () => cancelled;
        const report = await openCustomerMisExport({ user: CEO, ...PERIOD });
        report.cancel();
        report.cancel();
        await report.close();
        assert.deepEqual(await report.readBatch(), []);
        assert.deepEqual(cancelled.releases, [true]);
    } finally { pool.connect = original; }
});

test('controller streams beyond page and batch boundaries with one CSV header and backpressure', async () => {
    const original = pool.connect;
    const rows = Array.from({ length: 1001 }, (_, i) => ({
        customer_id: `C${i}`, customer_name: i === 0 ? '  =FORMULA()' : 'Synthetic',
        mobile: '00123456789', period_net: '-1234567890123456789.1234',
    }));
    const client = mockClient({ batches: [rows.slice(0, 1000), rows.slice(1000)] });
    const res = new Response();
    try {
        pool.connect = async () => client;
        const finished = once(res, 'finish');
        await exportCustomerMis({ user: CEO, query: { from: PERIOD.from, to: PERIOD.to, branchIds: '7', page: '99' } }, res);
        await finished;
        const csv = res.parts.join('');
        assert.ok(csv.startsWith('\uFEFFPeriod from,Period to,'));
        assert.equal(csv.split('\r\n').filter(Boolean).length, 1002);
        assert.equal(csv.match(/Period from/g).length, 1);
        assert.ok(csv.includes(",'  =FORMULA(),00123456789,"));
        assert.ok(csv.includes(',-1234567890123456789.1234,'));
        assert.ok(csv.includes(',C1000,'));
        assert.equal(res.headers['Cache-Control'], 'no-store');
        assert.match(res.headers['Content-Disposition'], /customer-mis-2026-09-01-to-2026-09-10.csv/);
        assert.deepEqual(client.releases, [false]);
    } finally { pool.connect = original; }
});

test('controller destroys a cursor when the consumer disconnects and sanitizes initialization errors', async () => {
    const original = pool.connect;
    try {
        const client = mockClient();
        pool.connect = async () => client;
        const res = new Response({ disconnect: true });
        await exportCustomerMis({ user: CEO, query: { from: PERIOD.from, to: PERIOD.to } }, res);
        assert.deepEqual(client.releases, [true]);
        const failed = mockClient({ failDeclare: true });
        pool.connect = async () => failed;
        const errorResponse = new Response();
        await exportCustomerMis({ user: CEO, query: { from: PERIOD.from, to: PERIOD.to } }, errorResponse);
        assert.equal(errorResponse.statusCode, 500);
        assert.deepEqual(errorResponse.body, { message: 'Customer export could not be prepared. Try again.' });
        assert.deepEqual(failed.releases, [false]);
    } finally { pool.connect = original; }
});
