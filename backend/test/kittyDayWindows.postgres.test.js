/* Kitty day windows on real PostgreSQL (owner decision 24-Sep-2026: "Haan,
 * roz ka record lo").
 *
 * Runs only against a freshly created, empty loopback database named
 * sunaar_kitty_day_test_*, given as KITTY_DAY_WINDOWS_TEST_URL, with DB_*
 * pointing at the same database (requireDisposableUrl). MSSQL is a module
 * mock (the runner adds --experimental-test-module-mocks): the real sync
 * (stitch, cut-offs, scheme registry) and the real storage run against the
 * real kitty schema plus migrations/2026_10_01_kitty_day_windows.sql, applied
 * twice. It checks that:
 *   - the migration is idempotent, marks existing rows 'period', and its CHECK
 *     keeps day rows (period_no = −day, one date) apart from periods
 *   - a sync writes today's and yesterday's IST day windows, re-running a day
 *     replaces it, a failed day is logged (no server address or password in
 *     the stored error) and keeps its stored rows, and the sync_log rows read
 *     as days
 *   - day rows never reach the period sync (stored windows, prune, replace)
 *     nor the incentive engine's period readers
 *   - the range read answers a one-day range from its stored day exactly (a
 *     showroom without rows that day is No data, never 0); a missing day, a
 *     past day last written before it ended, and any range of several days
 *     keep the covering period; month to date stays the month table
 * The database is never created, reused or dropped here. */
import test, { before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { rsoKeyOf } from '../src/utils/rso.js';

/* JewelDB, one recordset per day (dd/mm/yyyy); `failing` days throw. */
const row = (bo, rso, value, accounts) => ({ BO_CODE: bo, RSO_NAME: rso, 'BDN 20_NEWACC': accounts, 'BDN 20_NEWVALUE': value, 'BDN 20_PREACC': 0, 'BDN 20_PREVALUE': 0 });
const jewelDb = {
    days: new Map([
        ['24/09/2026', [row('CHK', 'A-1', 40000, 2), row('CHK', 'B-2', 10000, 1), row('ZER', 'Z-9', 0, 0), row('N18', 'N-5', 7000, 1)]],
        ['23/09/2026', [row('CHK', 'A-1', 25000, 1), row('DLK', 'C-3', 30000, 3), row('ZER', 'Z-9', 0, 0)]],
        ['31/08/2026', [row('CHK', 'A-1', 12000, 1)]],
    ]),
    failing: new Set(),
    failWith: 'JewelDB timeout',
    calls: [],
};
mock.module(new URL('../src/config/mssql.js', import.meta.url).href, { namedExports: {
    sql: { VarChar: (length) => ({ type: 'VarChar', length }), Int: 'Int' },
    resetPool: () => {},
    getPool: async () => ({
        request: () => {
            const inputs = {};
            const request = {
                on: () => request,
                removeListener: () => request,
                input: (name, _type, value) => { inputs[name] = value; return request; },
                execute: async () => {
                    const from = inputs.FromDateInpuT, to = inputs.ToDateInput;
                    jewelDb.calls.push([from, to]);
                    if (from !== to) throw new Error('only day windows are fetched in this suite');
                    if (jewelDb.failing.has(from)) throw Object.assign(new Error(jewelDb.failWith), { code: 'EREQUEST' });
                    return { recordset: jewelDb.days.get(from) || [] };
                },
            };
            return request;
        },
    }),
} });

const disposable = await requireDisposableUrl('KITTY_DAY_WINDOWS_TEST_URL', /^sunaar_kitty_day_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const { syncDayWindows } = await import('../src/services/kitty.service.js');
const { getStoredPeriodWindows, prunePeriodsAbove, replacePeriod, dayWindowStorageReady,
    restoreMissingBranchWindows, getDayRepairCandidates, pruneSyncLog, logWindowSyncFailure, getHistoricalPeriodRepair } = await import('../src/services/kittyStorage.service.js');
const { kittyForRange } = await import('../src/services/kittyWindow.service.js');

/* The incentive engine's private period readers, reached the way
   rsoIncentiveMath.test.js reaches the splitter: the source re-read, its
   imports made absolute (same pool), re-imported with one export line. */
const serviceUrl = new URL('../src/services/targets.service.js', import.meta.url);
const require = createRequire(serviceUrl);
const targetsSource = (await fs.readFile(serviceUrl, 'utf8')).replace(/^(import[^\n]+from )'([^']+)'/gm,
    (_, prefix, specifier) => `${prefix}'${specifier.startsWith('.') ? new URL(specifier, serviceUrl).href : pathToFileURL(require.resolve(specifier)).href}'`);
const { kittyStoredWindows, kittyPeriodsByRso } = await import(`data:text/javascript;base64,${Buffer.from(
    `${targetsSource}\nexport { kittyStoredWindows, kittyPeriodsByRso };`).toString('base64')}`);

const admin = { role: 'admin' };
const TODAY = '2026-09-24';
/* 00:00 IST on 24-Sep is 18:30 UTC on the 23rd: the server's UTC date is still the 23rd. */
const MIDNIGHT_IST_SEP_24 = new Date('2026-09-23T18:30:00Z');
const MIGRATION = new URL('../db/migrations/2026_10_01_kitty_day_windows.sql', import.meta.url);

const month = (branch, store, rso, value, accounts) => pool.query(
    `INSERT INTO kitty.monthly_performance(period_month,store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total)
     VALUES('2026-09-01',$1,$1,$2,$3,$4,$5,$6)`, [store, rso, rsoKeyOf(rso), branch, value, accounts]);
const period = (no, start, end, branch, store, rso, value, accounts) => pool.query(
    `INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total)
     VALUES('2026-09-01',$1,$2,$3,$4,$4,$5,$6,$7,$8,$9)`, [no, start, end, store, rso, rsoKeyOf(rso), branch, value, accounts]);
const count = async (sql, params = []) => Number((await pool.query(sql, params)).rows[0].n);
const dayRows = (day) => pool.query(
    `SELECT store_code, rso_name_raw, period_no, window_kind, period_start::text AS s, period_end::text AS e, _branch_id,
            new_value_total::float AS v, new_acc_total AS a
       FROM kitty.period_performance WHERE window_kind = 'day' AND period_start = $1::date ORDER BY store_code, rso_name_raw`, [day]);

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, disposable.database);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core;
        CREATE TABLE IF NOT EXISTS core.branches(id int PRIMARY KEY,code text NOT NULL UNIQUE,name text,is_active boolean NOT NULL,active_since date,sells boolean NOT NULL DEFAULT TRUE);
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since,b.sells FROM core.branches b; -- production shape: no WHERE`);
    for (const file of ['kitty-schema.sql', 'collections-schema.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS kitty.monthly_performance_fixture PARTITION OF kitty.monthly_performance DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS collections.daily_performance_fixture PARTITION OF collections.daily_performance DEFAULT');
    await pool.query(`INSERT INTO core.branches VALUES
        (1,'CHK','Sector 22',TRUE,'2024-01-01',TRUE),(2,'DLK','Delhi',TRUE,'2024-01-01',TRUE),
        (3,'N18','Opened later',TRUE,'2026-09-22',TRUE),(4,'KHO','Warehouse',TRUE,'2024-01-01',FALSE),
        (6,'ZER','Zero kitty',TRUE,'2024-01-01',TRUE)`);
    await month(1, 'CHK', 'A-1', 3000000, 30); await month(2, 'DLK', 'C-3', 500000, 5); await month(6, 'ZER', 'Z-9', 0, 0);
    /* K = 3 periods written BEFORE the migration, as production has them. */
    for (const [no, start, end] of [[1, '2026-09-01', '2026-09-10'], [2, '2026-09-11', '2026-09-20'], [3, '2026-09-21', '2026-09-30']]) {
        await period(no, start, end, 1, 'CHK', 'A-1', no === 3 ? 400000 : 1000000 + no, no);
        await period(no, start, end, 2, 'DLK', 'C-3', 250000, 2);
        await period(no, start, end, 6, 'ZER', 'Z-9', 0, 0);
    }
    await period(3, '2026-09-21', '2026-09-30', 3, 'N18', 'N-5', 70000, 1);
    /* Applied twice: the file must be safe to re-run on every deploy. */
    const migration = await fs.readFile(MIGRATION, 'utf8');
    await pool.query(migration);
    await pool.query(migration);
});
after(async () => { await pool.end(); await disposable.close(); });

test('the migration is idempotent, marks existing rows as periods, and its CHECK keeps days and periods apart', { skip }, async () => {
    const column = (await pool.query(`SELECT column_default, is_nullable FROM information_schema.columns
        WHERE table_schema = 'kitty' AND table_name = 'period_performance' AND column_name = 'window_kind'`)).rows[0];
    assert.match(column.column_default, /'period'/);
    assert.equal(column.is_nullable, 'NO');
    assert.deepEqual((await pool.query(`SELECT DISTINCT window_kind FROM kitty.period_performance`)).rows, [{ window_kind: 'period' }]);
    assert.equal(await dayWindowStorageReady(), true);
    const insert = (kind, no, start, end, pm = '2026-09-01') => pool.query(
        `INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,store_code,rso_name_raw,window_kind)
         VALUES($1,$2,$3,$4,'CHK','CHECK-1',$5)`, [pm, no, start, end, kind]);
    for (const [why, args] of [
        ['a day with a period number', ['day', 24, '2026-09-24', '2026-09-24']],
        ['a period with a day number', ['period', -24, '2026-09-24', '2026-09-24']],
        ['a day numbered for another day', ['day', -23, '2026-09-24', '2026-09-24']],
        ['a day spanning two dates', ['day', -24, '2026-09-24', '2026-09-25']],
        ['a day filed under another month', ['day', -24, '2026-09-24', '2026-09-24', '2026-10-01']],
        ['an unknown kind', ['week', 1, '2026-09-21', '2026-09-27']],
    ]) await assert.rejects(insert(...args), { code: '23514' }, why);
    assert.equal(await count(`SELECT COUNT(*) AS n FROM kitty.period_performance WHERE rso_name_raw = 'CHECK-1'`), 0);
});

test('a sync writes today and yesterday (IST), re-running replaces the day, and a failed day keeps its rows', { skip }, async () => {
    const before = await count(`SELECT COUNT(*) AS n FROM kitty.period_performance WHERE window_kind = 'period'`);
    const first = await syncDayWindows({ source: 'midnight-cron', now: MIDNIGHT_IST_SEP_24 });
    assert.deepEqual(first.map((r) => [r.day, r.inserted]), [['2026-09-24', 4], ['2026-09-23', 3]], 'IST days although UTC is still the 23rd');
    assert.deepEqual(jewelDb.calls, [['24/09/2026', '24/09/2026'], ['23/09/2026', '23/09/2026']]);
    const today = (await dayRows(TODAY)).rows;
    assert.deepEqual(today.map((r) => [r.store_code, r.rso_name_raw, r.period_no, r.window_kind, r.s, r.e, r._branch_id, r.v, r.a]), [
        ['CHK', 'A-1', -24, 'day', TODAY, TODAY, 1, 40000, 2], ['CHK', 'B-2', -24, 'day', TODAY, TODAY, 1, 10000, 1],
        ['N18', 'N-5', -24, 'day', TODAY, TODAY, 3, 7000, 1], ['ZER', 'Z-9', -24, 'day', TODAY, TODAY, 6, 0, 0]]);
    const log = (await pool.query(`SELECT month_key, sync_kind, target_date::text AS d, source, status, inserted, deleted
        FROM kitty.sync_log WHERE sync_kind = 'day' ORDER BY id`)).rows;
    assert.deepEqual(log, [
        { month_key: '2026-09-24', sync_kind: 'day', d: '2026-09-24', source: 'midnight-cron', status: 'success', inserted: 4, deleted: 0 },
        { month_key: '2026-09-23', sync_kind: 'day', d: '2026-09-23', source: 'midnight-cron', status: 'success', inserted: 3, deleted: 0 }]);

    /* Later that day: A-1 sold more, B-2's row is gone. The day is replaced, not added to. */
    jewelDb.days.set('24/09/2026', [row('CHK', 'A-1', 55000, 3), row('ZER', 'Z-9', 0, 0), row('N18', 'N-5', 7000, 1)]);
    const again = await syncDayWindows({ source: 'intraday-cron', now: new Date('2026-09-24T06:00:00Z') });
    assert.deepEqual(again.map((r) => [r.day, r.inserted, r.deleted]), [['2026-09-24', 3, 4], ['2026-09-23', 3, 3]]);
    assert.deepEqual((await dayRows(TODAY)).rows.map((r) => [r.rso_name_raw, r.v]), [['A-1', 55000], ['N-5', 7000], ['Z-9', 0]]);

    /* Yesterday's fetch fails: nothing throws, today is still written, yesterday keeps its rows, history says so. */
    jewelDb.failing.add('23/09/2026');
    const failed = await syncDayWindows({ source: 'intraday-cron', now: new Date('2026-09-24T06:10:00Z') });
    assert.deepEqual(failed.map((r) => [r.day, r.failed === true]), [['2026-09-24', false], ['2026-09-23', true]]);
    assert.equal((await dayRows('2026-09-23')).rows.length, 3, 'the stored day is kept, never wiped by a failed fetch');
    assert.deepEqual((await pool.query(`SELECT status, error FROM kitty.sync_log WHERE month_key = '2026-09-23' ORDER BY id DESC LIMIT 1`)).rows,
        [{ status: 'failed', error: 'JewelDB timeout' }]);
    /* GET /kitty/status shows sync_log.error: a driver message loses its server address and password. */
    jewelDb.failWith = 'Login failed for 10.20.30.40:1433, pwd=hunter2';
    await syncDayWindows({ source: 'intraday-cron', now: new Date('2026-09-24T06:20:00Z') });
    assert.deepEqual((await pool.query(`SELECT error FROM kitty.sync_log WHERE month_key = '2026-09-23' ORDER BY id DESC LIMIT 1`)).rows,
        [{ error: 'Login failed for [server], pwd=[redacted]' }]);
    jewelDb.failing.clear(); jewelDb.failWith = 'JewelDB timeout';

    assert.equal(await count(`SELECT COUNT(*) AS n FROM kitty.period_performance WHERE window_kind = 'period'`), before, 'periods untouched');
    assert.equal(await count(`SELECT COUNT(*) AS n FROM kitty.monthly_performance`), 3, 'the month table untouched');
});

test('day rows never reach the period sync or the incentive engine', { skip }, async () => {
    assert.deepEqual((await getStoredPeriodWindows('2026-09')).map((w) => w.period_no), [1, 2, 3]);
    /* The engine reads K = 3 stored windows; a day window would make it 5 and push it to the monthly path. */
    assert.deepEqual([...(await kittyStoredWindows({ month: '2026-09' })).keys()].sort(), [1, 2, 3]);
    /* A-1's day rows carry the same rso_key as its period rows ('E:1', as the sync derives it). */
    assert.equal(await count(`SELECT COUNT(*) AS n FROM kitty.period_performance WHERE window_kind = 'day' AND rso_key = 'E:1' AND period_month = '2026-09-01'`), 2);
    const byRso = await kittyPeriodsByRso({ month: '2026-09' });
    assert.deepEqual([...byRso.get('E:1').keys()].sort(), [1, 2, 3]);
    assert.equal(byRso.get('E:1').get(3).gross, 400000, 'period 3 is the period row, not period + days');
    assert.deepEqual([...byRso.values()].flatMap((periods) => [...periods.keys()]).filter((no) => no < 1), [], 'no day number reaches any RSO');
    /* Replacing and pruning periods leaves stored days alone (31-Aug is a day of a K = 1 month). */
    await syncDayWindows({ source: 'manual', now: new Date('2026-09-01T04:00:00Z') });   // IST 1-Sep → records 1-Sep (empty) and 31-Aug
    assert.equal((await dayRows('2026-08-31')).rows.length, 1);
    await replacePeriod('2026-08', { no: 1, start: '2026-08-01', end: '2026-08-15' }, [{ store_code: 'CHK', rso_name_raw: 'A-1', new_value_total: 1, new_acc_total: 1 }]);
    await prunePeriodsAbove('2026-08', 0);
    assert.equal(await count(`SELECT COUNT(*) AS n FROM kitty.period_performance WHERE period_month = '2026-08-01' AND window_kind = 'period'`), 0);
    assert.equal((await dayRows('2026-08-31')).rows.length, 1, 'the 31-Aug day survives the K = 1 prune');
    await prunePeriodsAbove('2026-09', 3);
    assert.equal((await dayRows(TODAY)).rows.length, 3);
});

const store = (report, code) => report.kitty.stores.find((r) => r.branch_code === code);
const figures = (report) => Object.fromEntries(report.kitty.stores.map((r) => [r.branch_code, [r.gross_new_value, r.new_accounts == null ? null : Number(r.new_accounts), r.status]]));

test('the range read answers a stored day exactly; a missing day keeps the covering period; MTD stays the month', { skip }, async () => {
    const ftd = await kittyForRange({ user: admin, from: TODAY, to: TODAY, today: TODAY });
    const w = ftd.kitty.window;
    assert.deepEqual({ from: w.from, to: w.to, exact: w.exact, soFar: w.soFar, pieces: w.pieces.map((p) => [p.kind, p.start, p.periodNos]) },
        { from: TODAY, to: TODAY, exact: true, soFar: true, pieces: [['day', TODAY, []]] });
    assert.deepEqual(figures(ftd), { CHK: [55000, 3, 'ok'], DLK: [null, null, 'no_rows'], N18: [7000, 1, 'ok'], ZER: [0, 0, 'ok'] },
        'DLK recorded nothing that day: No data, never ₹0; ZER is a real 0');
    assert.deepEqual([ftd.kitty.total.gross_new_value, ftd.kitty.total.observedShowrooms, ftd.kitty.total.eligibleShowrooms], [62000, 3, 4]);
    assert.deepEqual([ftd.collection.window.from, ftd.collection.window.exact], ['2026-09-01', false], 'collection stays month-grained');

    /* Yesterday, last written by the 00:15 IST run after it ended: final, exact. */
    const syncedAt = (day, at) => pool.query(
        `UPDATE kitty.period_performance SET synced_at = $2::timestamptz WHERE window_kind = 'day' AND period_start = $1::date`, [day, at]);
    await syncedAt('2026-09-23', '2026-09-24T00:15:00+05:30');
    const yesterday = await kittyForRange({ user: admin, from: '2026-09-23', to: '2026-09-23', today: TODAY });
    assert.deepEqual([yesterday.kitty.window.exact, yesterday.kitty.window.soFar], [true, false]);
    assert.deepEqual(figures(yesterday), { CHK: [25000, 1, 'ok'], DLK: [30000, 3, 'ok'], N18: [null, null, 'no_rows'], ZER: [0, 0, 'ok'] });

    /* Last written at 23:50 IST while the day was still open (day sync then off
       or failing): not the day's figure, so the covering period answers. */
    await syncedAt('2026-09-23', '2026-09-23T23:50:00+05:30');
    const open = await kittyForRange({ user: admin, from: '2026-09-23', to: '2026-09-23', today: TODAY });
    assert.deepEqual([open.kitty.window.pieces.map((p) => [p.kind, p.periodNos]), open.kitty.window.exact, store(open, 'CHK').gross_new_value],
        [[['periods', [3]]], false, 400000]);
    await syncedAt('2026-09-23', '2026-09-24T00:00:00+05:30');   // the IST midnight itself counts as after the day
    assert.equal((await kittyForRange({ user: admin, from: '2026-09-23', to: '2026-09-23', today: TODAY })).kitty.window.exact, true);

    /* 22-Sep was never recorded: its FTD, and any range that includes it, is the
       covering period. Several days are never summed from day windows, even
       when every one is recorded (23-24 Sep). */
    for (const [from, to] of [['2026-09-22', '2026-09-22'], ['2026-09-22', TODAY], ['2026-09-23', TODAY]]) {
        const report = await kittyForRange({ user: admin, from, to, today: TODAY });
        assert.deepEqual(report.kitty.window.pieces.map((p) => [p.kind, p.periodNos]), [['periods', [3]]], `${from}..${to}`);
        assert.equal(report.kitty.window.exact, false);
        assert.equal(store(report, 'CHK').gross_new_value, 400000, 'the stored period figure, not a sum of days');
    }
    const mtd = await kittyForRange({ user: admin, from: '2026-09-01', to: TODAY, today: TODAY });
    assert.deepEqual([mtd.kitty.window.pieces.map((p) => p.kind), mtd.kitty.window.exact, store(mtd, 'CHK').gross_new_value], [['month'], true, 3000000]);
});

const observed = (store, rso, value) => ({ store_code: store, rso_name_raw: rso,
    new_acc_total: 1, new_value_total: value, pre_acc_total: 0, pre_value_total: 0, schemes: {}, raw_row: {} });

test('observed recovery dry-run is read-only; apply inserts only the selected missing rows and repeat cannot overwrite', { skip }, async () => {
    const windows = [{ kind: 'day', start: TODAY, end: TODAY, serviceRows: [observed('DLK', 'C-3', 12000), observed('DLK', 'D-4', 9000)] }];
    const before = (await dayRows(TODAY)).rows;
    const logsBefore = await count('SELECT COUNT(*) AS n FROM kitty.sync_log');
    const dry = await restoreMissingBranchWindows('2026-09', 'DLK', windows);
    assert.deepEqual([dry.apply, dry.inserted, dry.windows[0].missing], [false, 0, 2]);
    assert.deepEqual((await dayRows(TODAY)).rows, before);
    assert.equal(await count('SELECT COUNT(*) AS n FROM kitty.sync_log'), logsBefore);
    const applied = await restoreMissingBranchWindows('2026-09', 'DLK', windows, { apply: true });
    assert.equal(applied.inserted, 2);
    const afterRows = (await dayRows(TODAY)).rows;
    assert.deepEqual(afterRows.filter((row) => row.store_code !== 'DLK'), before, 'every other branch is byte-for-byte unchanged');
    assert.deepEqual(afterRows.filter((row) => row.store_code === 'DLK').map((row) => [row.rso_name_raw, row.v, row._branch_id]), [['C-3', 12000, 2], ['D-4', 9000, 2]]);
    assert.equal((await restoreMissingBranchWindows('2026-09', 'DLK', windows, { apply: true })).inserted, 0);
    windows[0].serviceRows[0].new_value_total = 999999;
    assert.equal((await restoreMissingBranchWindows('2026-09', 'DLK', windows)).conflicts, 1);
    await assert.rejects(restoreMissingBranchWindows('2026-09', 'DLK', windows, { apply: true }), { code: 'KITTY_RECOVERY_CONFLICT' });
    assert.deepEqual((await dayRows(TODAY)).rows, afterRows, 'recovery never updates existing metrics');
    const logs = (await pool.query(`SELECT status, inserted, deleted, error FROM kitty.sync_log WHERE source='manual-observed-recovery' ORDER BY id`)).rows;
    assert.deepEqual(logs.map((log) => [log.status, log.inserted, log.deleted]), [['partial', 2, 0], ['partial', 0, 0]]);
    assert.ok(logs.every((log) => /source incomplete/.test(log.error)));
    await pool.query(`UPDATE kitty.sync_log SET started_at=NOW()-INTERVAL '8 hours' WHERE target_date=$1::date`, [TODAY]);
    await pool.query(`UPDATE kitty.sync_log SET started_at=NOW()-INTERVAL '7 hours' WHERE source='manual-observed-recovery'`);
    assert.ok((await getDayRepairCandidates('2026-09-26', { lookbackDays: 1 })).includes(TODAY), 'partial observations still require a future complete-source retry');
});

test('observed recovery refuses mixed branches, pre-opening days, non-selling branches and mismatched period bounds', { skip }, async () => {
    const day = (code, start) => [{ kind: 'day', start, end: start, serviceRows: [observed(code, 'X-99', 1)] }];
    await assert.rejects(restoreMissingBranchWindows('2026-09', 'DLK', day('CHK', TODAY), { apply: true }), /only to the selected branch/);
    await assert.rejects(restoreMissingBranchWindows('2026-09', 'N18', day('N18', '2026-09-01'), { apply: true }), /before the showroom opened/);
    await assert.rejects(restoreMissingBranchWindows('2026-09', 'KHO', day('KHO', TODAY), { apply: true }), /active trading showroom/);
    await assert.rejects(restoreMissingBranchWindows('2026-09', 'DLK', [{ kind: 'period', no: 1, start: '2026-09-01', end: '2026-09-15',
        serviceRows: [observed('DLK', 'X-99', 1)] }], { apply: true }), /conflicts with existing/);
    assert.equal(await count(`SELECT COUNT(*) AS n FROM kitty.period_performance WHERE rso_name_raw = 'X-99'`), 0);
});

test('branch-aware period coverage ignores not-open/warehouse rows and applies a six-hour retry cooldown', { skip }, async () => {
    await pool.query(`DELETE FROM kitty.period_performance WHERE period_month='2026-09-01' AND period_no=1 AND _branch_id=2`);
    let p1 = (await getStoredPeriodWindows('2026-09')).find((window) => window.period_no === 1);
    assert.deepEqual(p1.missing_branch_ids, [2], 'DLK is missing despite peer rows; N18 had not opened and KHO does not sell');
    assert.equal(p1.repair_due, true);
    await logWindowSyncFailure('2026-09#P1', { syncKind: 'period', error: 'fixture failure' });
    p1 = (await getStoredPeriodWindows('2026-09')).find((window) => window.period_no === 1);
    assert.equal(p1.repair_due, false);
});

test('day repair is bounded, excludes pre-opening/warehouse-only gaps and cools failures down; unresolved old failures survive retention', { skip }, async () => {
    // isolate the scan from earlier range-reader fixtures
    await pool.query(`DELETE FROM kitty.sync_log; DELETE FROM kitty.period_performance WHERE window_kind='day'`);
    await pool.query(`INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,window_kind,store_code,rso_name_raw,_branch_id,new_value_total,synced_at)
        SELECT '2026-09-01',-d.day,make_date(2026,9,d.day),make_date(2026,9,d.day),'day',b.code,'TEST-1',b.id,1,'2026-10-01T00:00:00Z'
          FROM generate_series(1,4) d(day) CROSS JOIN core.branches b WHERE b.id IN (1,6)`);
    assert.deepEqual(await getDayRepairCandidates('2026-09-06'), ['2026-09-01', '2026-09-02']);
    await logWindowSyncFailure('2026-09-01', { syncKind: 'day', targetDate: '2026-09-01', error: 'fixture retry' });
    assert.deepEqual(await getDayRepairCandidates('2026-09-06'), ['2026-09-02', '2026-09-03']);
    await pool.query(`INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,window_kind,store_code,rso_name_raw,_branch_id,new_value_total,synced_at)
        SELECT '2026-09-01',-d.day,make_date(2026,9,d.day),make_date(2026,9,d.day),'day','DLK','TEST-1',2,1,'2026-10-01T00:00:00Z' FROM generate_series(1,4) d(day)`);
    assert.deepEqual(await getDayRepairCandidates('2026-09-06'), [], 'only warehouse and not-yet-open N18 lack rows');
    await pool.query(`INSERT INTO kitty.sync_log(month_key,sync_kind,target_date,status,started_at)
        VALUES ('2026-01-01','day','2026-01-01','failed',NOW()-INTERVAL '90 days'),
               ('2026-01-02','day','2026-01-02','success',NOW()-INTERVAL '90 days'),
               ('2026-01-03','day','2026-01-03','partial',NOW()-INTERVAL '90 days')`);
    await pruneSyncLog();
    assert.deepEqual((await pool.query(`SELECT month_key FROM kitty.sync_log WHERE started_at < NOW()-INTERVAL '45 days' ORDER BY month_key`)).rows, [{ month_key: '2026-01-01' }, { month_key: '2026-01-03' }]);
    assert.deepEqual(await getDayRepairCandidates('2026-09-06'), ['2026-01-01', '2026-01-03'], 'unresolved and partial windows stay discoverable beyond the normal lookback');
});

test('old unresolved periods remain retryable outside grace, one per tick with cooldown and current settings', { skip }, async () => {
    await pool.query(`CREATE SCHEMA targets;
        CREATE TABLE targets.schemes(id int PRIMARY KEY, period_month date);
        CREATE TABLE targets.incentive_settings(scheme_id int PRIMARY KEY, kitty_periods_count int);
        INSERT INTO targets.schemes VALUES(1,'2026-04-01'),(2,'2026-05-01'),(3,'2026-07-01'),(4,'2026-09-01');
        INSERT INTO targets.incentive_settings VALUES(1,1),(2,3),(3,3),(4,3);
        INSERT INTO kitty.sync_log(month_key,sync_kind,status,started_at) VALUES
            ('2026-04#P1','period','failed',NOW()-INTERVAL '7 hours'),
            ('2026-05#P1','period','failed',NOW()-INTERVAL '7 hours'),
            ('2026-07#P2','period','partial',NOW()-INTERVAL '7 hours'),
            ('2026-09#P1','period','failed',NOW()-INTERVAL '7 hours')`);
    assert.deepEqual(await getHistoricalPeriodRepair(['2026-09'], '2026-09-26'),
        { month: '2026-05', period_no: 1, first_open_date: '2024-01-01' }, 'retired April periods are excluded');
    await logWindowSyncFailure('2026-05#P1', { syncKind: 'period', error: 'fixture retry' });
    assert.equal((await getHistoricalPeriodRepair(['2026-09'], '2026-09-26')).month, '2026-07', 'May cools down after the attempt');
    await pool.query(`INSERT INTO kitty.sync_log(month_key,sync_kind,status) VALUES('2026-07#P2','period','success')`);
    assert.equal(await getHistoricalPeriodRepair(['2026-09'], '2026-09-26'), null, 'complete windows and active-month work do not join this queue');
});

test('first-of-month FTD reads the recovered current day even when a clipped stale month appears exact', { skip }, async () => {
    await pool.query(`INSERT INTO kitty.monthly_performance(period_month,store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total)
        VALUES('2026-11-01','CHK','CHK','FTD-91','E:91',1,1000,10)`);
    await pool.query(`INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,window_kind,store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total)
        VALUES('2026-11-01',-1,'2026-11-01','2026-11-01','day','CHK','CHK','FTD-91','E:91',1,150,2)`);
    const ftd = await kittyForRange({ user: admin, from: '2026-11-01', to: '2026-11-01', today: '2026-11-01' });
    assert.equal(ftd.kitty.window.pieces[0].kind, 'day');
    assert.equal(ftd.kitty.stores.find(branch => branch.branch_code === 'CHK').gross_new_value, 150);
    assert.equal(ftd.kitty.stores.find(branch => branch.branch_code === 'CHK').new_accounts, 2);
    const laterMtd = await kittyForRange({ user: admin, from: '2026-11-01', to: '2026-11-02', today: '2026-11-02' });
    assert.equal(laterMtd.kitty.window.pieces[0].kind, 'month');
    assert.equal(laterMtd.kitty.stores.find(branch => branch.branch_code === 'CHK').gross_new_value, 1000, 'longer ranges keep existing month behavior');
});
