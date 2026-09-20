import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
/* mock.module exists only under --experimental-test-module-mocks (npm test adds it for this file).
 * Without the flag, skip with a hint instead of crashing at load. */
const MODULE_MOCKS_HINT = 'mock.module needs node --experimental-test-module-mocks --test (npm test adds it)';
const moduleMocks = typeof mock.module === 'function';
const skippedWithoutModuleMocks = t => { if (moduleMocks) return false; t.skip(MODULE_MOCKS_HINT); return true; };
let upstream = {}, parameters = [], reports = null;
if (moduleMocks) {
    mock.module('../src/config/mssql.js', { namedExports: {
        getPool: async () => ({ request: () => ({ input(name, type, value) { parameters.push({ name, type, value }); }, execute: async () => upstream }) }),
        resetPool() {}, sql: { Int: 'int', DateTime: 'datetime', VarChar: size => `varchar(${size})` },
    } });
    reports = await import('../src/services/reports.service.js');
}
test('source execution rejects missing output before product/scheme reshaping can convert it into an empty success', async t => {
    if (skippedWithoutModuleMocks(t)) return;
    for (const value of [{}, { recordset: null }, { recordset: [null] }]) {
        upstream = value;
        await assert.rejects(reports.productOrderStatusHo({ bypassCache: true }), { code: 'INVALID_REPORT_RESULT' });
        await assert.rejects(reports.schemeCustomerActiveGroupHo(), { code: 'INVALID_REPORT_RESULT' });
    }
    upstream = { recordset: [] };
    assert.deepEqual((await reports.productOrderStatusHo({ bypassCache: true })).recordset, []);
    assert.deepEqual((await reports.schemeCustomerActiveGroupHo()).recordset, []);
});
test('previous-FY actual service parameter wiring sends UTC calendar dates and preserves omitted defaults', async t => {
    if (skippedWithoutModuleMocks(t)) return;
    upstream = { recordset: [] }; parameters = [];
    await reports.saleSummaryPrevFY({ fromDate: '01/01/2026', toDate: '13/09/2026' });
    assert.deepEqual(parameters.map(parameter => [parameter.name, parameter.type, parameter.value.toISOString()]), [
        ['FromDate', 'datetime', '2026-01-01T00:00:00.000Z'], ['ToDate', 'datetime', '2026-09-13T00:00:00.000Z'],
    ]);
    parameters = [];
    await reports.saleSummaryPrevFY({ fromDate: null, toDate: null });
    assert.deepEqual(parameters.map(parameter => parameter.value), [null, null]);
    assert.throws(() => reports.saleSummaryPrevFY({ fromDate: '01/01/1752', toDate: '02/01/1752' }), { status: 400 });
});
