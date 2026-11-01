import test from 'node:test';
import assert from 'node:assert/strict';
import {
    REPORT_COVERAGE_CONTRACT, inspectReportSourceCoverage, assertValidatedReportProof, reportContentSha256,
} from '../src/services/reportSourceCoverage.service.js';

const NOW = new Date('2026-11-01T06:05:00.000Z');
const request = (overrides = {}) => ({ pipeline: 'sales', sourceId: 'synthetic-source', branchId: 17, branchCode: 'GBA',
    windowKind: 'day', fromDate: '2026-10-09', toDate: '2026-10-09', activeSince: '2026-09-01', configRevision: 'config-1', ...overrides });
const sale = (overrides = {}) => ({ branch_id: 17, branch_code: 'GBA', config_revision: 'config-1', snapshot_revision: '42',
    sale_date: '2026-10-09', invoice_no: 'SYNTHETIC-INVOICE', tag_id: 'SYNTHETIC-TAG',
    metrics: { qty: '1', finalsalepricewithtax: '1250.5' }, ...overrides });
const manifest = (scope, rows, overrides = {}) => ({ coverage_contract: REPORT_COVERAGE_CONTRACT,
    pipeline: scope.pipeline, source_id: scope.sourceId, branch_id: scope.branchId, branch_code: scope.branchCode,
    window_kind: scope.windowKind, from_date: scope.fromDate, to_date: scope.toDate, config_revision: scope.configRevision,
    snapshot_revision: '42', as_of: '2026-11-01T06:00:00.000Z', valid_until: '2026-11-01T06:15:00.000Z',
    complete: true, errors: [], expected_row_count: rows.length, content_sha256: reportContentSha256(rows), ...overrides });
const inspect = ({ scope = request(), rows = [sale()], metadata = {}, ...options } = {}) =>
    inspectReportSourceCoverage({ request: scope, rows, manifest: manifest(scope, rows, metadata), now: NOW, ...options });
const reason = (result, expected) => {
    assert.equal(result.state, 'unverified'); assert.equal(result.canReplace, false); assert.equal(result.reason, expected);
    assert.equal(result.proof, undefined);
};

test('only explicit valid source proof authorizes replacement, with immutable bound rows', () => {
    const scope = request(), rows = [sale()], result = inspect({ scope, rows });
    assert.equal(result.state, 'verified'); assert.equal(result.canReplace, true);
    assert.equal(assertValidatedReportProof(result.proof, scope, { now: NOW }), result.proof);
    rows[0].metrics.finalsalepricewithtax = '999'; rows.push(sale({ tag_id: 'SECOND' }));
    assert.equal(result.proof.rows.length, 1); assert.equal(result.proof.rows[0].metrics.finalsalepricewithtax, '1250.5');
    assert.throws(() => { result.proof.rows[0].metrics.qty = '2'; }, TypeError);
    assert.throws(() => { result.proof.branchId = 99; }, TypeError);
    assert.equal(Object.prototype.propertyIsEnumerable.call(result.proof, 'rows'), false);
    assert.doesNotMatch(JSON.stringify(result.proof), /SYNTHETIC-INVOICE|SYNTHETIC-TAG/);
});

test('source-certified empty is distinct from missing evidence and has the canonical empty-array checksum', () => {
    assert.equal(reportContentSha256([]), '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
    const result = inspect({ rows: [] });
    assert.equal(result.state, 'verified_empty'); assert.equal(result.canReplace, true); assert.equal(result.proof.expectedRowCount, 0);
    for (const rows of [[], [sale()]]) {
        reason(inspectReportSourceCoverage({ request: request(), rows, now: NOW, globalStatus: 'success', globalWarnings: ['Other branch failed'] }), 'SOURCE_MANIFEST_MISSING');
        reason(inspect({ rows, metadata: { complete: false } }), 'SOURCE_REPORTED_INCOMPLETE');
        reason(inspect({ rows, metadata: { errors: ['branch read failed'] } }), 'SOURCE_REPORTED_INCOMPLETE');
    }
});

test('manifest must match every requested source, pipeline, branch, date and configuration dimension', () => {
    for (const metadata of [
        { pipeline: 'kitty' }, { source_id: 'another-source' }, { branch_id: 18 }, { branch_code: 'OTHER' },
        { window_kind: 'month' }, { from_date: '2026-10-08' }, { to_date: '2026-10-10' }, { config_revision: 'other' },
    ]) reason(inspect({ metadata }), 'SOURCE_MANIFEST_SCOPE_MISMATCH');
    reason(inspect({ metadata: { coverage_contract: 'sunaar.stock.v1' } }), 'SOURCE_CONTRACT_INVALID');
    reason(inspect({ metadata: { snapshot_revision: 42 } }), 'SOURCE_MANIFEST_INVALID');
    reason(inspect({ metadata: { expected_row_count: '1' } }), 'SOURCE_MANIFEST_INVALID');
});

test('invalid/pre-opening requests fail; a month clamped to the actual opening date is valid', () => {
    for (const scope of [request({ activeSince: null }), request({ fromDate: '2026-08-31' }),
        request({ fromDate: '2026-02-30', toDate: '2026-02-30' }), request({ branchId: '17' }),
        request({ branchCode: 'gba' }), request({ toDate: '2026-10-08' })]) reason(inspect({ scope }), 'REQUEST_INVALID');
    const scope = request({ windowKind: 'month', fromDate: '2026-10-15', toDate: '2026-10-31', activeSince: '2026-10-15' });
    assert.equal(inspect({ scope, rows: [sale({ sale_date: '2026-10-15' })] }).state, 'verified');
    reason(inspect({ scope, rows: [sale({ sale_date: '2026-10-14' })] }), 'SOURCE_ROW_SCOPE_MISMATCH');
});

test('rows cannot escape the bound branch/date/configuration/snapshot or carry an unrecognized shape', () => {
    for (const overrides of [{ branch_id: 18 }, { branch_code: 'OTHER' }, { sale_date: '2026-10-10' },
        { config_revision: 'old-config' }, { snapshot_revision: '41' }, { invoice_no: '' }]) {
        reason(inspect({ rows: [sale(overrides)] }), 'SOURCE_ROW_SCOPE_MISMATCH');
    }
    reason(inspect({ rows: [sale({ unexpected_money: '100' })] }), 'SOURCE_ROW_SCHEMA_INVALID');
    reason(inspect({ rows: [null] }), 'SOURCE_ROW_SCOPE_MISMATCH');
});

test('financial metrics reject rounded numbers, missing values and ambiguous decimal encodings', () => {
    for (const value of [1250.5, null, '', '1e3', '012', '12.00', '-0', 'NaN', 'Infinity']) {
        // A malformed numeric/NaN transport is rejected before metric validation.
        const rows = [sale({ metrics: { qty: '1', finalsalepricewithtax: value } })];
        const result = inspectReportSourceCoverage({ request: request(), rows,
            manifest: manifest(request(), [sale()]), now: NOW });
        assert.equal(result.canReplace, false);
    }
    reason(inspect({ rows: [sale({ metrics: { qty: '1' } })] }), 'SOURCE_METRICS_INVALID');
    reason(inspect({ rows: [sale({ attributes: { financial_value: 123 } })] }), 'SOURCE_METRICS_INVALID');
    const exact = '90071992547409931234567890.123456789';
    assert.equal(inspect({ rows: [sale({ metrics: { qty: '-1', finalsalepricewithtax: exact } })] }).proof.rows[0].metrics.finalsalepricewithtax, exact);
});

test('duplicate sales natural identities cannot be hidden by changed values or attributes; sale/return quantities remain distinct', () => {
    reason(inspect({ rows: [sale(), sale({ attributes: { note: 'different payload' } })] }), 'SOURCE_DUPLICATE_IDENTITY');
    const returned = sale({ metrics: { qty: '-1', finalsalepricewithtax: '-1250.5' } });
    assert.equal(inspect({ rows: [sale(), returned] }).proof.expectedRowCount, 2);
});

test('count/hash must agree exactly; canonical hash ignores transport order but detects every payload change', () => {
    const a = sale(), b = sale({ tag_id: 'SECOND' });
    const reordered = Object.fromEntries(Object.entries(a).reverse());
    assert.equal(reportContentSha256([a, b]), reportContentSha256([b, reordered]));
    reason(inspect({ metadata: { expected_row_count: 2 } }), 'SOURCE_ROW_COUNT_MISMATCH');
    reason(inspect({ metadata: { content_sha256: '0'.repeat(64) } }), 'SOURCE_CONTENT_HASH_MISMATCH');
    assert.notEqual(reportContentSha256([a]), reportContentSha256([sale({ attributes: { note: 'added source detail' } })]));
    assert.throws(() => reportContentSha256([{ value: NaN }]), TypeError);
    assert.throws(() => reportContentSha256([{ value: 0.1 }]), TypeError);
});

test('proof validity requires canonical timestamps, no future snapshot and both source and receiver freshness limits', () => {
    reason(inspect({ metadata: { as_of: '2026-11-01T06:00:00Z' } }), 'SOURCE_TIME_INVALID');
    reason(inspect({ metadata: { as_of: '2026-11-01T06:06:00.000Z' } }), 'SOURCE_SNAPSHOT_IN_FUTURE');
    reason(inspect({ metadata: { valid_until: NOW.toISOString() } }), 'SOURCE_PROOF_EXPIRED');
    reason(inspect({ metadata: { as_of: '2026-11-01T05:00:00.000Z' } }), 'SOURCE_PROOF_EXPIRED');
    reason(inspect({ maxAgeMs: Infinity }), 'REQUEST_INVALID');
    reason(inspect({ scope: request({ fromDate: '2026-11-02', toDate: '2026-11-02' }), rows: [] }), 'SOURCE_SNAPSHOT_BEFORE_WINDOW');
});

test('sparse or accessor-backed payloads cannot hash one value and publish another', () => {
    const accessor = sale();
    Object.defineProperty(accessor, 'attributes', { enumerable: true, get: () => ({ note: 'mutable accessor' }) });
    const sparse = sale({ attributes: { entries: new Array(1) } });
    for (const row of [accessor, sparse]) {
        reason(inspectReportSourceCoverage({ request: request(), rows: [row], manifest: manifest(request(), [sale()]), now: NOW }), 'SOURCE_ROWS_INVALID');
    }
});

test('array accessors and unhashable array properties are rejected without reading getters', () => {
    let getterCalls = 0;
    const accessorRows = [sale()];
    Object.defineProperty(accessorRows, 0, { enumerable: true, get: () => { getterCalls += 1; return sale(); } });
    const extraRows = [sale()];
    extraRows.unhashed = 'extra data';
    const symbolRows = [sale()];
    symbolRows[Symbol('unhashed')] = 'extra data';
    const nested = ['note'];
    Object.defineProperty(nested, 0, { enumerable: true, get: () => { getterCalls += 1; return 'note'; } });
    for (const rows of [accessorRows, extraRows, symbolRows, [sale({ attributes: { notes: nested } })]]) {
        reason(inspectReportSourceCoverage({ request: request(), rows, manifest: manifest(request(), [sale()]), now: NOW }), 'SOURCE_ROWS_INVALID');
        assert.throws(() => reportContentSha256(rows), TypeError);
    }
    assert.equal(getterCalls, 0);
});

test('monotonic revisions use exact integer strings and reject rollback or contradictory reuse', () => {
    const good = inspect().proof;
    const previousProof = { snapshotRevision: '41', contentSha256: good.contentSha256, asOf: good.asOf };
    assert.equal(inspect({ previousProof }).state, 'verified');
    reason(inspect({ previousProof: { ...previousProof, snapshotRevision: '43' } }), 'SOURCE_REVISION_REGRESSED');
    reason(inspect({ previousProof: { ...previousProof, snapshotRevision: '42', contentSha256: '1'.repeat(64) } }), 'SOURCE_REVISION_CONFLICT');
    reason(inspect({ previousProof: {} }), 'PREVIOUS_PROOF_INVALID');
    const rows = [sale({ snapshot_revision: '9007199254740993' })];
    reason(inspect({ rows, metadata: { snapshot_revision: '9007199254740993' },
        previousProof: { ...previousProof, snapshotRevision: '9007199254740994' } }), 'SOURCE_REVISION_REGRESSED');
});

test('publication rechecks branding, exact scope, expiration and the newly locked checkpoint', () => {
    const scope = request(), proof = inspect().proof;
    for (const forged of [{ complete: true }, { ...proof }, JSON.parse(JSON.stringify(proof))]) {
        assert.throws(() => assertValidatedReportProof(forged, scope, { now: NOW }), { code: 'SOURCE_REPORT_PROOF_INVALID', reason: 'SOURCE_PROOF_NOT_VALIDATED' });
    }
    assert.throws(() => assertValidatedReportProof(proof, request({ configRevision: 'changed' }), { now: NOW }), { reason: 'SOURCE_MANIFEST_SCOPE_MISMATCH' });
    assert.throws(() => assertValidatedReportProof(proof, scope, { now: new Date('2026-11-01T06:15:00.000Z') }), { reason: 'SOURCE_PROOF_EXPIRED' });
    assert.throws(() => assertValidatedReportProof(proof, scope, { now: NOW,
        previousProof: { snapshotRevision: '43', contentSha256: proof.contentSha256, asOf: proof.asOf } }), { reason: 'SOURCE_REVISION_REGRESSED' });
});

const kittyScope = () => request({ pipeline: 'kitty', windowKind: 'period', fromDate: '2026-10-01', toDate: '2026-10-15' });
const kitty = (overrides = {}) => ({ branch_id: 17, branch_code: 'GBA', config_revision: 'config-1', snapshot_revision: '42',
    window_kind: 'period', from_date: '2026-10-01', to_date: '2026-10-15', rso_source_key: 'EMPLOYEE-SOURCE-1',
    metrics: { new_acc_total: '2', pre_acc_total: '1', net_acc_total: '1',
        new_value_total: '90071992547409931234567890.1', pre_value_total: '0.2', net_value_total: '90071992547409931234567889.9' }, ...overrides });

test('Kitty requires exact window/RSO identity and verifies net arithmetic without floating-point loss', () => {
    const scope = kittyScope(), row = kitty();
    assert.equal(inspect({ scope, rows: [row] }).state, 'verified');
    reason(inspect({ scope, rows: [kitty({ to_date: '2026-10-14' })] }), 'SOURCE_ROW_SCOPE_MISMATCH');
    reason(inspect({ scope, rows: [row, kitty()] }), 'SOURCE_DUPLICATE_IDENTITY');
    reason(inspect({ scope, rows: [kitty({ metrics: { ...row.metrics, net_value_total: '1' } })] }), 'SOURCE_METRICS_INCONSISTENT');
    reason(inspect({ scope, rows: [kitty({ metrics: { ...row.metrics, new_acc_total: '1.5' } })] }), 'SOURCE_METRICS_INVALID');
});

test('warnings/success for another branch cannot certify this branch without its own manifest', () => {
    reason(inspectReportSourceCoverage({ request: request(), rows: [sale()], now: NOW,
        manifest: manifest(request({ branchId: 18, branchCode: 'OTHER' }), []), globalWarnings: [] }), 'SOURCE_MANIFEST_SCOPE_MISMATCH');
    reason(inspectReportSourceCoverage({ request: request(), rows: [sale()], now: NOW,
        globalWarnings: ['Other showroom failed'], globalStatus: 'success' }), 'SOURCE_MANIFEST_MISSING');
    // An independently valid branch proof does not depend on another branch's availability.
    assert.equal(inspectReportSourceCoverage({ request: request(), rows: [sale()], now: NOW,
        manifest: manifest(request(), [sale()]), globalWarnings: ['Other showroom failed'] }).state, 'verified');
});

test('authoritative projection, restore epoch and covered-through bind even empty current snapshots', () => {
    const scope = request({ windowKind:'month',fromDate:'2026-11-01',toDate:'2026-11-30',
        projectionRevision:'sunaar.sales.transactions.v1',sourceEpoch:'epoch-1',coveredThrough:'2026-11-01' });
    const metadata = {projection_revision:scope.projectionRevision,source_epoch:scope.sourceEpoch,covered_through:scope.coveredThrough};
    const checked = inspect({scope,rows:[],metadata});
    assert.equal(checked.state,'verified_empty');
    assert.equal(checked.proof.coveredThrough,'2026-11-01');
    assert.equal(assertValidatedReportProof(checked.proof,scope,{now:NOW}),checked.proof);
    for(const changes of [{projection_revision:'other'}, {source_epoch:'restored'}])
        reason(inspect({scope,rows:[],metadata:{...metadata,...changes}}),'SOURCE_PROJECTION_SCOPE_MISMATCH');
    reason(inspect({scope,rows:[],metadata:{...metadata,covered_through:'2026-10-31'}}),'SOURCE_COVERED_THROUGH_MISMATCH');
    assert.throws(()=>assertValidatedReportProof(checked.proof,{...scope,coveredThrough:'2026-11-02'},{now:NOW}),{reason:'SOURCE_MANIFEST_SCOPE_MISMATCH'});
    reason(inspect({scope,rows:[sale({sale_date:'2026-11-02'})],metadata}),'SOURCE_ROW_SCOPE_MISMATCH');
});

test('nullable source columns need an explicit projection; mandatory business metrics never accept null',()=>{
    const scope=request({projectionRevision:'sunaar.sales.transactions.v1',sourceEpoch:'epoch-1'});
    const metadata={projection_revision:scope.projectionRevision,source_epoch:scope.sourceEpoch};
    const row=sale({metrics:{qty:'1',finalsalepricewithtax:'1',gw:null}});
    assert.equal(inspect({scope,rows:[row],metadata}).canReplace,true);
    reason(inspect({rows:[row]}),'SOURCE_METRICS_INVALID');
    reason(inspect({scope,rows:[sale({metrics:{qty:'1',finalsalepricewithtax:null}})],metadata}),'SOURCE_METRICS_INVALID');
    reason(inspect({scope:{...scope,sourceEpoch:undefined},rows:[],metadata}),'REQUEST_INVALID');
});
