/* Kitty for a reporting range on real PostgreSQL (kittyWindow.service.js).
 *
 * Runs only against a freshly created, empty loopback database named
 * sunaar_kitty_window_test_*, given as KITTY_WINDOW_TEST_URL, with DB_*
 * pointing at the same database (requireDisposableUrl). It loads the real
 * kitty and collections schema files and checks that:
 *   - one day is answered by its stored period (so far), never the month and
 *     never a share of a window; month to date by the month table
 *   - gross new and new accounts are strict per-showroom sums; a showroom with
 *     no rows, or an unknown amount, is null (No data), a real 0 stays 0; the
 *     selection total covers the showrooms with figures and counts them
 *   - JewelDB collection is month-grained only
 *   - a showroom opened after the window, a closed one and a warehouse are
 *     not in the selection's figures; a branch manager sees only their own
 * The database is never created, reused or dropped here. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { kittyForRange } from '../src/services/kittyWindow.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('KITTY_WINDOW_TEST_URL', /^sunaar_kitty_window_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin' };
const manager = { role: 'manager', branch_ids: [2] };
const TODAY = '2026-09-24';

const month = (branch, store, rso, value, accounts) => pool.query(
    `INSERT INTO kitty.monthly_performance(period_month,store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total)
     VALUES('2026-09-01',$1,$1,$2,$3,$4,$5,$6)`, [store, rso, `E:${rso}`, branch, value, accounts]);
const period = (no, start, end, branch, store, rso, value, accounts) => pool.query(
    `INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total)
     VALUES('2026-09-01',$1,$2,$3,$4,$4,$5,$6,$7,$8,$9)`, [no, start, end, store, rso, `E:${rso}`, branch, value, accounts]);

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, disposable.database);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core;
        CREATE TABLE IF NOT EXISTS core.branches(id int PRIMARY KEY,code text NOT NULL UNIQUE,name text,is_active boolean NOT NULL,active_since date,sells boolean NOT NULL DEFAULT TRUE);
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since,b.sells FROM core.branches b; -- production shape: no WHERE`);
    for (const file of ['kitty-schema.sql', 'collections-schema.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_10_01_kitty_day_windows.sql', import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS kitty.monthly_performance_fixture PARTITION OF kitty.monthly_performance DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS collections.daily_performance_fixture PARTITION OF collections.daily_performance DEFAULT');
    await pool.query(`INSERT INTO core.branches VALUES
        (1,'CHK','Sector 22',TRUE,'2024-01-01',TRUE),(2,'DLK','Delhi',TRUE,'2024-01-01',TRUE),
        (3,'N18','Opened later',TRUE,'2026-09-22',TRUE),(4,'KHO','Warehouse',TRUE,'2024-01-01',FALSE),
        (5,'OLD','Closed',FALSE,'2024-01-01',TRUE),(6,'ZER','Zero kitty',TRUE,'2024-01-01',TRUE)`);
    /* September, whole month so far: CHK 3,370,000 over two RSOs; DLK 500,000; ZER a real 0; warehouse and closed rows never count. */
    await month(1, 'CHK', 'A-1', 3000000, 30); await month(1, 'CHK', 'B-2', 370000, 7);
    await month(2, 'DLK', 'C-3', 500000, 5); await month(6, 'ZER', 'Z-9', 0, 0);
    await month(4, 'KHO', 'W-1', 999999, 99); await month(5, 'OLD', 'O-1', 888888, 88);
    /* K = 3 periods: 1-10, 11-20, 21-30. CHK has period 3 (so far) 400,000; DLK has no period-3 rows. */
    for (const [no, start, end] of [[1, '2026-09-01', '2026-09-10'], [2, '2026-09-11', '2026-09-20'], [3, '2026-09-21', '2026-09-30']]) {
        await period(no, start, end, 1, 'CHK', 'A-1', no === 3 ? 400000 : 1000000 + no, no);
        if (no !== 3) await period(no, start, end, 2, 'DLK', 'C-3', 250000, 2);
        await period(no, start, end, 6, 'ZER', 'Z-9', 0, 0);
    }
    /* N18 opened 22-Sep: a period-3 row of its own. */
    await period(3, '2026-09-21', '2026-09-30', 3, 'N18', 'N-5', 70000, 1);
    /* JewelDB collection, month rows (collection_date = the 1st). DLK has one unknown amount. */
    await pool.query(`INSERT INTO collections.daily_performance(collection_date,store_code,code,rso_name_raw,rso_key,_branch_id,collection_value) VALUES
        ('2026-09-01','CHK','CHK','A-1','E:A-1',1,20000000),('2026-09-01','DLK','DLK','C-3','E:C-3',2,NULL)`);
});
after(async () => { await pool.end(); await disposable.close(); });

const store = (report, part, code) => report[part].stores.find((row) => row.branch_code === code);

test('one day is answered by its stored period so far; no share of a window, no whole month', { skip }, async () => {
    const day = await kittyForRange({ user: admin, from: TODAY, to: TODAY, today: TODAY });
    const w = day.kitty.window;
    assert.deepEqual({ from: w.from, to: w.to, exact: w.exact, soFar: w.soFar, pieces: w.pieces.map((p) => [p.kind, p.periodNos]) },
        { from: '2026-09-21', to: TODAY, exact: false, soFar: true, pieces: [['periods', [3]]] });
    assert.equal(store(day, 'kitty', 'CHK').gross_new_value, 400000, 'CHK period 3, not the ₹33.7L month');
    assert.equal(store(day, 'kitty', 'CHK').new_accounts, 3);
    assert.equal(store(day, 'kitty', 'DLK').gross_new_value, null, 'no period-3 rows is No data, never 0');
    assert.equal(store(day, 'kitty', 'DLK').status, 'no_rows');
    assert.equal(store(day, 'kitty', 'ZER').gross_new_value, 0, 'a real 0 stays 0');
    assert.equal(store(day, 'kitty', 'N18').gross_new_value, 70000, 'open during the period');
    assert.equal(day.kitty.stores.some((row) => ['KHO', 'OLD'].includes(row.branch_code)), false, 'warehouse and closed showroom are not selected');
    /* The selection total is over the showrooms with figures, and says how many
       (the Home Kitty block's rule): 3 of 4 open showrooms, DLK not counted as 0. */
    assert.equal(day.kitty.total.gross_new_value, 470000);
    assert.deepEqual([day.kitty.total.observedShowrooms, day.kitty.total.eligibleShowrooms], [3, 4]);
    /* Collection is month-grained: the day is answered by the month so far. */
    assert.deepEqual([day.collection.window.from, day.collection.window.to, day.collection.window.exact], ['2026-09-01', TODAY, false]);
    assert.equal(store(day, 'collection', 'CHK').collection_value, 20000000);
    assert.equal(store(day, 'collection', 'DLK').collection_value, null, 'one unknown amount is unknown');
});

test('month to date is the month table; a showroom opened after the month began is not open for it', { skip }, async () => {
    const mtd = await kittyForRange({ user: admin, from: '2026-09-01', to: TODAY, today: TODAY });
    assert.deepEqual(mtd.kitty.window.pieces.map((p) => p.kind), ['month']);
    assert.equal(mtd.kitty.window.exact, true);
    assert.equal(store(mtd, 'kitty', 'CHK').gross_new_value, 3370000);
    assert.equal(store(mtd, 'kitty', 'CHK').new_accounts, 37);
    assert.equal(store(mtd, 'kitty', 'DLK').gross_new_value, 500000);
    assert.equal(store(mtd, 'kitty', 'N18').status, 'no_rows', 'N18 has no month row; it was open for part of the month');
});

test('a branch manager sees only their own showroom; a future range has no window', { skip }, async () => {
    const own = await kittyForRange({ user: manager, from: TODAY, to: TODAY, today: TODAY });
    assert.deepEqual(own.kitty.stores.map((row) => row.branch_code), ['DLK']);
    const denied = await kittyForRange({ user: manager, from: TODAY, to: TODAY, branchCodes: ['CHK'], today: TODAY });
    assert.equal(denied.selection.valid, false);
    assert.deepEqual(denied.kitty.stores, []);
    const future = await kittyForRange({ user: admin, from: '2026-09-25', to: '2026-09-30', today: TODAY });
    assert.equal(future.kitty.window.available, false);
    assert.equal(future.kitty.status, 'no_window');
});

const daily = (branch, code, rso, value, accounts, synced, day = '2026-09-23') => pool.query(
    `INSERT INTO kitty.period_performance(period_month,period_no,period_start,period_end,window_kind,
        store_code,code,rso_name_raw,rso_key,_branch_id,new_value_total,new_acc_total,synced_at)
     VALUES('2026-09-01',-EXTRACT(DAY FROM $1::date)::int,$1,$1,'day',$2,$2,$3,$4,$5,$6,$7,$8::timestamptz)`,
    [day, code, rso, `E:${rso}`, branch, value, accounts, synced]);
const cleanDays = () => pool.query("DELETE FROM kitty.period_performance WHERE window_kind='day'");

test('one stale showroom does not hide a ready closed-day peer or inherit its readiness', { skip }, async () => {
    try {
        await daily(1, 'CHK', 'A-1', 123000, 3, '2026-09-23T19:00:00Z');
        await daily(2, 'DLK', 'C-3', 999000, 9, '2026-09-23T10:00:00Z');
        await daily(6, 'ZER', 'Z-9', 0, 0, '2026-09-23T19:00:00Z');
        const report = await kittyForRange({ user: admin, from: '2026-09-23', to: '2026-09-23', today: TODAY });
        assert.equal(report.kitty.window.pieces[0].kind, 'day'); assert.equal(report.kitty.window.exact, true);
        assert.equal(store(report, 'kitty', 'CHK').gross_new_value, 123000);
        assert.equal(store(report, 'kitty', 'DLK').gross_new_value, null);
        assert.equal(store(report, 'kitty', 'DLK').status, 'no_rows');
        assert.equal(store(report, 'kitty', 'ZER').gross_new_value, 0);
        assert.equal(report.kitty.total.gross_new_value, 123000);
        assert.equal(report.kitty.total.observedShowrooms, 2);
    } finally { await cleanDays(); }
});

test('ready data outside the permitted or selected showroom cannot choose its reporting window', { skip }, async () => {
    try {
        await daily(1, 'CHK', 'A-1', 123000, 3, '2026-09-23T19:00:00Z');
        await daily(2, 'DLK', 'C-3', 999000, 9, '2026-09-23T10:00:00Z');
        for (const scope of [{ user: manager }, { user: admin, branchCodes: ['DLK'] }]) {
            const report = await kittyForRange({ ...scope, from: '2026-09-23', to: '2026-09-23', today: TODAY });
            assert.equal(report.kitty.window.pieces[0].kind, 'periods');
            assert.deepEqual(report.kitty.stores.map(row => row.branch_code), ['DLK']);
            assert.equal(store(report, 'kitty', 'DLK').gross_new_value, null);
        }
    } finally { await cleanDays(); }
});

test('all rows of a closed-day showroom must be refreshed before any of its total is served', { skip }, async () => {
    try {
        await daily(1, 'CHK', 'A-1', 123000, 3, '2026-09-23T19:00:00Z');
        await daily(1, 'CHK', 'B-2', 999000, 9, '2026-09-23T10:00:00Z');
        await daily(2, 'DLK', 'C-3', 456000, 4, '2026-09-23T19:00:00Z');
        const report = await kittyForRange({ user: admin, from: '2026-09-23', to: '2026-09-23', today: TODAY });
        assert.equal(report.kitty.window.pieces[0].kind, 'day');
        assert.equal(store(report, 'kitty', 'CHK').gross_new_value, null);
        assert.equal(store(report, 'kitty', 'DLK').gross_new_value, 456000);
        assert.equal(report.kitty.total.gross_new_value, 456000);
    } finally { await cleanDays(); }
});

test('today remains a so-far day observation and daily recovery never replaces the MTD figure', { skip }, async () => {
    try {
        await daily(1, 'CHK', 'A-1', 123000, 3, '2026-09-24T01:00:00Z', TODAY);
        await daily(2, 'DLK', 'C-3', 456000, 4, '2026-09-24T01:00:00Z', TODAY);
        const day = await kittyForRange({ user: admin, from: TODAY, to: TODAY, today: TODAY });
        assert.equal(day.kitty.window.pieces[0].kind, 'day'); assert.equal(day.kitty.window.soFar, true);
        assert.equal(store(day, 'kitty', 'DLK').gross_new_value, 456000);
        const mtd = await kittyForRange({ user: admin, from: '2026-09-01', to: TODAY, today: TODAY });
        assert.equal(mtd.kitty.window.pieces[0].kind, 'month');
        assert.equal(store(mtd, 'kitty', 'CHK').gross_new_value, 3370000);
        assert.equal(store(mtd, 'kitty', 'DLK').gross_new_value, 500000);
    } finally { await cleanDays(); }
});
