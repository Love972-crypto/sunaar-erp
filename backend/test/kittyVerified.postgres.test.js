import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import * as storage from '../src/services/kittyStorage.service.js';
import { planReportMonth } from '../src/utils/reportSyncPlanning.js';
import { bindReportConfigRevision } from '../src/utils/reportSourceConfig.js';
import { KITTY_REPORT_PROJECTION_REVISION as projection } from '../src/utils/kittyReportProjection.js';
import { inspectReportSourceCoverage, reportContentSha256, REPORT_COVERAGE_CONTRACT } from '../src/services/reportSourceCoverage.service.js';

// Synthetic facts, no MSSQL/source procedure and no production connection.
const disposable = await requireDisposableUrl('KITTY_VERIFIED_TEST_URL', /^sunaar_kitty_verified_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const make = ({ kind = 'day', from = '2026-10-15', to = from, periods = 1, activeSince = '2026-01-01', cutoffRows = [], rows = null, coveredThrough, asOf = new Date().toISOString(), revision = '1', value = '100', employee = '1' } = {}) => {
    const month = from.slice(0, 7);
    const baseConfigRevision = planReportMonth({ month, activeSince, through: to, periods, cutoffRows }).find(s => s.pipeline === 'kitty').configRevision;
    const sourceId = 'synthetic-source', sourceEpoch = 'epoch-1', branchCode = 'TST';
    const configRevision = bindReportConfigRevision({ baseConfigRevision, sourceId, sourceEpoch, projectionRevision: projection, branchCode });
    const expectedScope = { pipeline: 'kitty', sourceId, sourceEpoch, projectionRevision: projection, branchId: 1, branchCode,
        windowKind: kind, fromDate: from, toDate: to, activeSince, configRevision, ...(coveredThrough ? { coveredThrough } : {}) };
    const metrics = { new_acc_total: '2', new_value_total: value, pre_acc_total: '1', pre_value_total: '0', net_acc_total: '1', net_value_total: value,
        'scheme:BDN:new_acc': '2', 'scheme:BDN:new_value': value, 'scheme:BDN:pre_acc': '1', 'scheme:BDN:pre_value': '0', 'scheme:BDN:cutoff': '6' };
    rows ??= [{ branch_id: 1, branch_code: branchCode, config_revision: configRevision, snapshot_revision: revision,
        window_kind: kind, from_date: from, to_date: to, rso_source_key: `E:${employee}`, metrics,
        attributes: { projection, rso_name_raw: `Synthetic-${employee}`, emp_code: employee, scheme_names: ['BDN'] } }];
    const manifest = { coverage_contract: REPORT_COVERAGE_CONTRACT, pipeline: 'kitty', source_id: sourceId, source_epoch: sourceEpoch,
        projection_revision: projection, branch_id: 1, branch_code: branchCode, window_kind: kind, from_date: from, to_date: to,
        config_revision: configRevision, snapshot_revision: revision, as_of: asOf, valid_until: new Date(Date.now() + 600000).toISOString(),
        complete: true, errors: [], expected_row_count: rows.length, content_sha256: reportContentSha256(rows), ...(coveredThrough ? { covered_through: coveredThrough } : {}) };
    const result = inspectReportSourceCoverage({ request: expectedScope, manifest, rows });
    assert.equal(result.canReplace, true, result.reason);
    return { proof: result.proof, context: { expectedScope, sourceStartedAt: new Date(), baseConfigRevision }, rows, manifest };
};
const publish = async (input, commit = true) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='200ms'");
        await client.query("SET LOCAL statement_timeout='5s'");
        const result = await storage.persistVerifiedKittyWindowTx(client, input.proof, input.context);
        await client.query(commit ? 'COMMIT' : 'ROLLBACK');
        return result;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
};
const older = async () => { await pool.query("UPDATE kitty.period_performance SET synced_at='2026-01-01'; UPDATE kitty.monthly_performance SET synced_at='2026-01-01'; DELETE FROM kitty.sync_log"); };
before(async () => {
    if (!disposable.enabled) return;
    await pool.query(`CREATE SCHEMA core;
        CREATE TABLE core.branches(id int PRIMARY KEY,code text UNIQUE NOT NULL,is_active boolean NOT NULL,sells boolean NOT NULL,active_since date);
        CREATE VIEW core.v_active_branches AS SELECT * FROM core.branches;
        INSERT INTO core.branches VALUES(1,'TST',TRUE,TRUE,'2026-01-01'),(2,'OTHER',TRUE,TRUE,'2026-01-01');
        CREATE SCHEMA targets; CREATE TABLE targets.schemes(id int PRIMARY KEY,period_month date);
        CREATE TABLE targets.incentive_settings(scheme_id int,kitty_periods_count int);`);
    await pool.query(await fs.readFile(new URL('../db/kitty-schema.sql', import.meta.url), 'utf8'));
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_10_01_kitty_day_windows.sql', import.meta.url), 'utf8'));
    // Existing schema partition in a disposable fixture; publisher performs no DDL.
    await pool.query("CREATE TABLE kitty.verified_fixture PARTITION OF kitty.monthly_performance DEFAULT");
});
beforeEach(async () => {
    if (!disposable.enabled) return;
    delete process.env.REPORT_VERIFIED_SYNC_ENABLED;
    await pool.query(`DELETE FROM kitty.period_performance; DELETE FROM kitty.monthly_performance; DELETE FROM kitty.sync_log;
        DELETE FROM kitty.scheme_cutoffs; DELETE FROM kitty.branch_day_sync; DELETE FROM targets.incentive_settings; DELETE FROM targets.schemes;
        UPDATE core.branches SET is_active=TRUE,sells=TRUE,active_since='2026-01-01',code=CASE id WHEN 1 THEN 'TST' ELSE 'OTHER' END;`);
});
after(async () => { delete process.env.REPORT_VERIFIED_SYNC_ENABLED; await pool.end(); await disposable.close(); });

test('exact full projection roundtrips money beyond JS safe integers and caller rollback includes receipt', { skip }, async () => {
    const input = make({ value: '9007199254740993.01' });
    assert.equal((await publish(input, false)).rowCount, 1);
    assert.equal((await pool.query('SELECT * FROM kitty.period_performance')).rowCount, 0);
    assert.equal((await pool.query('SELECT * FROM kitty.sync_log')).rowCount, 0);
    await publish(make({ value: '9007199254740993.01' }));
    const stored = (await pool.query('SELECT new_value_total::text AS value,schemes,raw_row FROM kitty.period_performance')).rows[0];
    assert.equal(stored.value, '9007199254740993.01');
    assert.equal(stored.schemes.BDN.new_value, '9007199254740993.01');
    assert.equal(reportContentSha256([stored.raw_row]), input.proof.contentSha256);
});

test('certified corrections replace stable identities and true empty deletes only requested branch/day', { skip }, async () => {
    await publish(make()); await older();
    await pool.query(`INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,window_kind,store_code,code,rso_name_raw,_branch_id,new_value_total)
        VALUES('2026-10-01',-15,'2026-10-15','2026-10-15','day','OTHER','OTHER','Other-9',2,999)`);
    const correction = await publish(make({ value: '-10.25', employee: '2', revision: '2' }));
    assert.equal(correction.deleted, 1); assert.equal(correction.inserted, 1); await older();
    const empty = await publish(make({ rows: [], revision: '3' }));
    assert.equal(empty.deleted, 1); assert.equal(empty.rowCount, 0);
    assert.deepEqual((await pool.query('SELECT code,new_value_total::text AS value FROM kitty.period_performance')).rows, [{ code: 'OTHER', value: '999.00' }]);
    const receipt = (await pool.query("SELECT error::jsonb AS proof FROM kitty.sync_log WHERE source='verified-report-sync'")).rows[0].proof;
    assert.equal(receipt.source_completeness, 'verified_empty'); assert.equal(receipt.branch_id, 1);
});

test('monthly replacement refreshes only scoped branch snapshot, including certified zero', { skip }, async () => {
    await pool.query("INSERT INTO kitty.branch_day_sync(sale_date,branch_code,rso_count,value_total) VALUES('2026-10-01','OTHER',9,999)");
    await publish(make({ kind: 'month', from: '2026-10-01', to: '2026-10-31' })); await older();
    await publish(make({ kind: 'month', from: '2026-10-01', to: '2026-10-31', rows: [] }));
    assert.deepEqual((await pool.query('SELECT branch_code,rso_count,value_total::text AS value FROM kitty.branch_day_sync ORDER BY branch_code')).rows,
        [{ branch_code: 'OTHER', rso_count: 9, value: '999.00' }, { branch_code: 'TST', rso_count: 0, value: '0.00' }]);
});

test('period K geometry is checked and obsolete periods retired without touching days or other branches', { skip }, async () => {
    await pool.query("INSERT INTO targets.schemes VALUES(1,'2026-10-01'); INSERT INTO targets.incentive_settings VALUES(1,3)");
    await publish(make({ kind: 'period', from: '2026-10-01', to: '2026-10-10', periods: 3 })); await older();
    await publish(make({ periods: 3 })); await older();
    await pool.query("UPDATE targets.incentive_settings SET kitty_periods_count=2");
    await publish(make({ kind: 'period', from: '2026-10-01', to: '2026-10-15', periods: 2 }));
    assert.deepEqual((await pool.query('SELECT period_no,period_end::text AS end FROM kitty.period_performance ORDER BY period_no')).rows,
        [{ period_no: -15, end: '2026-10-15' }, { period_no: 1, end: '2026-10-15' }]);
});

test('brand forgery, missing projection binding, stale source and empty newer-delete receipt reject atomically', { skip }, async () => {
    const input = make();
    await assert.rejects(publish({ ...input, proof: { ...input.proof } }), { code: 'SOURCE_REPORT_PROOF_INVALID' });
    await publish(make());
    const stale = error => ['KITTY_VERIFIED_SOURCE_STALE', 'SOURCE_REPORT_PROOF_INVALID'].includes(error.code);
    await assert.rejects(publish(input), stale); await older();
    const before = make(); await publish(make({ rows: [] }));
    await assert.rejects(publish(before), stale);
    assert.equal((await pool.query('SELECT * FROM kitty.period_performance')).rowCount, 0);
});

test('cutoff, period K, roster or branch mapping changes after source collection reject without deletion', { skip }, async () => {
    const cutoff = make(); await pool.query("INSERT INTO kitty.scheme_cutoffs(period_month,scheme_name,prematured_inst_no) VALUES('2026-10-01','*',8)");
    await assert.rejects(publish(cutoff), { code: 'KITTY_VERIFIED_CONFIG_CHANGED' }); await pool.query('DELETE FROM kitty.scheme_cutoffs');
    const period = make(); await pool.query("INSERT INTO targets.schemes VALUES(1,'2026-10-01'); INSERT INTO targets.incentive_settings VALUES(1,2)");
    await assert.rejects(publish(period), { code: 'KITTY_VERIFIED_CONFIG_CHANGED' }); await pool.query('DELETE FROM targets.incentive_settings');
    const roster = make(); await pool.query("UPDATE core.branches SET active_since='2026-10-02' WHERE id=1");
    await assert.rejects(publish(roster), { code: 'KITTY_VERIFIED_BRANCH_CHANGED' });
    await pool.query("UPDATE core.branches SET active_since='2026-01-01' WHERE id=1");
    await publish(make()); await older(); await pool.query('UPDATE kitty.period_performance SET _branch_id=2');
    await assert.rejects(publish(make()), { code: 'KITTY_VERIFIED_MAPPING_CHANGED' });
});

test('readback rejects database alterations to projected metric even with unchanged source JSON', { skip }, async () => {
    await pool.query(`CREATE FUNCTION kitty.alter_verified_metric() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN NEW.new_value_total:=NEW.new_value_total+1; RETURN NEW; END $$;
        CREATE TRIGGER alter_verified_metric BEFORE INSERT ON kitty.period_performance FOR EACH ROW EXECUTE FUNCTION kitty.alter_verified_metric();`);
    try { await assert.rejects(publish(make()), { code: 'KITTY_VERIFIED_READBACK_MISMATCH' }); }
    finally { await pool.query('DROP TRIGGER alter_verified_metric ON kitty.period_performance; DROP FUNCTION kitty.alter_verified_metric()'); }
    assert.equal((await pool.query('SELECT * FROM kitty.period_performance')).rowCount, 0);
    assert.equal((await pool.query('SELECT * FROM kitty.sync_log')).rowCount, 0);
});

test('explicit current day/month/period snapshots store canonical bounds and never certify future coverage', { skip }, async () => {
    const month = today.slice(0, 7), end = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
    await publish(make({ from: today, coveredThrough: today }));
    await assert.rejects(publish(make({ from: today })), { code: 'KITTY_VERIFIED_SCOPE_INVALID' });
    await publish(make({ kind: 'month', from: `${month}-01`, to: end, coveredThrough: today }));
    const receipt = (await pool.query("SELECT error::jsonb AS proof FROM kitty.sync_log WHERE sync_kind='month'")).rows[0].proof;
    assert.equal(receipt.source_completeness, 'snapshot_verified'); assert.equal(receipt.covered_through, today);
    await pool.query('INSERT INTO targets.schemes VALUES(1,$1::date);', [`${month}-01`]);
    await pool.query('INSERT INTO targets.incentive_settings VALUES(1,3)');
    const { computePeriodWindows } = await import('../src/utils/kittyPeriods.js');
    const current = computePeriodWindows(month, 3).find(window => window.start <= today && window.end >= today);
    await publish(make({ kind: 'period', from: current.start, to: current.end, periods: 3, coveredThrough: today }));
    assert.deepEqual((await pool.query("SELECT period_start::text AS start,period_end::text AS end FROM kitty.period_performance WHERE window_kind='period'")).rows,
        [{ start: current.start, end: current.end }]);
});

test('midperiod opening limits proof source range but preserves canonical storage bounds', { skip }, async () => {
    await pool.query("UPDATE core.branches SET active_since='2026-10-23' WHERE id=1; INSERT INTO targets.schemes VALUES(1,'2026-10-01'); INSERT INTO targets.incentive_settings VALUES(1,3)");
    await publish(make({ kind: 'period', from: '2026-10-23', to: '2026-10-31', activeSince: '2026-10-23', periods: 3 }));
    assert.deepEqual((await pool.query('SELECT period_start::text AS start,period_end::text AS end FROM kitty.period_performance')).rows,
        [{ start: '2026-10-21', end: '2026-10-31' }]);
});

test('source revision regression is rejected from the atomic branch receipt even when asOf is newer', { skip }, async () => {
    await publish(make({ revision: '5' }));
    await pool.query("UPDATE kitty.period_performance SET synced_at='2026-01-01'; UPDATE kitty.sync_log SET finished_at='2026-01-01'");
    await assert.rejects(publish(make({ revision: '4' })), error => error.code === 'SOURCE_REPORT_PROOF_INVALID' && error.reason === 'SOURCE_REVISION_REGRESSED');
});

test('one branch proof does not suppress legacy global day repair or certify other branches', { skip }, async () => {
    await pool.query("INSERT INTO kitty.sync_log(month_key,target_date,sync_kind,source,status,started_at) VALUES('2026-10-15','2026-10-15','day','legacy-fixture','failed',NOW()-interval '7 hours')");
    await publish(make());
    assert.ok((await storage.getDayRepairCandidates('2026-10-17')).includes('2026-10-15'));
    assert.equal((await pool.query("SELECT status FROM kitty.sync_log WHERE source='verified-report-sync'")).rows[0].status, 'verified');
});

test('receipt failure rolls back replacement, certified empty snapshot and period retirement together', { skip }, async () => {
    await publish(make()); await older();
    await pool.query(`CREATE FUNCTION kitty.reject_verified_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic receipt failure'; END $$;
        CREATE TRIGGER reject_verified_receipt BEFORE INSERT ON kitty.sync_log FOR EACH ROW EXECUTE FUNCTION kitty.reject_verified_receipt();`);
    try { await assert.rejects(publish(make({ rows: [] })), /synthetic receipt failure/); }
    finally { await pool.query('DROP TRIGGER reject_verified_receipt ON kitty.sync_log; DROP FUNCTION kitty.reject_verified_receipt()'); }
    assert.equal((await pool.query('SELECT * FROM kitty.period_performance')).rowCount, 1);
    assert.equal((await pool.query('SELECT * FROM kitty.sync_log')).rowCount, 0);
});

test('authoritative mode fences all legacy fact entrypoints before I/O while validated proof remains allowed', { skip }, async () => {
    process.env.REPORT_VERIFIED_SYNC_ENABLED = '1';
    for (const action of [() => storage.replaceDay(), () => storage.replaceMonth(), () => storage.replacePeriod('', {}),
        () => storage.prunePeriodsAbove(), () => storage.persistObservedKittyDayTx(null),
        () => storage.restoreMissingBranchWindows('', '', [], { apply: true }), () => storage.upsertSchemes()])
        await assert.rejects(action(), { code: 'REPORT_LEGACY_PUBLICATION_DISABLED' });
    await publish(make());
});

test('config and fact locks serialize concurrent writers and require caller transaction', { skip }, async () => {
    const client = await pool.connect(), writer = await pool.connect();
    try {
        await client.query('BEGIN');
        const input = make(); await storage.persistVerifiedKittyWindowTx(client, input.proof, input.context);
        await writer.query('BEGIN'); await writer.query("SET LOCAL lock_timeout='100ms'");
        await assert.rejects(writer.query("INSERT INTO kitty.scheme_cutoffs(period_month,scheme_name,prematured_inst_no) VALUES('2026-10-01','*',7)"), { code: '55P03' });
        await writer.query('ROLLBACK');
        await client.query('ROLLBACK');
        const next = make(); await assert.rejects(storage.persistVerifiedKittyWindowTx(client, next.proof, next.context), { code: '25P01' });
    } finally { await client.query('ROLLBACK'); await writer.query('ROLLBACK'); client.release(); writer.release(); }
});

const legacyRow = () => ({store_code:'TST',rso_name_raw:'Synthetic-1',new_acc_total:2,new_value_total:100,pre_acc_total:1,pre_value_total:0,
    schemes:{BDN:{new_acc:2,new_value:100,pre_acc:1,pre_value:0,cutoff:6}},raw_row:{BO_CODE:'TST',RSO_NAME:'Synthetic-1',BDN_NEWACC:2,BDN_NEWVALUE:100,BDN_PREACC:1,BDN_PREVALUE:0}});
test('certified empty scope remains protected across env rollback in legacy, observed and manual publishers', { skip }, async () => {
    await publish(make({rows:[]}));
    await assert.rejects(storage.replaceDay('2026-10-15',[legacyRow()]),{code:'KITTY_VERIFIED_SCOPE_PROTECTED'});
    const client=await pool.connect();
    try {
        await client.query('BEGIN');
        await assert.rejects(storage.persistObservedKittyDayTx(client,{date:'2026-10-15',branch:{id:1,code:'TST',active_since:'2026-01-01'},serviceRows:[legacyRow()],sourceStartedAt:new Date(),expectedCutoffFingerprint:storage.cutoffFingerprint('2026-10',[])}),{code:'KITTY_VERIFIED_SCOPE_PROTECTED'});
    }finally{await client.query('ROLLBACK');client.release();}
    const windows=[{kind:'day',start:'2026-10-15',end:'2026-10-15',serviceRows:[legacyRow()]}];
    await assert.rejects(storage.restoreMissingBranchWindows('2026-10','TST',windows,{apply:true}),{code:'KITTY_VERIFIED_SCOPE_PROTECTED'});
    assert.equal((await storage.restoreMissingBranchWindows('2026-10','TST',windows)).apply,false,'read-only preview remains allowed');
    assert.equal((await pool.query('SELECT * FROM kitty.period_performance')).rowCount,0);
});

test('monthly and configured period ownership blocks global replacement and pruning with mode off', { skip }, async () => {
    await publish(make({kind:'month',from:'2026-10-01',to:'2026-10-31',rows:[]}));
    await assert.rejects(storage.replaceMonth('2026-10',[legacyRow()]),{code:'KITTY_VERIFIED_SCOPE_PROTECTED'});
    await pool.query("INSERT INTO targets.schemes VALUES(1,'2026-10-01'); INSERT INTO targets.incentive_settings VALUES(1,3)");
    await publish(make({kind:'period',from:'2026-10-01',to:'2026-10-10',periods:3,rows:[]}));
    await assert.rejects(storage.replacePeriod('2026-10',{no:1,start:'2026-10-01',end:'2026-10-10'},[legacyRow()]),{code:'KITTY_VERIFIED_SCOPE_PROTECTED'});
    await assert.rejects(storage.prunePeriodsAbove('2026-10',0),{code:'KITTY_VERIFIED_SCOPE_PROTECTED'});
});

test('latest verified empty receipt survives retention and still fences a later legacy recovery', { skip }, async () => {
    await publish(make({rows:[]}));
    await pool.query("UPDATE kitty.sync_log SET started_at=NOW()-interval '90 days',finished_at=NOW()-interval '90 days'");
    await storage.pruneSyncLog();
    assert.equal((await pool.query("SELECT * FROM kitty.sync_log WHERE status='verified'")).rowCount,1);
    await assert.rejects(storage.replaceDay('2026-10-15',[legacyRow()]),{code:'KITTY_VERIFIED_SCOPE_PROTECTED'});
});

test('legacy call already waiting at first authoritative publication cannot overwrite certified empty', { skip }, async () => {
    await storage.ensureSchema(); await storage.loadHelpers(true);
    const owner=await pool.connect(); let legacy;
    try {
        await owner.query('BEGIN');
        const input=make({rows:[]}); await storage.persistVerifiedKittyWindowTx(owner,input.proof,input.context);
        legacy=storage.replaceDay('2026-10-15',[legacyRow()]);
        // Attach rejection handling before releasing the blocking transaction.
        const blocked=assert.rejects(legacy,{code:'KITTY_VERIFIED_SCOPE_PROTECTED'});
        await new Promise(resolve=>setTimeout(resolve,30));
        assert.ok((await pool.query("SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'LOCK TABLE kitty.period_performance%'")).rows[0].n>0);
        await owner.query('COMMIT'); await blocked;
    }finally{await owner.query('ROLLBACK');owner.release();}
    assert.equal((await pool.query('SELECT * FROM kitty.period_performance')).rowCount,0);
});
