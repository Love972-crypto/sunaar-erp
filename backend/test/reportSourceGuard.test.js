/* Offline regression: a procedure may PRINT a linked-server error and still
 * resolve with rows. Those rows must never authorize sales replacement. */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { executeCompleteReport } from '../src/lib/reportSourceGuard.js';

const requestFor = ({ result = { recordset: [{}] }, infos = [], error } = {}) => {
    const request = Object.assign(new EventEmitter(), {
        input() { return request; },
        async execute() {
            for (const info of infos) request.emit('info', typeof info === 'string' ? { message: info } : info);
            if (error) throw error;
            return result;
        },
    });
    return request;
};

test('ordinary PRINTs and aggregate warnings keep the original result and existing listeners', async () => {
    const result = { recordset: [{ CODE: 'TEST' }] };
    const request = requestFor({ result, infos: [
        'Executing dynamic SQL for report...', 'Processing linked server TEST.',
        'Warning: Null value is eliminated by an aggregate or other SET operation.', 'Report complete.',
    ] });
    const existingListener = () => {};
    request.on('info', existingListener);
    assert.equal(await executeCompleteReport(request, 'fixture'), result);
    assert.deepEqual(request.listeners('info'), [existingListener]);
});

test('resolved partial rows with source failure info are rejected with bounded safe diagnostics', async () => {
    const messages = [
        '? Failed: PRIVATE',
        'Login timeout expired',
        'Login failed for user secret_user',
        'A network-related or instance-specific error has occurred while establishing a connection.',
        'SQL Server Network Interfaces: Error Locating Server/Instance Specified',
        'Error executing dynamic SQL on server 192.0.2.12; password=secret_value',
        'Cannot initialize the data source object of OLE DB provider for linked server PRIVATE.',
        'Query timeout expired',
        'OLE DB provider for linked server PRIVATE reported an error.',
        { class: 16, message: 'Custom source failure containing token=secret_value' },
    ];
    for (const message of messages) {
        const result = { recordset: [{ privateSourceValue: 'should-not-be-logged' }] };
        const request = requestFor({ result, infos: [message] });
        await assert.rejects(executeCompleteReport(request, 'fixture'), (error) => {
            assert.equal(error.code, 'SOURCE_REPORT_INCOMPLETE');
            assert.equal(error.reason, 'source-warning');
            assert.equal(error.partialResult, result);
            assert.equal(Object.prototype.propertyIsEnumerable.call(error, 'partialResult'), false);
            assert.ok(error.message.length <= 500);
            assert.doesNotMatch(error.message + JSON.stringify(error), /secret_value|secret_user|PRIVATE|192\.0\.2|should-not-be-logged/);
            return true;
        });
        assert.equal(request.listenerCount('info'), 0);
    }
});

test('original execute rejection survives source warnings and the listener is removed', async () => {
    const error = Object.assign(new Error('fixture socket failure'), { code: 'ESOCKET' });
    const request = requestFor({ error, infos: ['Login timeout expired'] });
    await assert.rejects(executeCompleteReport(request, 'fixture'), (caught) => caught === error);
    assert.equal(request.listenerCount('info'), 0);
});

test('malformed results and unobservable requests fail closed; generic empty results remain explicit caller policy', async () => {
    for (const result of [{}, { recordset: null }, { recordset: [null] }, { recordset: [[]] }]) {
        await assert.rejects(executeCompleteReport(requestFor({ result }), 'fixture'), {
            code: 'SOURCE_REPORT_INCOMPLETE', reason: 'invalid-recordset',
        });
    }
    await assert.rejects(executeCompleteReport({ execute() { throw new Error('must not execute'); } }, 'fixture'), {
        code: 'SOURCE_REPORT_INCOMPLETE', reason: 'unobservable-request',
    });
    const result = { recordset: [] };
    assert.equal(await executeCompleteReport(requestFor({ result }), 'fixture'), result);
});

const plans = [], writes = [], failures = [], opened = [];
let resets = 0;
mock.module(new URL('../src/config/mssql.js', import.meta.url).href, { namedExports: {
    sql: { VarChar: () => 'varchar' },
    resetPool: () => { resets += 1; },
    getPool: async () => ({ request: () => {
        assert.ok(plans.length, 'unexpected source request');
        return requestFor(plans.shift());
    } }),
} });
mock.module(new URL('../src/config/db.js', import.meta.url).href, { namedExports: {
    pool: { query() { throw new Error('No database access is allowed by this fixture.'); } },
} });
mock.module(new URL('../src/services/salesStorage.service.js', import.meta.url).href, { namedExports: {
    ensureSchema: async () => {},
    openSalesSyncLog: async (args) => { opened.push(args); return opened.length; },
    failSalesSyncLog: async (id, error) => { failures.push({ id, error }); },
    replaceDay: async (date, rows) => { writes.push({ kind: 'day', date, rows }); return { success: true }; },
    replaceMonth: async (date, rows) => { writes.push({ kind: 'month', date, rows }); return { success: true }; },
} });
const { syncDate, syncMonth } = await import('../src/services/sales.service.js');
const quietly = async (work) => {
    const original = console.log, warning = console.warn;
    console.log = () => {}; console.warn = () => {};
    try { return await work(); } finally { console.log = original; console.warn = warning; }
};
const reset = () => { plans.length = 0; writes.length = 0; failures.length = 0; opened.length = 0; resets = 0; };

test('sales day and month reject partial-warning, missing and empty output before either replacement', async () => quietly(async () => {
    for (const sync of [() => syncDate('2026-10-09'), () => syncMonth('2026-10')]) {
        for (const plan of [
            { result: { recordset: [{ CODE: 'TEST' }] }, infos: ['Error executing dynamic SQL: Login timeout expired'] },
            { result: {} }, { result: { recordset: [] } },
        ]) {
            reset(); plans.push(plan);
            await assert.rejects(sync(), { code: 'SOURCE_REPORT_INCOMPLETE' });
            assert.equal(writes.length, 0, 'no existing sales can be replaced');
            assert.equal(failures.length, 1, 'the opened sync is closed as failed once');
            assert.equal(failures[0].id, 1);
            assert.equal(resets, 0, 'a partial source response does not restart the shared MSSQL pool');
        }
    }
}));

test('sales preserves successful nonempty source and original transient-error retry behavior', async () => quietly(async () => {
    reset();
    plans.push({ result: { recordset: [{ CODE: 'TEST' }] }, infos: ['Report completed.'] });
    assert.equal((await syncMonth('2026-10')).success, true);
    assert.equal(writes.length, 1);
    assert.equal(failures.length, 0);

    reset();
    const socketError = Object.assign(new Error('fixture socket failure'), { code: 'ESOCKET' });
    plans.push({ error: socketError }, { result: { recordset: [{ CODE: 'TEST' }] } });
    assert.equal((await syncDate('2026-10-09')).success, true);
    assert.equal(resets, 1); assert.equal(writes.length, 1); assert.equal(failures.length, 0);

    reset(); plans.push({ error: socketError }, { error: socketError });
    await assert.rejects(syncDate('2026-10-09'), (error) => error === socketError);
    assert.equal(resets, 1); assert.equal(writes.length, 0); assert.equal(failures.length, 1);
}));
