import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { loadReportCertifiedCoverage } from '../src/services/reportCertifiedCoverage.service.js';
import { kittyForRange } from '../src/services/kittyWindow.service.js';
import { getReportSyncHealth } from '../src/services/reportSyncHealth.service.js';
import { planReportMonth } from '../src/utils/reportSyncPlanning.js';
import { bindReportConfigRevision, reportProjectionRevision } from '../src/utils/reportSourceConfig.js';
import { inspectReportSourceCoverage, reportContentSha256, REPORT_COVERAGE_CONTRACT } from '../src/services/reportSourceCoverage.service.js';
import { enqueueJobs, claimJob, finishAttempt } from '../src/services/reportSyncJobs.service.js';

const fixture = await requireDisposableUrl('REPORT_COVERAGE_READERS_TEST_URL', /^sunaar_report_coverage_readers_test_[a-z0-9_]+$/, { appPool: pool });
const opts = { skip: fixture.skip }, admin = { role: 'admin' };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const currentMonth = today.slice(0, 7), oldMonth = '2026-10', oldDay = '2026-10-10';
const source = { sourceId: 'fixture-source', sourceEpoch: 'fixture-epoch' };
let owned = false;

before(async () => {
    if (!fixture.enabled) return;
    owned = true;
    await pool.query(`CREATE SCHEMA core; CREATE SCHEMA targets; CREATE SCHEMA integrations; CREATE SCHEMA sales;
        CREATE TABLE core.branches(id integer PRIMARY KEY,code text UNIQUE NOT NULL,name text,is_active boolean,sells boolean,active_since date);
        CREATE VIEW core.v_active_branches AS SELECT * FROM core.branches;
        INSERT INTO core.branches VALUES(1,'GBA','GBA',TRUE,TRUE,'2026-10-01'),(2,'OTHER','Other',TRUE,TRUE,'2026-10-01'),
            (3,'NEW','New',TRUE,TRUE,'2026-10-10'),(4,'REG','Registered',TRUE,TRUE,NULL);
        CREATE TABLE targets.schemes(id integer PRIMARY KEY,period_month date UNIQUE);
        CREATE TABLE targets.incentive_settings(scheme_id integer PRIMARY KEY REFERENCES targets.schemes(id),kitty_periods_count integer);
        CREATE TABLE sales.transactions(_branch_id integer,sale_date date,synced_at timestamptz DEFAULT now());`);
    await pool.query(await fs.readFile(new URL('../db/kitty-schema.sql', import.meta.url), 'utf8'));
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_10_01_kitty_day_windows.sql', import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE kitty.monthly_performance_fixture PARTITION OF kitty.monthly_performance DEFAULT');
    for (const name of ['control', 'observed', 'verified']) await pool.query(await fs.readFile(new URL(`../db/migrations/2026_11_01_report_sync_${name}.sql`, import.meta.url), 'utf8'));
    await pool.query(`INSERT INTO targets.schemes VALUES(1,'2026-10-01'),(2,$1::date)`, [`${currentMonth}-01`]);
    await pool.query('INSERT INTO targets.incentive_settings VALUES(1,3),(2,3)');
});
beforeEach(async () => {
    if (!fixture.enabled) return;
    await pool.query(`TRUNCATE integrations.sync_attempts,integrations.sync_jobs,integrations.sync_checkpoints RESTART IDENTITY;
        TRUNCATE kitty.monthly_performance,kitty.period_performance,sales.transactions;
        DELETE FROM kitty.scheme_cutoffs;
        UPDATE targets.incentive_settings SET kitty_periods_count=3;
        UPDATE core.branches SET code='GBA',active_since='2026-10-01' WHERE id=1`);
});
after(async () => {
    try { if (owned) await pool.query('DROP SCHEMA integrations CASCADE; DROP SCHEMA targets CASCADE; DROP SCHEMA kitty CASCADE; DROP SCHEMA sales CASCADE; DROP SCHEMA core CASCADE'); }
    finally { await pool.end(); await fixture.close(); }
});

const read = (pipeline = 'kitty', from = oldDay, to = from, env = {}) => loadReportCertifiedCoverage(pool,
    { pipeline, branchIds: [1,2,3,4], from, to, today, env });
const certify = async ({ pipeline = 'kitty', kind = 'day', date = oldDay, branchId = 1, periods = 3 } = {}) => {
    const branch = (await pool.query('SELECT id,code,active_since::text FROM core.branches WHERE id=$1', [branchId])).rows[0];
    const stream = planReportMonth({ month: date.slice(0, 7), activeSince: branch.active_since, through: today,
        periods, includeOpenWindows: true }).find(stream => stream.pipeline === pipeline && stream.windowKind === kind);
    const window = stream.windows.find(window => window.start <= date && window.end >= date);
    const projectionRevision = reportProjectionRevision(pipeline), baseConfigRevision = stream.configRevision;
    const configRevision = bindReportConfigRevision({ ...source, baseConfigRevision, projectionRevision, branchCode: branch.code });
    await enqueueJobs({ ...stream, ...source, sourceId: source.sourceId, branchId, configRevision, baseConfigRevision, projectionRevision,
        mode: 'live', windows: stream.windows.filter(item => item.end <= window.end), plannedThrough: window.end });
    // The real queue publishes a module-branded empty proof and atomic receipt;
    // tests never insert a handwritten valid receipt around the validator.
    await pool.query(`UPDATE integrations.sync_jobs SET next_attempt_at=now()+interval '1 day' WHERE window_start<>$1::date OR window_end<>$2::date OR branch_id<>$3 OR pipeline<>$4`,
        [window.start, window.end, branchId, pipeline]);
    const job = await claimJob({ workerId: 'reader-fixture', mode: 'live', pipeline });
    assert.ok(job);
    const asOf = new Date(Date.now()-1000).toISOString();
    const request = { pipeline, ...source, projectionRevision, branchId, branchCode: branch.code, activeSince: branch.active_since,
        windowKind: kind, fromDate: window.start, toDate: window.end, configRevision, coveredThrough: window.end < today ? window.end : today };
    const manifest = { coverage_contract: REPORT_COVERAGE_CONTRACT, pipeline, source_id: source.sourceId, source_epoch: source.sourceEpoch,
        projection_revision: projectionRevision, branch_id: branchId, branch_code: branch.code, window_kind: kind, from_date: window.start,
        to_date: window.end, covered_through: request.coveredThrough, config_revision: configRevision, snapshot_revision: '1',
        as_of: asOf, valid_until: new Date(Date.now()+60000).toISOString(), complete: true, errors: [], expected_row_count: 0, content_sha256: reportContentSha256([]) };
    const inspection = inspectReportSourceCoverage({ request, manifest, rows: [] });
    assert.equal(inspection.canReplace, true, inspection.reason);
    await finishAttempt({ jobId: job.id, leaseToken: job.lease_token, leaseGeneration: job.lease_generation, outcome: 'verified', proof: inspection.proof,
        persist: async () => ({ rowCount: 0, contentSha256: reportContentSha256([]) }) });
    return { job, request };
};
const kitty = (from = oldDay, to = from, branchCodes = ['GBA']) => kittyForRange({ user: admin, from, to, today, branchCodes });
const monthlyRow = (value = 900) => pool.query(`INSERT INTO kitty.monthly_performance(period_month,store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total)
    VALUES($1::date,'GBA','GBA','Fixture','E:1',1,$2,9)`, [`${currentMonth}-01`, value]);

test('missing proof remains unknown and preserves roster rows', opts, async () => {
    const coverage = await read(); assert.equal(coverage.emptyRange(1), null);
    const report = await kitty(); assert.equal(report.kitty.stores[0].gross_new_value, null);
    assert.equal(report.kitty.stores[0].status, 'no_rows');
});
test('certified empty daily proof selects exact zero instead of stale nonzero covering month', opts, async () => {
    await monthlyRow(); await certify({ date: today });
    const report = await kitty(today); assert.equal(report.kitty.window.pieces[0].kind, 'day');
    assert.equal(report.kitty.stores[0].gross_new_value, 0);
    assert.equal(report.kitty.stores[0].coverageSource, 'certified_empty');
    assert.ok(report.kitty.stores[0].verifiedAsOf);
    assert.equal((await pool.query('SELECT new_value_total FROM kitty.monthly_performance')).rows[0].new_value_total, '900.00');
});
test('historical exact period and month certified empties produce zero without fabricated rows', opts, async () => {
    await certify({ kind: 'period' });
    let report = await kitty('2026-10-01', '2026-10-10');
    assert.equal(report.kitty.window.pieces[0].kind, 'periods'); assert.equal(report.kitty.stores[0].gross_new_value, 0);
    await certify({ kind: 'month' });
    report = await kitty('2026-10-01', '2026-10-31');
    assert.equal(report.kitty.window.pieces[0].kind, 'month'); assert.equal(report.kitty.stores[0].gross_new_value, 0);
    assert.equal(Number((await pool.query('SELECT count(*) FROM kitty.period_performance')).rows[0].count), 0);
});
test('a certified current period never relabels a peer old-configuration period amount', opts, async () => {
    await pool.query('UPDATE targets.incentive_settings SET kitty_periods_count=2 WHERE scheme_id=1');
    await certify({kind:'period',periods:2});
    await pool.query(`INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total)
        VALUES('2026-10-01',1,'2026-10-01','2026-10-10','OTHER','OTHER','Fixture','E:2',2,500,5)`);
    const report=await kitty('2026-10-01','2026-10-15',['GBA','OTHER']);
    assert.equal(report.kitty.window.exact,true);
    assert.equal(report.kitty.stores.find(row=>row.branch_code==='GBA').gross_new_value,0);
    assert.equal(report.kitty.stores.find(row=>row.branch_code==='OTHER').gross_new_value,null);
    assert.equal(report.kitty.stores.find(row=>row.branch_code==='OTHER').status,'no_rows');
});
test('open month empty snapshot only covers the exact current coveredThrough', opts, async () => {
    const { job } = await certify({ kind: 'month', date: today });
    const coverage = await read('kitty', `${currentMonth}-01`, today);
    assert.ok(coverage.exactWindow(1, 'month', `${currentMonth}-01`, job.window_end));
    await pool.query(`UPDATE integrations.sync_jobs SET last_verified_proof=jsonb_set(last_verified_proof,'{coveredThrough}','"2026-10-31"') WHERE id=$1`, [job.id]);
    assert.equal((await read('kitty', today)).windows.length, 0);
});
test('wrong branch, opening date, configuration, source epoch and retired receipts never manufacture zero', opts, async () => {
    const { job } = await certify();
    const original = (await pool.query('SELECT last_verified_proof FROM integrations.sync_jobs WHERE id=$1', [job.id])).rows[0].last_verified_proof;
    for (const patch of [{branchId:2},{branchCode:'OTHER'},{activeSince:'2026-09-01'},{configRevision:'0'.repeat(64)},
        {sourceEpoch:'wrong'},{sourceId:'wrong'},{projectionRevision:'wrong'},{coveredThrough:'2026-10-09'}]) {
        await pool.query('UPDATE integrations.sync_jobs SET last_verified_proof=$2::jsonb WHERE id=$1', [job.id, JSON.stringify({...original,...patch})]);
        assert.equal((await read()).emptyRange(1), null, JSON.stringify(patch));
    }
    await pool.query('UPDATE integrations.sync_jobs SET last_verified_proof=$2::jsonb WHERE id=$1', [job.id, JSON.stringify(original)]);
    assert.equal((await read('kitty',oldDay,oldDay,{REPORT_SOURCE_EPOCH:'new-restore'})).emptyRange(1),null);
    await pool.query(`UPDATE integrations.sync_jobs SET retired_at=now(),retirement_reason='CONFIG_SUPERSEDED' WHERE id=$1`, [job.id]);
    assert.equal((await read()).emptyRange(1),null);
});
test('changed Kitty cutoff/settings invalidate zero immediately before discovery retirement', opts, async () => {
    await certify(); assert.ok((await read()).emptyRange(1));
    await pool.query("INSERT INTO kitty.scheme_cutoffs(period_month,scheme_name,prematured_inst_no) VALUES('2026-10-01','*',7)");
    assert.equal((await read()).emptyRange(1),null);
    await pool.query('DELETE FROM kitty.scheme_cutoffs');
    await pool.query('UPDATE targets.incentive_settings SET kitty_periods_count=2 WHERE scheme_id=1');
    assert.equal((await read()).emptyRange(1),null);
});
test('facts remain primary, including NULL, and a peer without proof stays unknown', opts, async () => {
    await certify({ kind:'month',date:today }); await monthlyRow(null);
    const report = await kitty(`${currentMonth}-01`,today,['GBA','OTHER']);
    assert.equal(report.kitty.stores.find(row=>row.branch_code==='GBA').gross_new_value,null);
    assert.equal(report.kitty.stores.find(row=>row.branch_code==='GBA').coverageSource,undefined);
    assert.equal(report.kitty.stores.find(row=>row.branch_code==='OTHER').status,'no_rows');
});
test('Sales empty range requires every eligible day, ignores pre-opening days, and exposes historical asOf', opts, async () => {
    await certify({pipeline:'sales',branchId:3});
    const coverage=await read('sales','2026-10-01','2026-10-10');
    assert.ok(coverage.emptyRange(3)); assert.equal(coverage.emptyRange(1),null);
    assert.equal(coverage.emptyRange(3,'2026-10-01','2026-10-11'),null);
    assert.equal(coverage.emptyRange(4),null);
});
test('health distinguishes certified empty from missing source data without counting fabricated observed rows', opts, async () => {
    await certify({pipeline:'sales'}); await certify();
    const report=await getReportSyncHealth({from:oldDay,to:oldDay,today});
    const branch=report.branches.find(row=>row.id===1);
    for(const pipeline of ['sales','kitty']) {
        assert.equal(branch[pipeline].daily.state,'certified_empty');
        assert.equal(branch[pipeline].daily.observedRows,0);
        assert.equal(branch[pipeline].daily.noDataDays,0);
        assert.equal(branch[pipeline].daily.certifiedEmptyDays,1);
        assert.equal(report.summary[pipeline].certifiedEmptyBranchDays,1);
    }
    assert.equal(report.sourceProofAvailable,true);
    assert.equal(report.branches.find(row=>row.id===2).sales.daily.state,'no_data');
});
