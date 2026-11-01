/* Actual PostgreSQL proof of the operator's insert-missing-only recovery.
 * Runs only on a newly created empty loopback fixture. No source connection. */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { restoreMissingBranchRows } from '../src/services/salesStorage.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const fixture = await requireDisposableUrl('SALES_SOURCE_RECOVERY_TEST_URL', /^sunaar_sales_source_recovery_test_[a-z0-9_]+$/, { appPool: pool });
const options = { skip: fixture.skip };
let owned = false;
const readSql = (name) => fs.readFile(new URL('../db/' + name, import.meta.url), 'utf8');
const row = (tag = 'NEW', date = '2026-10-09', value = 50, code = 'GBA') => ({
    INVDATE: date, CODE: code, INVNO: `BILL-${tag}`, TAGID: tag, QTY: 1,
    FINALSALEPRICEWITHTAX: value, MASTERCAT: 'GOLD PLAIN',
});
const input = () => [row('OLD', '2026-10-09', 999), row(), row('DAY', '2026-10-10', 100), row()];
const snapshot = async () => ({
    sales: (await pool.query('SELECT to_jsonb(t) AS row FROM sales.transactions t ORDER BY sale_date, code, tagid')).rows,
    coverage: (await pool.query('SELECT to_jsonb(s) AS row FROM sales.branch_day_sync s ORDER BY sale_date, branch_code')).rows,
    logs: (await pool.query('SELECT to_jsonb(l) AS row FROM sales.sync_log l ORDER BY id')).rows,
});
const observeSql = async (work, injectedFailure = null) => {
    const original = pg.Client.prototype.query, queries = [];
    pg.Client.prototype.query = function (...args) {
        const sql = typeof args[0] === 'string' ? args[0] : args[0]?.text || '';
        queries.push(sql);
        if (/^\s*(CREATE|ALTER|DROP|TRUNCATE)\b/i.test(sql)) throw new Error('Recovery must not run schema/DDL work.');
        if (injectedFailure?.(sql)) return Promise.reject(new Error('Synthetic recovery log failure'));
        return original.apply(this, args);
    };
    try { return { result: await work(), queries }; }
    finally { pg.Client.prototype.query = original; }
};

before(async () => {
    if (!fixture.enabled) return;
    owned = true;
    await pool.query('CREATE SCHEMA core');
    const schema = await readSql('schema.sql');
    for (const name of ['core.branches', 'core.categories']) {
        const statement = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(statement); await pool.query(statement[0]);
    }
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active) VALUES
        (1,'GBA','Synthetic selected',TRUE),(2,'PEER','Synthetic peer',TRUE),
        (3,'CLOSED','Synthetic closed',FALSE),(4,'FUTURE','Synthetic future',TRUE),
        (5,'REGISTERED','Synthetic registered',TRUE),(6,'WAREHOUSE','Synthetic warehouse',TRUE);
        CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,
            CASE WHEN b.code='REGISTERED' THEN NULL::date
                 WHEN b.code='FUTURE' THEN DATE '2026-10-20'
                 ELSE DATE '2026-10-01' END AS active_since,
            b.code <> 'WAREHOUSE' AS sells FROM core.branches b;`);
    await pool.query(await readSql('sales-schema.sql'));
    await pool.query("CREATE TABLE sales.transactions_2026_10 PARTITION OF sales.transactions FOR VALUES FROM ('2026-10-01') TO ('2026-11-01')");
});

beforeEach(async () => {
    if (!fixture.enabled) return;
    await pool.query('TRUNCATE sales.transactions, sales.branch_day_sync, sales.sync_log RESTART IDENTITY');
    await pool.query(`INSERT INTO sales.transactions
        (sale_date, code, invno, invdate, tagid, qty, finalsalepricewithtax, mastercat, _main_category, _branch_id, synced_at)
        VALUES ('2026-10-09','GBA','BILL-OLD','2026-10-09','OLD',1,100,'GOLD PLAIN','gold-plain',1,'2026-10-10T00:00:00Z'),
               ('2026-10-09','PEER','BILL-PEER','2026-10-09','PEER',1,200,'GOLD PLAIN','gold-plain',2,'2026-10-10T00:00:00Z'),
               ('2026-10-08','GBA','BILL-OTHER-DAY','2026-10-08','OTHER-DAY',1,300,'GOLD PLAIN','gold-plain',1,'2026-10-10T00:00:00Z');
        INSERT INTO sales.branch_day_sync(sale_date,branch_code,bills_count,pieces_count,value_total,last_sync_at,last_source)
        VALUES ('2026-10-09','GBA',1,1,100,'2026-10-10T00:00:00Z','fixture'),
               ('2026-10-09','PEER',1,1,200,'2026-10-10T00:00:00Z','fixture'),
               ('2026-10-08','GBA',1,1,300,'2026-10-10T00:00:00Z','fixture')`);
});

after(async () => {
    try { if (owned) await pool.query('DROP SCHEMA sales CASCADE; DROP SCHEMA core CASCADE'); }
    finally { await pool.end(); await fixture.close(); }
});

test('dry run identifies missing keys and conflicting existing values without writes or schema preparation', options, async () => {
    const before = await snapshot();
    const { result, queries } = await observeSql(() => restoreMissingBranchRows('2026-10', 'GBA', input()));
    assert.deepEqual([result.mode, result.sourceRows, result.uniqueRows, result.duplicateRows, result.missingRows,
        result.existingRows, result.existingDifferentRows, result.inserted, result.complete], ['dry-run',4,3,1,2,1,1,0,false]);
    assert.deepEqual(await snapshot(), before);
    assert.ok(queries.some((sql) => /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/.test(sql)));
    assert.ok(!queries.some((sql) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)));
    assert.doesNotMatch(JSON.stringify(result), /BILL-|"tagid"|"invno"/);
});

test('apply inserts only missing keys, preserves every existing row and unrelated snapshot, and logs partial atomically', options, async () => {
    const before = await snapshot();
    const { result, queries } = await observeSql(() => restoreMissingBranchRows('2026-10', 'GBA', input(), { apply: true }));
    assert.equal(result.inserted, 2); assert.equal(result.remainingMissingRows, 0); assert.equal(result.existingDifferentRows, 1);
    assert.equal(result.complete, false);
    assert.ok(queries.some((sql) => /pg_advisory_xact_lock/.test(sql)));
    assert.ok(!queries.some((sql) => /^\s*(DELETE FROM|UPDATE) sales\.transactions/.test(sql)));
    const after = await snapshot();
    for (const original of before.sales) assert.deepEqual(after.sales.find(({ row }) => row.tagid === original.row.tagid), original);
    for (const original of before.coverage.filter(({ row }) => row.branch_code === 'PEER' || row.sale_date === '2026-10-08')) {
        assert.deepEqual(after.coverage.find(({ row }) => row.branch_code === original.row.branch_code && row.sale_date === original.row.sale_date), original);
    }
    assert.equal(after.coverage.find(({ row }) => row.branch_code === 'GBA' && row.sale_date === '2026-10-09').row.value_total, 150);
    assert.equal(after.coverage.find(({ row }) => row.branch_code === 'GBA' && row.sale_date === '2026-10-10').row.value_total, 100);
    const log = after.logs[0].row;
    assert.deepEqual([log.status,log.inserted,log.deleted], ['partial',2,0]);
    assert.equal(JSON.parse(log.error).code, 'SALES_OBSERVED_ROW_RECOVERY');
    assert.equal(JSON.parse(log.error).source_completeness, 'unverified');

    const rerun = await restoreMissingBranchRows('2026-10', 'GBA', input(), { apply: true });
    assert.equal(rerun.inserted, 0); assert.equal(rerun.missingRows, 0); assert.equal(rerun.existingDifferentRows, 1);
    const final = await snapshot();
    assert.deepEqual(final.sales, after.sales); assert.deepEqual(final.coverage, after.coverage);
});

test('wrong branch/month, malformed, pre-opening, inactive, registered and warehouse inputs never write', options, async () => {
    const before = await snapshot();
    const attempts = [
        ['GBA', []], ['GBA', [{}]], ['GBA',[row('NEW','2026-09-30')]], ['GBA',[row('NEW','2026-10-09',50,'PEER')]],
        ['GBA',[row(),row('NEW','2026-10-09',99)]],
        ...['CLOSED','FUTURE','REGISTERED','WAREHOUSE','UNMAPPED'].map((code) => [code,[row('NEW','2026-10-09',50,code)]]),
    ];
    for (const [code, rows] of attempts) {
        await assert.rejects(restoreMissingBranchRows('2026-10', code, rows, { apply: true }), { code: 'SALES_RECOVERY_SCOPE_INVALID' });
        assert.deepEqual(await snapshot(), before);
    }
});

test('a failed durable log rolls back recovered transactions and branch snapshots together', options, async () => {
    const before = await snapshot();
    await assert.rejects(observeSql(() => restoreMissingBranchRows('2026-10', 'GBA', input(), { apply: true }),
        (sql) => /UPDATE sales\.sync_log/.test(sql)), /Synthetic recovery log failure/);
    assert.deepEqual(await snapshot(), before);
});

test('concurrent recovery attempts share the month gate and insert each missing key once', options, async () => {
    const rows = [row('CONCURRENT','2026-10-11',77)];
    const results = await Promise.all([
        restoreMissingBranchRows('2026-10','GBA',rows,{apply:true}),
        restoreMissingBranchRows('2026-10','GBA',rows,{apply:true}),
    ]);
    assert.deepEqual(results.map((result) => result.inserted).sort(), [0,1]);
    const stored = await pool.query("SELECT COUNT(*)::int AS n FROM sales.transactions WHERE tagid='CONCURRENT'");
    assert.equal(stored.rows[0].n,1);
    assert.ok(results.every((result) => result.remainingMissingRows === 0 && result.complete === false));
});
