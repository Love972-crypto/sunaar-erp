import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { saveMfgNormValues, validateMfgCasItems, validMfgRevision, mfgRevisionSql } from '../src/services/mfgNormCas.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const cell = (revision = null, pcs = 4, branch = 4) => ({ mfg_type_id: 20, slab_id: 7, branch_id: branch, norm_pcs: pcs, expected_revision: revision });
const admin = { role: 'super_admin', account_type: 'admin', sub: 1, full_name: 'MFG QA' };
const why = { reason: 'MFG fixture change' };
test('MFG CAS rejects missing, malformed and duplicate raw revisions before any database work', async () => {
    const noRevision = cell(); delete noRevision.expected_revision;
    assert.throws(() => validateMfgCasItems([noRevision]), error => error.status === 428);
    for (const invalid of [true, 0, '', '2026-02-30T00:00:00.000001Z', '2026-09-14T00:00:00.001Z', '2026-09-14T00:00:00.000001+00']) {
        assert.equal(validMfgRevision(invalid), false);
        assert.throws(() => validateMfgCasItems([cell(invalid)]), error => error.code === 'MFG_INVALID_REVISION');
    }
    assert.equal(validMfgRevision('2026-09-14T00:00:00.000001Z'), true);
    assert.throws(() => validateMfgCasItems([cell(), cell()]), error => error.code === 'MFG_DUPLICATE_CELL');
    for (const invalid of [false, null, '', -1, 1.5, 2147483648]) assert.throws(() => validateMfgCasItems([cell(null, invalid)]));
    assert.equal(validateMfgCasItems([cell(null, 0)])[0].norm_pcs, 0);
    await assert.rejects(saveMfgNormValues([cell()], { role: 'manager', account_type: 'employee', sub: 3 }), error => error.status === 403);
    await assert.rejects(saveMfgNormValues([cell()], { role: 'inventory', branch_ids: [4] }), error => error.status === 403 && error.code === 'MFG_EDIT_FORBIDDEN');
    await assert.rejects(saveMfgNormValues([cell()], { role: 'inventory', account_type: 'employee', sub: 5, branch_ids: [5] }), error => error.status === 403 && error.code === 'MFG_BRANCH_FORBIDDEN');
});

/* The helper refuses ?host= overrides and non-loopback hosts, requires
   DOTENV_CONFIG_PATH=NUL, skips a database that is not empty (schemas and
   views as well as tables), and, because the service writes through the
   application pool, requires DB_HOST/DB_PORT/DB_NAME to target the same
   database and proves that pool is connected to it. */
const disposable = await requireDisposableUrl('MFG_NORM_TEST_URL', /^sunaar_mfg_norm_test_[a-z0-9_]+$/, { appPool: pool });
after(() => disposable.close());
test('owned localhost PostgreSQL MFG revisions and atomic concurrency', { skip: disposable.skip }, async t => {
    const db = new pg.Client(disposable.connection); await db.connect();
    const read = async branch => (await db.query(`SELECT norm_pcs,${mfgRevisionSql('v')} AS revision FROM inventory.stock_norm_mfg_values v WHERE slab_id=7 AND mfg_type_id=20 AND branch_id=$1`, [branch])).rows[0];
    const auditCount = async () => Number((await db.query("SELECT COUNT(*) FROM audit.stock_order_events WHERE event_type='mfg_norm_value_changed'")).rows[0].count);
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA audit;
            CREATE TABLE core.branches(id integer PRIMARY KEY,is_active boolean NOT NULL,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.is_active, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE inventory.stock_norm_products(id integer PRIMARY KEY,main_category text,norm_type text,parent_product_id integer,is_active boolean NOT NULL);
            CREATE TABLE inventory.stock_norm_slabs(id integer PRIMARY KEY,product_id integer REFERENCES inventory.stock_norm_products(id));
            CREATE TABLE inventory.stock_norm_mfg_values(id serial PRIMARY KEY,slab_id integer REFERENCES inventory.stock_norm_slabs(id),branch_id integer REFERENCES core.branches(id),mfg_type_id integer REFERENCES inventory.stock_norm_products(id),norm_pcs integer NOT NULL,updated_at timestamptz NOT NULL DEFAULT NOW(),UNIQUE(slab_id,branch_id,mfg_type_id));
            -- Columns of the approved 2026-09-13 audit table; its order/scope foreign keys are outside this fixture.
            CREATE TABLE audit.stock_order_events(id bigserial PRIMARY KEY,event_type text NOT NULL,actor_type text NOT NULL,actor_id integer,order_id integer,scope_id bigint,reason text,before_state jsonb,after_state jsonb,created_at timestamptz NOT NULL DEFAULT NOW());
            INSERT INTO core.branches VALUES(4,TRUE),(5,TRUE),(6,FALSE);
            INSERT INTO inventory.stock_norm_products VALUES(6,'gold-plain','product',NULL,TRUE),(20,'gold-plain','mfg_type',NULL,TRUE),(21,'diamond-jewellery','mfg_type',NULL,TRUE),(22,'gold-plain','product',NULL,TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(7,6);`);
        assert.deepEqual((await db.query('SELECT id,is_active FROM core.v_active_branches WHERE id=6')).rows, [{ id: 6, is_active: false }]);
        await t.test('absent cells require null; explicit zero is stored with exact six-digit revision', async () => {
            const result = await saveMfgNormValues([cell(null, 0)], admin, why);
            assert.equal(result.saved, 1); assert.equal(result.cells[0].norm_pcs, 0); assert.equal(validMfgRevision(result.cells[0].revision), true);
            await assert.rejects(saveMfgNormValues([cell(null, 9)], admin, why), error => error.code === 'MFG_NORM_CONFLICT' && error.current[0].norm_pcs === 0);
            assert.equal((await read(4)).norm_pcs, 0);
        });
        await t.test('only changed MFG cells need a reason and each writes one audit row', async () => {
            const before = await auditCount(), current = await read(4);
            await assert.rejects(saveMfgNormValues([cell(current.revision, current.norm_pcs + 1)], admin), error => error.status === 422 && error.code === 'MFG_REASON_REQUIRED');
            assert.deepEqual(await read(4), current, 'a change refused for its reason writes nothing');
            const unchanged = await saveMfgNormValues([cell(current.revision, current.norm_pcs)], admin);
            assert.equal(unchanged.changed, 0); assert.equal(unchanged.unchanged, 1); assert.equal(unchanged.saved, 1);
            assert.equal(await auditCount(), before, 'an unchanged cell is not a norm change');
            const next = await read(4);
            const changed = await saveMfgNormValues([cell(next.revision, next.norm_pcs + 5)], admin, why);
            assert.equal(changed.changed, 1); assert.equal(await auditCount(), before + 1);
            const [row] = (await db.query("SELECT actor_type,actor_id,reason,before_state,after_state FROM audit.stock_order_events WHERE event_type='mfg_norm_value_changed' ORDER BY id DESC LIMIT 1")).rows;
            assert.equal(row.actor_type, 'admin'); assert.equal(row.actor_id, 1); assert.equal(row.reason, why.reason);
            assert.deepEqual({ slab_id: row.before_state.slab_id, branch_id: row.before_state.branch_id, mfg_type_id: row.before_state.mfg_type_id, norm_pcs: row.before_state.norm_pcs },
                { slab_id: 7, branch_id: 4, mfg_type_id: 20, norm_pcs: next.norm_pcs });
            assert.equal(row.after_state.norm_pcs, next.norm_pcs + 5); assert.equal(row.after_state.revision, changed.cells[0].revision);
            assert.equal(row.after_state.actor_name, 'MFG QA');
        });
        await t.test('timestamp microseconds survive decoding and future timestamps still advance monotonically', async () => {
            await db.query("UPDATE inventory.stock_norm_mfg_values SET updated_at='2090-01-01T00:00:00.000001Z' WHERE branch_id=4");
            const before = await read(4); assert.equal(before.revision, '2090-01-01T00:00:00.000001Z');
            const result = await saveMfgNormValues([cell(before.revision, 12)], admin, why);
            assert.equal(result.cells[0].revision, '2090-01-01T00:00:00.000002Z');
        });
        await t.test('simultaneous null expectations cannot both create the same absent cell', async () => {
            const results = await Promise.allSettled([saveMfgNormValues([cell(null, 1, 5)], admin, why), saveMfgNormValues([cell(null, 2, 5)], admin, why)]);
            assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
            assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'MFG_NORM_CONFLICT').length, 1);
            await db.query('DELETE FROM inventory.stock_norm_mfg_values WHERE branch_id=5');
        });
        await t.test('concurrent writers of one revision produce exactly one confirmation and one conflict', async () => {
            const before = await read(4);
            const results = await Promise.allSettled([saveMfgNormValues([cell(before.revision, 14)], admin, why), saveMfgNormValues([cell(before.revision, 19)], admin, why)]);
            const confirmed = results.filter(result => result.status === 'fulfilled'), conflict = results.filter(result => result.status === 'rejected');
            assert.equal(confirmed.length, 1); assert.equal(conflict.length, 1); assert.equal(conflict[0].reason.code, 'MFG_NORM_CONFLICT');
            assert.equal((await read(4)).norm_pcs, confirmed[0].value.cells[0].norm_pcs);
        });
        await t.test('a stale cell prevents every write in the submitted batch', async () => {
            await saveMfgNormValues([cell(null, 2, 5)], admin, why);
            const first = await read(4), second = await read(5);
            await assert.rejects(saveMfgNormValues([cell(first.revision, 99), cell(null, 99, 5)], admin, why), error => error.code === 'MFG_NORM_CONFLICT' && error.current.length === 2);
            assert.deepEqual(await read(4), first); assert.deepEqual(await read(5), second);
        });
        await t.test('uncertain committed retry and a delayed original cannot overwrite a newer reviewed write', async () => {
            const original = cell((await read(4)).revision, 31);
            await saveMfgNormValues([original], admin, why); // Deliberately ignore this acknowledgement.
            await assert.rejects(saveMfgNormValues([original], admin, why), error => error.code === 'MFG_NORM_CONFLICT' && error.current[0].norm_pcs === 31);
            const reviewed = await read(4); await saveMfgNormValues([cell(reviewed.revision, 33)], admin, why);
            await assert.rejects(saveMfgNormValues([original], admin, why), error => error.code === 'MFG_NORM_CONFLICT');
            assert.equal((await read(4)).norm_pcs, 33);
        });
        await t.test('active roster and same-category MFG/product identity are rechecked inside the transaction', async () => {
            await assert.rejects(saveMfgNormValues([cell(null, 1, 6)], admin, why), error => error.code === 'MFG_SHOWROOM_INACTIVE');
            for (const mfg of [21, 22]) await assert.rejects(saveMfgNormValues([{ ...cell(), mfg_type_id: mfg }], admin, why), error => error.code === 'MFG_CONFIGURATION_CHANGED');
            await db.query('UPDATE inventory.stock_norm_products SET is_active=FALSE WHERE id=20');
            await assert.rejects(saveMfgNormValues([cell((await read(4)).revision)], admin, why), error => error.code === 'MFG_CONFIGURATION_CHANGED');
            await db.query('UPDATE inventory.stock_norm_products SET is_active=TRUE WHERE id=20');
            const scoped = await saveMfgNormValues([cell((await read(5)).revision, 7, 5)], { role: 'inventory', account_type: 'employee', sub: 5, branch_ids: ['5'] }, why);
            assert.equal(scoped.cells[0].branch_id, 5);
        });
        await t.test('capacity gate precedes product locks, so a waiting save observes changed configuration', async () => {
            await db.query('BEGIN'); await db.query('SELECT pg_advisory_xact_lock(19860913,1)');
            const request = saveMfgNormValues([cell((await read(4)).revision)], admin, why);
            let waiting = false;
            for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
                waiting = (await db.query(`SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
                    WHERE l.locktype='advisory' AND l.classid=19860913 AND l.objid=1 AND NOT l.granted AND a.datname=current_database()`)).rowCount > 0;
                if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
            }
            assert.equal(waiting, true, 'The save must be observed waiting on the capacity gate.');
            await db.query("SET LOCAL lock_timeout='1s'");
            await db.query('UPDATE inventory.stock_norm_products SET is_active=FALSE WHERE id=6'); await db.query('COMMIT');
            await assert.rejects(request, error => error.code === 'MFG_CONFIGURATION_CHANGED');
            assert.equal((await read(4)).norm_pcs, 33);
        });
    } finally { await db.query('ROLLBACK'); await pool.end(); await db.query('DROP SCHEMA inventory CASCADE; DROP SCHEMA core CASCADE; DROP SCHEMA audit CASCADE'); await db.end(); }
});
