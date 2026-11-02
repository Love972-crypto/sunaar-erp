import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { persistObservedKittyDayTx, cutoffFingerprint, replaceDay } from '../src/services/kittyStorage.service.js';

// Synthetic writes only, in a fresh explicitly named loopback database. The
// suite never creates/drops databases or invokes any MSSQL/source procedure.
const disposable = await requireDisposableUrl('KITTY_OBSERVED_TEST_URL', /^sunaar_kitty_observed_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const date = '2026-10-15';
const branch = { id: 1, code: 'TST', active_since: '2026-01-01' };
const fingerprint = cutoffFingerprint('2026-10', []);
const row = (rso = 'First-1', value = 100) => ({
    store_code: 'TST', rso_name_raw: rso, new_acc_total: 1, new_value_total: value, pre_acc_total: 0, pre_value_total: 10,
    schemes: { BDN: { new_acc: 1, new_value: value, pre_acc: 0, pre_value: 10, cutoff: 6 } },
    raw_row: { BO_CODE: 'TST', RSO_NAME: rso, BDN_NEWACC: 1, BDN_NEWVALUE: value, BDN_PREACC: 0, BDN_PREVALUE: 10 },
});
const input = (rows, extra = {}) => ({ date, branch, serviceRows: rows, sourceStartedAt: new Date(), expectedCutoffFingerprint: fingerprint, ...extra });
const publish = async (rows, extra = {}, commit = true) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout='150ms'");
        await client.query("SET LOCAL statement_timeout='3s'");
        const result = await persistObservedKittyDayTx(client, input(rows, extra));
        await client.query(commit ? 'COMMIT' : 'ROLLBACK');
        return result;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
};
const count = async table => Number((await pool.query(`SELECT COUNT(*) AS n FROM kitty.${table}`)).rows[0].n);
const seed = async (rows = [row()]) => {
    await publish(rows);
    await pool.query("UPDATE kitty.period_performance SET synced_at='2026-10-16T00:00:00Z'");
    await pool.query('DELETE FROM kitty.sync_log');
};
before(async () => {
    if (!disposable.enabled) return;
    await pool.query(`CREATE SCHEMA core;
        CREATE TABLE core.branches(id int PRIMARY KEY,code text UNIQUE NOT NULL,is_active boolean NOT NULL,sells boolean NOT NULL,active_since date);
        CREATE VIEW core.v_active_branches AS SELECT * FROM core.branches;
        INSERT INTO core.branches VALUES(1,'TST',TRUE,TRUE,'2026-01-01'),(2,'OTHER',TRUE,TRUE,'2026-01-01');`);
    await pool.query(await fs.readFile(new URL('../db/kitty-schema.sql', import.meta.url), 'utf8'));
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_10_01_kitty_day_windows.sql', import.meta.url), 'utf8'));
});
beforeEach(async () => {
    if (!disposable.enabled) return;
    await pool.query('DELETE FROM kitty.period_performance');
    await pool.query('DELETE FROM kitty.sync_log');
    await pool.query('DELETE FROM kitty.scheme_cutoffs');
    await pool.query("UPDATE core.branches SET is_active=TRUE,sells=TRUE,active_since='2026-01-01'");
});
after(async () => { await pool.end(); await disposable.close(); });

test('caller rollback removes both observed facts and their partial receipt; helper never commits', { skip }, async () => {
    assert.deepEqual(await publish([row()], {}, false), { observedRows: 1, existingRows: 0, insertedRows: 1, sourceProofAvailable: false });
    assert.equal(await count('period_performance'), 0);
    assert.equal(await count('sync_log'), 0);
    const client = await pool.connect();
    try { await assert.rejects(persistObservedKittyDayTx(client, input([row()])), { code: '25P01' }); }
    finally { client.release(); }
    assert.equal(await count('period_performance'), 0, 'an explicit caller transaction is required');
});

test('missing-only publication is idempotent, preserves other branches and records no completeness proof', { skip }, async () => {
    await seed();
    await pool.query(`INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,window_kind,store_code,rso_name_raw,_branch_id,new_value_total)
        VALUES('2026-10-01',-15,$1,$1,'day','OTHER','Other-9',2,999)`, [date]);
    assert.deepEqual(await publish([row(), row('Second-2', 200)]), { observedRows: 2, existingRows: 1, insertedRows: 1, refreshedRows: 1, sourceProofAvailable: false });
    await pool.query("UPDATE kitty.period_performance SET synced_at='2026-01-01T00:00:00Z'");
    assert.equal((await publish([row(), row('Second-2', 200)])).insertedRows, 0);
    assert.equal(await count('period_performance'), 3);
    assert.equal((await pool.query("SELECT new_value_total::text AS value FROM kitty.period_performance WHERE store_code='OTHER'")).rows[0].value, '999.00');
    const logs = (await pool.query('SELECT status,inserted,deleted,sp_rows,error FROM kitty.sync_log ORDER BY id')).rows;
    assert.deepEqual(logs.map(log => [log.status, log.inserted, log.deleted, log.sp_rows]), [['partial', 1, 0, 2], ['partial', 0, 0, 2]]);
    assert.ok(logs.every(log => /unverified/.test(log.error) && !/First|Second/.test(log.error)), 'receipt carries no RSO/customer data');
});

test('empty, malformed metrics, inconsistent totals, and ambiguous employee rows publish nothing', { skip }, async () => {
    const malformed = [];
    const change = fn => { const value = row(); fn(value); malformed.push([value]); };
    change(r => { delete r.schemes.BDN.pre_value; });
    change(r => { r.schemes.BDN.new_value = ''; });
    change(r => { r.new_value_total = true; });
    change(r => { r.new_acc_total = 1.5; });
    change(r => { r.schemes.BDN.new_value = 100.001; r.new_value_total = 100.001; });
    change(r => { r.new_value_total = 999; });
    change(r => { r.schemes.BDN.cutoff = null; });
    change(r => { r.rso_name_raw = 'Untrackable'; });
    change(r => { r.store_code = 'OTHER'; });
    change(r => { r.raw_row = {}; });
    malformed.push([row(), row()], [row(), row('Renamed-1')]);
    await assert.rejects(publish([]), { code: 'KITTY_OBSERVED_EMPTY' });
    for (const rows of malformed) await assert.rejects(publish(rows), error => /^KITTY_OBSERVED_(INPUT_INVALID|IDENTITY_AMBIGUOUS)$/.test(error.code));
    assert.equal(await count('period_performance'), 0);
    assert.equal(await count('sync_log'), 0);
});

test('every existing row must remain present with identical metrics, scheme distribution, raw evidence and RSO identity', { skip }, async () => {
    await seed([row(), row('Second-2', 200)]);
    const conflicts = [[row()], [row('Renamed-1'), row('Second-2', 200)], [row('First-1', 101), row('Second-2', 200)]];
    const redistributed = row(); redistributed.schemes = { RENAMED: redistributed.schemes.BDN };
    conflicts.push([redistributed, row('Second-2', 200)]);
    const changedRaw = row(); changedRaw.raw_row.extra = 'changed'; conflicts.push([changedRaw, row('Second-2', 200)]);
    for (const rows of conflicts) await assert.rejects(publish(rows), { code: 'KITTY_OBSERVED_CONFLICT' });
    await pool.query("UPDATE kitty.period_performance SET _branch_id=2 WHERE rso_name_raw='First-1'");
    await assert.rejects(publish([row(), row('Second-2', 200)]), { code: 'KITTY_OBSERVED_CONFLICT' });
    assert.equal(await count('period_performance'), 2);
    assert.equal(await count('sync_log'), 0);
});

test('newer stored rows block stale observations even when every value agrees', { skip }, async () => {
    await seed();
    const sourceStartedAt = new Date();
    await pool.query("UPDATE kitty.period_performance SET synced_at=clock_timestamp()+interval '1 second'");
    await assert.rejects(publish([row(), row('Second-2')], { sourceStartedAt }), { code: 'KITTY_OBSERVED_SOURCE_STALE' });
    assert.equal(await count('period_performance'), 1);
    assert.equal(await count('sync_log'), 0);
});

test('a newer normal day replacement cannot resurrect a removed branch; success receipt is atomic with publication', { skip }, async () => {
    await seed();
    const sourceStartedAt = new Date();
    const other = row('Other-9'); other.store_code = 'OTHER'; other.raw_row.BO_CODE = 'OTHER';
    await replaceDay(date, [other], { source: 'normal-publication-fixture' });
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM kitty.period_performance WHERE code='TST'")).rows[0].n, 0);
    await assert.rejects(publish([row()], { sourceStartedAt }), { code: 'KITTY_OBSERVED_SOURCE_STALE' });
    const success = (await pool.query("SELECT finished_at > $1::timestamptz AS newer FROM kitty.sync_log WHERE status='success'", [sourceStartedAt.toISOString()])).rows;
    assert.deepEqual(success, [{ newer: true }]);
    // Failure to persist the receipt must roll back the replacement itself.
    await pool.query(`CREATE FUNCTION kitty.reject_test_success() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic receipt failure'; END $$;
        CREATE TRIGGER reject_test_success BEFORE UPDATE ON kitty.sync_log FOR EACH ROW
        WHEN (NEW.status='success') EXECUTE FUNCTION kitty.reject_test_success();`);
    try { await assert.rejects(replaceDay(date, [row('Replacement-3')], { source: 'receipt-failure-fixture' }), /synthetic receipt failure/); }
    finally { await pool.query('DROP TRIGGER reject_test_success ON kitty.sync_log; DROP FUNCTION kitty.reject_test_success()'); }
    assert.deepEqual((await pool.query('SELECT store_code,rso_name_raw FROM kitty.period_performance')).rows, [{ store_code: 'OTHER', rso_name_raw: 'Other-9' }]);
});

test('input evidence is frozen before lock waits and timestamps record publication rather than transaction start', { skip }, async () => {
    const client = await pool.connect(), original = row(), originalBranch = { ...branch };
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_sleep(0.02)');
        let intercepted = false;
        const proxy = { query: async (sql, params) => {
            if (!intercepted) {
                intercepted = true;
                original.raw_row.BDN_NEWVALUE = 999;
                original.schemes.BDN.new_value = 999;
                originalBranch.id = 2; originalBranch.code = 'OTHER';
            }
            return client.query(sql, params);
        } };
        await persistObservedKittyDayTx(proxy, input([original], { branch: originalBranch }));
        const saved = (await client.query(`SELECT _branch_id,new_value_total::text AS value,raw_row->>'BDN_NEWVALUE' AS raw_value,
            synced_at>transaction_timestamp() AS publication_time FROM kitty.period_performance`)).rows[0];
        assert.deepEqual(saved, { _branch_id: 1, value: '100.00', raw_value: '100', publication_time: true });
        await client.query('ROLLBACK');
    } finally { await client.query('ROLLBACK'); client.release(); }
});

test('closed date, current roster/opening and cutoff snapshot are checked again before insertion', { skip }, async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    for (const extra of [{ date: today }, { date: '2026-02-30' }, { date: '2025-12-31' }, { expectedCutoffFingerprint: undefined },
        { sourceStartedAt: 'invalid' }, { sourceStartedAt: '2026-10-15T10:00:00Z' }])
        await assert.rejects(publish([row()], extra), { code: 'KITTY_OBSERVED_INPUT_INVALID' });
    await pool.query("UPDATE core.branches SET active_since='2026-02-01' WHERE id=1");
    await assert.rejects(publish([row()]), { code: 'KITTY_OBSERVED_BRANCH_CHANGED' });
    await pool.query("UPDATE core.branches SET active_since='2026-01-01',sells=FALSE WHERE id=1");
    await assert.rejects(publish([row()]), { code: 'KITTY_OBSERVED_BRANCH_CHANGED' });
    await pool.query('UPDATE core.branches SET sells=TRUE WHERE id=1');
    await pool.query("INSERT INTO kitty.scheme_cutoffs(period_month,scheme_name,prematured_inst_no) VALUES('2026-10-01','*',7)");
    await assert.rejects(publish([row()]), { code: 'KITTY_OBSERVED_CUTOFF_CHANGED' });
    const expectedCutoffFingerprint = cutoffFingerprint('2026-10', [{ scheme_name: '*', prematured_inst_no: 7 }]);
    await assert.rejects(publish([row()], { expectedCutoffFingerprint }), { code: 'KITTY_OBSERVED_CUTOFF_CHANGED' });
    const correct = row(); correct.schemes.BDN.cutoff = 7;
    assert.equal((await publish([correct], { expectedCutoffFingerprint })).insertedRows, 1);
});

test('ordinary writers serialize with the admission check and a held config write cannot race publication', { skip }, async () => {
    const writer = await pool.connect();
    try {
        await writer.query('BEGIN');
        await writer.query('LOCK TABLE kitty.period_performance IN ROW EXCLUSIVE MODE');
        await assert.rejects(publish([row()]), { code: '55P03' });
        await writer.query('ROLLBACK');
        await writer.query('BEGIN');
        await writer.query("SELECT pg_advisory_xact_lock(hashtext('kitty.scheme_cutoffs'), 202610)");
        await assert.rejects(publish([row()]), { code: '55P03' });
    } finally { await writer.query('ROLLBACK'); writer.release(); }
    assert.equal(await count('period_performance'), 0);
    assert.equal(await count('sync_log'), 0);
});

const openOptions = () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    return { date: today, allowOpenDay: true, expectedCutoffFingerprint: cutoffFingerprint(today.slice(0, 7), []) };
};
const seedOpen = async (rows = [row()]) => {
    await publish(rows, openOptions());
    await pool.query("UPDATE kitty.period_performance SET synced_at='2026-01-01T00:00:00Z'");
    await pool.query('DELETE FROM kitty.sync_log');
};
test('explicit current day admits monotonic NEW/PRE growth and new RSOs, with net derived even when net decreases', { skip }, async () => {
    const initial = row(); initial.raw_row.GRANDACC = 1; initial.raw_row.GRANDVALUE = 90;
    await seedOpen([initial]);
    const growth = row('First-1', 150);
    growth.new_acc_total = growth.schemes.BDN.new_acc = growth.raw_row.BDN_NEWACC = 2;
    growth.pre_acc_total = growth.schemes.BDN.pre_acc = growth.raw_row.BDN_PREACC = 1;
    growth.pre_value_total = growth.schemes.BDN.pre_value = growth.raw_row.BDN_PREVALUE = 120;
    growth.raw_row.GRANDACC = 1; growth.raw_row.GRANDVALUE = 30;
    const receipt = await publish([growth, row('Second-2', 200)], openOptions());
    assert.deepEqual(receipt, { observedRows: 2, existingRows: 1, insertedRows: 1, updatedRows: 1, refreshedRows: 1, sourceProofAvailable: false });
    const saved = (await pool.query("SELECT new_acc_total,pre_acc_total,net_acc_total,new_value_total::text AS new_value,pre_value_total::text AS pre_value,net_value_total::text AS net_value FROM kitty.period_performance WHERE rso_name_raw='First-1'")).rows[0];
    assert.deepEqual(saved, { new_acc_total: 2, pre_acc_total: 1, net_acc_total: 1, new_value: '150.00', pre_value: '120.00', net_value: '30.00' });
    const log = (await pool.query('SELECT status,error FROM kitty.sync_log')).rows[0];
    assert.equal(log.status, 'partial'); assert.equal(JSON.parse(log.error).updated_rows, 1);
    await pool.query("UPDATE kitty.period_performance SET synced_at='2026-01-01T00:00:00Z'");
    assert.equal((await publish([growth, row('Second-2', 200)], openOptions())).updatedRows, 0);
});

test('current day rejects any decreasing scheme metric, missing old scheme/raw field, changed identity or metadata', { skip }, async () => {
    await seedOpen();
    const variants = [];
    for (const field of ['new_acc', 'new_value', 'pre_acc', 'pre_value']) {
        const changed = row(); changed.schemes.BDN[field] -= 1; changed[`${field}_total`] = changed.schemes.BDN[field]; variants.push(changed);
    }
    const shifted = row('First-1', 120); shifted.schemes.BDN.new_value = 90;
    shifted.schemes.EXTRA = { new_acc: 0, new_value: 30, pre_acc: 0, pre_value: 0, cutoff: 6 }; variants.push(shifted);
    const removed = row(); removed.schemes = { OTHER: removed.schemes.BDN }; variants.push(removed);
    const absentField = row(); delete absentField.raw_row.BDN_PREVALUE; variants.push(absentField);
    const metadata = row(); metadata.raw_row.UNRELATED = 'changed'; variants.push(metadata);
    variants.push(row('Renamed-1'));
    for (const changed of variants) await assert.rejects(publish([changed], openOptions()), { code: 'KITTY_OBSERVED_CONFLICT' });
    assert.equal((await pool.query('SELECT new_value_total::text AS value FROM kitty.period_performance')).rows[0].value, '100.00');
    assert.equal(await count('sync_log'), 0);
});

test('current day cannot drop existing rows, future dates stay forbidden and already post-close rows remain strict', { skip }, async () => {
    await seedOpen([row(), row('Second-2')]);
    await assert.rejects(publish([row()], openOptions()), { code: 'KITTY_OBSERVED_CONFLICT' });
    const today = openOptions().date;
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    await assert.rejects(publish([row()], { ...openOptions(), date: tomorrow }), { code: 'KITTY_OBSERVED_INPUT_INVALID' });
    await assert.rejects(publish([row()], { ...openOptions(), sourceStartedAt: '2026-01-01T00:00:00Z' }), { code: 'KITTY_OBSERVED_INPUT_INVALID' });
    await seed();
    await assert.rejects(publish([row('First-1', 101)], { allowOpenDay: true }), { code: 'KITTY_OBSERVED_CONFLICT' });
});

test('caller rollback restores current-day updates and removes newly inserted rows and receipts', { skip }, async () => {
    await seedOpen();
    const receipt = await publish([row('First-1', 200), row('Second-2')], openOptions(), false);
    assert.equal(receipt.updatedRows, 1); assert.equal(receipt.insertedRows, 1);
    assert.equal(await count('period_performance'), 1);
    assert.equal((await pool.query('SELECT new_value_total::text AS value FROM kitty.period_performance')).rows[0].value, '100.00');
    assert.equal(await count('sync_log'), 0);
});

const seedUnclosed = async (rows = [row()]) => {
    await seed(rows);
    await pool.query("UPDATE kitty.period_performance SET synced_at='2026-10-15T10:00:00Z' WHERE period_start=$1::date", [date]);
};

test('after midnight an open snapshot may catch up monotonically once and remains unverified', { skip }, async () => {
    await seedUnclosed();
    const growth = row('First-1', 150);
    growth.pre_value_total = growth.schemes.BDN.pre_value = growth.raw_row.BDN_PREVALUE = 100;
    const receipt = await publish([growth, row('Second-2', 200)]);
    assert.deepEqual(receipt, { observedRows: 2, existingRows: 1, insertedRows: 1, updatedRows: 1, refreshedRows: 1, sourceProofAvailable: false });
    const saved = (await pool.query(`SELECT new_value_total::text AS gross,pre_value_total::text AS premature,
        net_value_total::text AS net,synced_at >= ((period_start+1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS after_close
        FROM kitty.period_performance WHERE rso_name_raw='First-1'`)).rows[0];
    assert.deepEqual(saved, { gross: '150.00', premature: '100.00', net: '50.00', after_close: true });
    const log = (await pool.query('SELECT status,error FROM kitty.sync_log')).rows[0], details = JSON.parse(log.error);
    assert.equal(log.status, 'partial'); assert.equal(details.source_completeness, 'unverified');
    assert.equal(details.open_day, false); assert.equal(details.open_snapshot_promotions, 1); assert.equal(details.updated_rows, 1);
    // A later changed closed observation still requires authoritative reconciliation.
    const later = structuredClone(growth); later.new_value_total = later.schemes.BDN.new_value = later.raw_row.BDN_NEWVALUE = 151;
    await assert.rejects(publish([later, row('Second-2', 200)]), { code: 'KITTY_OBSERVED_CONFLICT' });
});

test('an identical post-close observation refreshes only the matched branch and logs no invented metric update', { skip }, async () => {
    await seedUnclosed();
    await pool.query(`INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,window_kind,
        store_code,code,rso_name_raw,_branch_id,new_value_total,synced_at)
        VALUES('2026-10-01',-15,$1,$1,'day','OTHER','OTHER','Other-9',2,999,'2026-10-15T10:00:00Z')`, [date]);
    const peer = (await pool.query("SELECT * FROM kitty.period_performance WHERE _branch_id=2")).rows[0];
    const receipt=await publish([row()]);
    assert.deepEqual(receipt,{observedRows:1,existingRows:1,insertedRows:0,refreshedRows:1,sourceProofAvailable:false});
    assert.equal((await pool.query(`SELECT synced_at >= ((period_start+1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS after_close
        FROM kitty.period_performance WHERE _branch_id=1`)).rows[0].after_close, true);
    assert.deepEqual((await pool.query('SELECT * FROM kitty.period_performance WHERE _branch_id=2')).rows[0], peer);
    const details = JSON.parse((await pool.query('SELECT error FROM kitty.sync_log')).rows[0].error);
    assert.equal(details.updated_rows, 0); assert.equal(details.refreshed_rows, 1); assert.equal(details.open_snapshot_promotions, 1);
});

test('rollover promotion rejects decreasing metrics, missing identities and lost schemes atomically', { skip }, async () => {
    await seedUnclosed([row(), row('Second-2', 200)]);
    const before = (await pool.query('SELECT * FROM kitty.period_performance ORDER BY rso_name_raw')).rows;
    const lostScheme = row(); lostScheme.schemes = { CHANGED: lostScheme.schemes.BDN };
    for (const rows of [[row('First-1', 99), row('Second-2', 200)], [row('First-1', 150)],
        [lostScheme, row('Second-2', 200)], [row('Renamed-1', 150), row('Second-2', 200)]]) {
        await assert.rejects(publish([...rows, row('New-3', 300)]), { code: 'KITTY_OBSERVED_CONFLICT' });
    }
    assert.deepEqual((await pool.query('SELECT * FROM kitty.period_performance ORDER BY rso_name_raw')).rows, before);
    assert.equal(await count('sync_log'), 0);
});

test('rollover eligibility is per row and the exact IST closing instant is already closed', { skip }, async () => {
    await seedUnclosed([row(), row('Second-2', 200)]);
    await pool.query("UPDATE kitty.period_performance SET synced_at='2026-10-15T18:30:00Z' WHERE rso_name_raw='Second-2'");
    await assert.rejects(publish([row('First-1', 150), row('Second-2', 201)]), { code: 'KITTY_OBSERVED_CONFLICT' });
    assert.equal((await pool.query("SELECT new_value_total::text AS value FROM kitty.period_performance WHERE rso_name_raw='First-1'")).rows[0].value, '100.00');
    const result = await publish([row('First-1', 150), row('Second-2', 200)]);
    assert.equal(result.updatedRows, 1);
});

test('rollback restores rollover metrics, observation times and the partial receipt', { skip }, async () => {
    await seedUnclosed();
    const before = (await pool.query('SELECT * FROM kitty.period_performance')).rows;
    assert.equal((await publish([row('First-1', 200), row('Second-2')], {}, false)).updatedRows, 1);
    assert.deepEqual((await pool.query('SELECT * FROM kitty.period_performance')).rows, before);
    assert.equal(await count('sync_log'), 0);
});

test('source-certified day remains protected even if an old observation timestamp predates closing', { skip }, async () => {
    await seedUnclosed();
    await pool.query(`INSERT INTO kitty.sync_log(month_key,sync_kind,source,status,finished_at)
        VALUES($1,'day','verified-report-sync','verified',NOW())`, [`${date}#B1`]);
    await assert.rejects(publish([row('First-1', 200)]), { code: 'KITTY_VERIFIED_SCOPE_PROTECTED' });
    assert.equal((await pool.query('SELECT new_value_total::text AS value FROM kitty.period_performance')).rows[0].value, '100.00');
});
