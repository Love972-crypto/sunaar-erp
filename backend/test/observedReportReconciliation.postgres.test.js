/* Owned empty loopback PostgreSQL only; no provider calls or production data. */
import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { planReportMonth, reportMonthEnd, shiftReportDay } from '../src/utils/reportSyncPlanning.js';
import { reconcileObservedMonth } from '../src/services/observedReportReconciliation.service.js';
import { enqueueJobs, claimObservedBatch, renewObservedBatch, finishAttempt, finalizeObservedAttempt,
    getSyncControlStatus } from '../src/services/reportSyncJobs.service.js';

const fixture = await requireDisposableUrl('OBSERVED_RECONCILIATION_TEST_URL',
    /^sunaar_observed_reconciliation_test_[a-z0-9_]+$/, { appPool: pool });
const opts = { skip: fixture.skip };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const month = shiftReportDay(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
const baseline = `${month}-01`, through = `${month}-03`;
const cutoffRows = [{ scheme_name: '*', prematured_inst_no: 6 }];
let owned = false;
const plan = ({ pipeline = 'kitty', periods = 3, branchId = 1, targetMonth = month, end = through, windowKind = 'day', mode = 'observed' } = {}) => ({
    ...planReportMonth({ month: targetMonth, activeSince: baseline, through: end, periods, cutoffRows, defaultCutoff: 6 })
        .find(stream => stream.pipeline === pipeline && stream.windowKind === windowKind), branchId, mode,
});
const reconcile = (stream, extra = {}) => reconcileObservedMonth({ pipeline: stream.pipeline, branchId: stream.branchId,
    month: stream.baselineFrom.slice(0, 7), currentConfigRevision: stream.configRevision, through: stream.plannedThrough, ...extra });
const setPeriods = value => pool.query('UPDATE targets.incentive_settings SET kitty_periods_count=$1 WHERE scheme_id=1', [value]);
const lease = job => ({ jobId: job.id, leaseToken: job.lease_token, leaseGeneration: job.lease_generation });
const claim = () => claimObservedBatch({ pipeline: 'kitty', workerId: 'reconciliation-fixture', minIntervalSeconds: 0 });
const snapshot = async () => JSON.stringify({
    jobs: (await pool.query('SELECT * FROM integrations.sync_jobs ORDER BY id')).rows,
    checkpoints: (await pool.query('SELECT * FROM integrations.sync_checkpoints ORDER BY pipeline,branch_id,window_kind,config_revision')).rows,
    attempts: (await pool.query('SELECT * FROM integrations.sync_attempts ORDER BY id')).rows,
});
const metadata = (batch, started) => ({ batchId: batch.batchId, sourceRows: 1, contentSha256: 'a'.repeat(64),
    sourceWarnings: [], sourceStartedAt: started, sourceFinishedAt: new Date().toISOString() });

before(async () => {
    if (!fixture.enabled) return;
    owned = true;
    await pool.query(`CREATE SCHEMA core; CREATE SCHEMA integrations; CREATE SCHEMA targets; CREATE SCHEMA kitty;
        CREATE TABLE core.branches(id integer PRIMARY KEY,code text NOT NULL,name text NOT NULL,is_active boolean NOT NULL,
            sells boolean NOT NULL,opened_on date);
        CREATE VIEW core.v_active_branches AS SELECT id,code,name,is_active,sells,opened_on AS active_since FROM core.branches;
        CREATE TABLE targets.schemes(id integer PRIMARY KEY,period_month date NOT NULL);
        CREATE TABLE targets.incentive_settings(scheme_id integer PRIMARY KEY REFERENCES targets.schemes(id),kitty_periods_count smallint NOT NULL);
        CREATE TABLE kitty.scheme_cutoffs(period_month date NOT NULL,scheme_name text NOT NULL,prematured_inst_no smallint NOT NULL,
            PRIMARY KEY(period_month,scheme_name))`);
    await pool.query(`INSERT INTO core.branches VALUES(1,'ONE','Fixture',TRUE,TRUE,$1),(2,'TWO','Peer',TRUE,TRUE,$1);
        `, [baseline]);
    await pool.query('INSERT INTO targets.schemes VALUES(1,$1)', [baseline]);
    await pool.query('INSERT INTO targets.incentive_settings VALUES(1,3)');
    await pool.query("INSERT INTO kitty.scheme_cutoffs VALUES($1,'*',6)", [baseline]);
    for (const file of ['2026_11_01_report_sync_control.sql', '2026_11_01_report_sync_observed.sql', '2026_11_01_report_sync_verified.sql']) {
        await pool.query(await fs.readFile(new URL(`../db/migrations/${file}`, import.meta.url), 'utf8'));
    }
});
beforeEach(async () => {
    if (!fixture.enabled) return;
    await pool.query('TRUNCATE integrations.sync_attempts,integrations.sync_jobs,integrations.sync_checkpoints RESTART IDENTITY');
    await pool.query("UPDATE core.branches SET name=CASE id WHEN 1 THEN 'Fixture' ELSE 'Peer' END,is_active=TRUE,sells=TRUE,opened_on=$1", [baseline]);
    await setPeriods(3);
});
after(async () => {
    try { if (owned) await pool.query('DROP SCHEMA integrations CASCADE; DROP SCHEMA targets CASCADE; DROP SCHEMA kitty CASCADE; DROP SCHEMA core CASCADE'); }
    finally { await pool.end(); await fixture.close(); }
});

test('same current revision preserves retries, cooldowns and observation receipts exactly', opts, async () => {
    const current = plan(); await enqueueJobs(current);
    await pool.query(`UPDATE integrations.sync_jobs SET status='source_blocked',last_error_code='OBSERVATION_BRANCH_UNAVAILABLE',
        next_attempt_at=clock_timestamp()+interval '6 hours',attempt_count=4,last_observation='{"sourceProofAvailable":false}'::jsonb`);
    const before = await snapshot();
    assert.deepEqual(await reconcile(current), { retired: 0, reactivated: 0, pipeline: 'kitty', branchId: 1, month, configRevision: current.configRevision });
    await reconcile(current);
    assert.equal(await snapshot(), before);
});

test('obsolete due revision retires while current cooling-down revision is not spuriously claimed', opts, async () => {
    const old = plan(); await enqueueJobs(old); await setPeriods(4);
    const current = plan({ periods: 4 }); await enqueueJobs(current);
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=clock_timestamp()+interval '6 hours' WHERE config_revision=$1", [current.configRevision]);
    assert.equal((await reconcile(current)).retired, 3);
    assert.equal(await claim(), null);
    const stale = (await pool.query('SELECT retired_at,retirement_reason,last_verified_proof FROM integrations.sync_jobs WHERE config_revision=$1', [old.configRevision])).rows;
    assert.ok(stale.every(row => row.retired_at && row.retirement_reason === 'CONFIG_SUPERSEDED' && row.last_verified_proof === null));
    assert.equal((await getSyncControlStatus()).rows.reduce((sum, row) => sum + Number(row.jobs), 0), 3);
});

test('superseded leased job is fenced, unfinished attempt closes once, and stale publisher never executes', opts, async () => {
    const old = plan(); await enqueueJobs(old);
    const batch = await claim(), job = batch.jobs[0], generation = Number(job.lease_generation);
    await setPeriods(4); const current = plan({ periods: 4 }); await enqueueJobs(current);
    await reconcile(current);
    const saved = (await pool.query('SELECT * FROM integrations.sync_jobs WHERE id=$1', [job.id])).rows[0];
    assert.equal(Number(saved.lease_generation), generation + 1);
    assert.equal(saved.lease_token, null); assert.equal(saved.status, 'retry');
    const receipt = (await pool.query('SELECT * FROM integrations.sync_attempts WHERE job_id=$1', [job.id])).rows[0];
    assert.equal(receipt.outcome, 'retry'); assert.equal(receipt.error_code, 'CONFIG_SUPERSEDED'); assert.ok(receipt.finished_at);
    assert.deepEqual(await renewObservedBatch({ leases: [lease(job)] }), { renewed: 0, lostJobIds: [String(job.id)] });
    await assert.rejects(finishAttempt({ ...lease(job), outcome: 'retry' }), { code: 'REPORT_SYNC_LEASE_LOST' });
    let published = false; const started = new Date().toISOString();
    await assert.rejects(finalizeObservedAttempt({ ...lease(job), sourceStartedAt: started, observation: metadata(batch, started),
        persist: async () => { published = true; return { observedRows: 1, existingRows: 0, insertedRows: 1, sourceProofAvailable: false }; } }),
    { code: 'REPORT_SYNC_LEASE_LOST' });
    assert.equal(published, false);
    assert.deepEqual((await pool.query('SELECT * FROM integrations.sync_attempts WHERE job_id=$1', [job.id])).rows[0], receipt);
});

test('A to B to A reactivates the original hash without duplicate jobs or losing observations', opts, async () => {
    const a = plan(); await enqueueJobs(a);
    await pool.query(`UPDATE integrations.sync_jobs SET status='observed_partial',last_observation='{"observedRows":2,"sourceProofAvailable":false}'::jsonb,
        attempt_count=7 WHERE config_revision=$1`, [a.configRevision]);
    await setPeriods(4); const b = plan({ periods: 4 }); await enqueueJobs(b); await reconcile(b);
    await setPeriods(3); assert.equal((await enqueueJobs(a)).inserted, 0);
    const result = await reconcile(a); assert.equal(result.retired, 3); assert.equal(result.reactivated, 3);
    const restored = (await pool.query('SELECT * FROM integrations.sync_jobs WHERE config_revision=$1 ORDER BY id', [a.configRevision])).rows;
    assert.ok(restored.every(job => job.retired_at === null && job.status === 'pending' && Number(job.attempt_count) === 7
        && job.last_observation.observedRows === 2 && job.last_verified_proof === null));
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_jobs')).rows[0].n, 6);
    const next = await claim(); assert.ok(next.jobs.every(job => job.config_revision === a.configRevision));
});

test('stale caller configuration is rejected without mutating the queue', opts, async () => {
    const old = plan(); await enqueueJobs(old); const uncommittedConfigPlan = plan({ periods: 4 }); await enqueueJobs(uncommittedConfigPlan);
    const before = await snapshot();
    await assert.rejects(reconcile(uncommittedConfigPlan), { code: 'OBSERVATION_CONFIGURATION_CHANGED' });
    assert.equal(await snapshot(), before);
});

test('missing replacement day cannot retire a longer existing prefix', opts, async () => {
    await enqueueJobs(plan()); await setPeriods(4);
    const incomplete = plan({ periods: 4, end: `${month}-02` }); await enqueueJobs(incomplete);
    const before = await snapshot();
    await assert.rejects(reconcile(incomplete), { code: 'REPORT_SYNC_REPLACEMENT_MISSING' });
    assert.equal(await snapshot(), before);
});

test('current active lease stays usable and its immutable completion remains when an older revision retires', opts, async () => {
    await enqueueJobs(plan()); await setPeriods(4); const current = plan({ periods: 4 }); await enqueueJobs(current);
    // Make only the actual current plan due, so the source request can already be running.
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=clock_timestamp()+interval '1 hour' WHERE config_revision<>$1", [current.configRevision]);
    const batch = await claim(), job = batch.jobs[0];
    await reconcile(current);
    assert.deepEqual(await renewObservedBatch({ leases: [lease(job)] }), { renewed: 1, lostJobIds: [] });
    await finishAttempt({ ...lease(job), outcome: 'source_blocked', errorCode: 'SOURCE_TIMEOUT' });
    const done = (await pool.query('SELECT * FROM integrations.sync_attempts WHERE job_id=$1', [job.id])).rows[0];
    await reconcile(current);
    assert.deepEqual((await pool.query('SELECT * FROM integrations.sync_attempts WHERE job_id=$1', [job.id])).rows[0], done);
});

test('other branches, pipelines, months, monthly and period jobs are preserved', opts, async () => {
    const old = plan(); await enqueueJobs(old);
    await enqueueJobs(plan({ branchId: 2 })); await enqueueJobs(plan({ pipeline: 'sales' }));
    await enqueueJobs(plan({ targetMonth: today.slice(0, 7), end: today }));
    await enqueueJobs(plan({ windowKind: 'month', end: reportMonthEnd(month), mode: 'shadow' }));
    await enqueueJobs(plan({ windowKind: 'period', end: reportMonthEnd(month), mode: 'shadow' }));
    const untouchedSql = `SELECT * FROM integrations.sync_jobs WHERE branch_id<>1 OR pipeline<>'kitty' OR window_kind<>'day'
        OR window_start>=$1::date ORDER BY id`;
    const before = (await pool.query(untouchedSql, [`${today.slice(0, 7)}-01`])).rows;
    await setPeriods(4); const current = plan({ periods: 4 }); await enqueueJobs(current); await reconcile(current);
    assert.deepEqual((await pool.query(untouchedSql, [`${today.slice(0, 7)}-01`])).rows, before);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_checkpoints WHERE verified_through IS NOT NULL')).rows[0].n, 0);
});

test('authoritative jobs or protected retirement never reactivate legacy observations', opts, async () => {
    const current = plan(); await enqueueJobs(current);
    await pool.query("UPDATE integrations.sync_jobs SET mode='live',source_id='fixture-source' WHERE id=(SELECT MIN(id) FROM integrations.sync_jobs)");
    const before = await snapshot();
    await assert.rejects(reconcile(current), { code: 'REPORT_LEGACY_PUBLICATION_DISABLED' });
    assert.equal(await snapshot(), before);
    await pool.query("UPDATE integrations.sync_jobs SET mode='observed',source_id=NULL,retired_at=clock_timestamp(),retirement_reason='AUTHORITATIVE_SOURCE_ENABLED'");
    const protectedState = await snapshot();
    await assert.rejects(reconcile(current), { code: 'REPORT_LEGACY_PUBLICATION_DISABLED' });
    assert.equal(await snapshot(), protectedState);
});

test('failure after lease fencing rolls back job, checkpoint and unfinished attempt together', opts, async () => {
    await enqueueJobs(plan()); await claim(); await setPeriods(4); const current = plan({ periods: 4 }); await enqueueJobs(current);
    const before = await snapshot();
    const failingDb = { connect: async () => {
        const client = await pool.connect();
        return { release: error => client.release(error), query: (sql, params) => {
            if (typeof sql === 'string' && sql.startsWith('UPDATE integrations.sync_checkpoints SET retired_at=clock_timestamp()'))
                throw new Error('fixture retirement rollback');
            return client.query(sql, params);
        } };
    } };
    await assert.rejects(reconcileObservedMonth({ pipeline: 'kitty', branchId: 1, month, currentConfigRevision: current.configRevision, through },
        { db: failingDb }), /fixture retirement rollback/);
    assert.equal(await snapshot(), before);
});

test('a concurrent committed config change is reread after waiting for configuration locks', opts, async () => {
    const current = plan(); await enqueueJobs(current);
    const writer = await pool.connect(); let outcome;
    try {
        await writer.query('BEGIN'); await writer.query('UPDATE targets.incentive_settings SET kitty_periods_count=4 WHERE scheme_id=1');
        outcome = reconcile(current).then(value => ({ value }), error => ({ error }));
        let waiting = false;
        for (let i = 0; i < 100; i++) {
            waiting = (await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_locks WHERE relation='targets.incentive_settings'::regclass
                AND mode='ShareLock' AND NOT granted) AS waiting`)).rows[0].waiting;
            if (waiting) break;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(waiting, true);
        await writer.query('COMMIT');
        assert.equal((await outcome).error?.code, 'OBSERVATION_CONFIGURATION_CHANGED');
        assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_jobs WHERE retired_at IS NOT NULL')).rows[0].n, 0);
    } finally { await writer.query('ROLLBACK'); writer.release(); if (outcome) await outcome; }
});

test('ineligible roster and invalid request cannot change queued work', opts, async () => {
    const current = plan(); await enqueueJobs(current); const before = await snapshot();
    await pool.query('UPDATE core.branches SET sells=FALSE WHERE id=1');
    await assert.rejects(reconcile(current), { code: 'REPORT_SYNC_BRANCH_INELIGIBLE' });
    await assert.rejects(reconcile(current, { currentConfigRevision: 'not-a-revision' }), { code: 'REPORT_SYNC_INPUT_INVALID' });
    assert.equal(await snapshot(), before);
});
