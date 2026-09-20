import test, { mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { reportDateInputs, reportDateYmd, reportPositiveInteger } from '../src/utils/reportInputs.js';
import { shapeReportResult } from '../src/utils/reportResult.js';
import { resolveLegacyBranchOfficeMappings } from '../src/services/legacyBranchOfficeMappings.service.js';

/* The controller tests replace two services with mock.module, which exists only under
 * --experimental-test-module-mocks (npm test adds it for this file). Without the flag those
 * tests skip with a hint; the input, byte and result-shape tests still run. */
const MODULE_MOCKS_HINT = 'mock.module needs node --experimental-test-module-mocks --test (npm test adds it)';
const moduleMocks = typeof mock.module === 'function';
const skippedWithoutModuleMocks = t => { if (moduleMocks) return false; t.skip(MODULE_MOCKS_HINT); return true; };

let source = { recordset: [{ value: 0 }] }, routingError = false;
const calls = [];
const names = ['stockAllBranches', 'productOrderStatusHo', 'paymentWiseCollection', 'rsoDailyPerformance',
    'tagWiseSaleDetailsHo', 'saleSummaryPrevFY', 'newCustomerCreateDateWise', 'rsoWiseNewPrematured', 'schemeCustomerActiveGroupHo'];
let controller = null;
if (moduleMocks) {
    mock.module('../src/services/reports.service.js', { namedExports: Object.fromEntries(names.map(name => [name, async params => {
        calls.push({ name, params }); if (source instanceof Error) throw source; return source;
    }])) });
    mock.module('../src/services/legacyBranchOfficeMappings.service.js', { namedExports: {
        reportBranchOptions: async () => {
            if (routingError) throw new Error('private connection string');
            return [{ id: 1, code: 'AA', name: 'Mapped', boid: 2, status: 'mapped' },
                { id: 2, code: 'BB', name: 'Registered', boid: null, status: 'mapping_missing' }];
        },
    } });
    controller = await import('../src/controllers/reports.controller.js');
    after(() => mock.restoreAll());
}
const invoke = async (name, body = {}, user = { role: 'super_admin' }) => {
    const state = { status: 200 };
    const res = { status(code) { state.status = code; return res; }, json(value) { state.body = value; } };
    await controller[name]({ body, query: {}, user }, res);
    return state;
};

test('report dates reject blank coercion, malformed calendar, partial optional range and reverse order', () => {
    for (const value of ['', ' ', null, false, {}, '2026-02-29', '2026-2-01', '31/04/2026', '2026-09-01T00:00:00Z']) {
        assert.throws(() => reportDateYmd(value), { status: 400 });
    }
    assert.equal(reportDateYmd('29/02/2024'), '2024-02-29');
    assert.deepEqual(reportDateInputs({}, { optional: true }), { fromDate: null, toDate: null, requestedRange: null });
    assert.throws(() => reportDateInputs({ fromDate: '2026-01-01' }, { optional: true }), { status: 400 });
    assert.throws(() => reportDateInputs({ fromDate: '2026-02-02', toDate: '2026-02-01' }), { status: 400 });
    for (const value of ['1.5', '1x', '1e2', false, 0, -1, '2147483648']) assert.throws(() => reportPositiveInteger(value), { status: 400 });
    assert.equal(reportPositiveInteger(undefined, { optional: true, defaultValue: 6 }), 6);
});

test('configured Tedious DATETIME bytes preserve calendar date in India, Auckland and UTC', () => {
    const script = `import { createRequire } from 'node:module';
        import { reportSqlDateTime } from './backend/src/utils/reportInputs.js';
        const require=createRequire(new URL('./backend/package.json',import.meta.url));
        const type=require('tedious/lib/data-types/datetime.js');
        const bytes=[...type.generateParameterData({value:reportSqlDateTime('01/01/2026')},{useUTC:true})][0];
        console.log(JSON.stringify([bytes.readInt32LE(0),bytes.readUInt32LE(4)]));`;
    const expected = [Math.round((Date.UTC(2026, 0, 1) - Date.UTC(1900, 0, 1)) / 86400000), 0];
    for (const TZ of ['Asia/Kolkata', 'Pacific/Auckland', 'UTC']) {
        const value = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('../../', import.meta.url), env: { ...process.env, TZ }, encoding: 'utf8' });
        assert.deepEqual(JSON.parse(value), expected, TZ);
    }
});

test('source rows retain later columns, exact decimals, null and zero; malformed result is not an empty success', () => {
    const recordset = [{ id: '0001', amount: '9007199254740993.17', missing: null }, { id: '0002', extra: 0 }];
    recordset.columns = { id: {} };
    const shaped = shapeReportResult({ recordset, _source: 'postgres', _warning: 'Partial source' });
    assert.deepEqual(shaped.columns, ['id', 'amount', 'missing', 'extra']);
    assert.equal(shaped.rows[0].amount, '9007199254740993.17');
    assert.equal(shaped.warning, 'Partial source');
    assert.equal(shapeReportResult({ recordset: [] }).rowCount, 0);
    for (const result of [{}, { recordset: null }, { recordset: [null] }]) assert.throws(() => shapeReportResult(result));
});

test('routing evidence detects both ambiguity directions and never turns an absent showroom into zero', () => {
    const resolve = resolveLegacyBranchOfficeMappings([{ branch_id: 1, boid: 2 }, { branch_id: 1, boid: 2 },
        { branch_id: 2, boid: 3 }, { branch_id: 2, boid: 4 }, { branch_id: 3, boid: 5 }, { branch_id: 4, boid: 5 }]);
    assert.deepEqual(resolve(1), { boid: 2, status: 'mapped' });
    for (const id of [2, 3, 4]) assert.deepEqual(resolve(id), { boid: null, status: 'mapping_ambiguous' });
    assert.deepEqual(resolve(9), { boid: null, status: 'mapping_missing' });
});

test('every dated controller rejects invalid input before a provider call and exposes normalized request range', async t => {
    if (skippedWithoutModuleMocks(t)) return;
    calls.length = 0;
    for (const name of names.filter(name => !['stockAllBranches', 'productOrderStatusHo', 'schemeCustomerActiveGroupHo'].includes(name))) {
        const response = await invoke(name, { fromDate: '2026-02-30', toDate: '2026-03-01' });
        assert.equal(response.status, 400, name);
    }
    assert.equal(calls.length, 0);
    const response = await invoke('paymentWiseCollection', { fromDate: '2026-09-01', toDate: '2026-09-13' });
    assert.deepEqual(calls.at(-1).params, { fromDate: '01/09/2026', toDate: '13/09/2026' });
    assert.deepEqual(response.body.requestedRange, { from: '2026-09-01', to: '2026-09-13' });
    assert.equal((await invoke('rsoWiseNewPrematured', { fromDate: '2026-09-01', toDate: '2026-09-13', prematuredInstNo: '1.2' })).status, 400);
    const optional = await invoke('saleSummaryPrevFY');
    assert.equal(optional.body.requestedRange, null);
});

test('BOID is a positive exact mapped choice; catalog states role policy and missing routing', async t => {
    if (skippedWithoutModuleMocks(t)) return;
    calls.length = 0;
    assert.equal((await invoke('schemeCustomerActiveGroupHo', { boid: '2x' })).status, 400);
    assert.equal((await invoke('schemeCustomerActiveGroupHo', { boid: 88 })).status, 409);
    assert.equal(calls.length, 0);
    assert.equal((await invoke('schemeCustomerActiveGroupHo', { boid: '2' })).body.requestedBoid, 2);
    const catalog = await invoke('catalog', {}, { role: 'admin' });
    assert.equal(catalog.body.canRun, false);
    assert.equal(catalog.body.branchOptions.length, 2);
    routingError = true;
    const failed = await invoke('catalog');
    assert.ok(failed.body.branchOptionsError);
    assert.equal(failed.body.reports.length, 9);
    routingError = false;
});

test('SQL diagnostics are not exposed and invalid upstream result is a failure', async t => {
    if (skippedWithoutModuleMocks(t)) return;
    source = Object.assign(new Error('password=private; SELECT secret FROM internal'), { code: 'ESOCKET' });
    const failed = await invoke('stockAllBranches');
    assert.equal(failed.status, 503);
    assert.deepEqual(Object.keys(failed.body), ['message']);
    assert.doesNotMatch(JSON.stringify(failed.body), /password|SELECT|private/);
    source = {};
    assert.equal((await invoke('stockAllBranches')).status, 500);
    source = { recordset: [] };
});
