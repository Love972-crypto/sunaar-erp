/* Super Admin target-entry removal. Synthetic, newly empty loopback DB only. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import routes from '../src/routes/targets.routes.js';
import { getRemovedRsos, setRsoRemoval } from '../src/controllers/targets.controller.js';
import { getRsoGrid, getRsoSaved, saveRsoTargets, setRsoTargetRemoval, listRemovedRsos,
    setRsoStatus, copyScheme, buildRsoTemplate, importRsoTemplate, getIncentiveConfig, loadIncentivePayout } from '../src/services/targets.service.js';

const disposable = await requireDisposableUrl('RSO_TARGET_REMOVAL_TEST_URL',
    /^sunaar_rso_target_removal_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const owner = { role: 'super_admin', sub: 1, account_type: 'admin', full_name: 'Synthetic owner' };
const call = async (controller, extra = {}) => {
    const result = { status: 200 };
    const res = { status(n) { result.status = n; return res; }, json(body) { result.body = body; return body; } };
    await controller({ user: owner, query: {}, body: {}, ...extra }, res);
    return result;
};
const grid = (month = '2001-02', extra = {}) => getRsoGrid({ month, user: owner, unpaged: true, ...extra });
const removed = (month = '2001-02', extra = {}) => listRemovedRsos({ month, user: owner, ...extra });
const token = async (key = 'E:101', month = '2001-02') => {
    const row = (await grid(month)).rows.find((r) => r.rso_key === key)
        || (await removed(month)).rows.find((r) => r.rso_key === key);
    assert.ok(row, `fixture row ${key} in ${month}`);
    return row.removal_version;
};
const change = async (key, remove, month = '2001-02', extra = {}) => setRsoTargetRemoval({ month, user: owner,
    rso_key: key, removed: remove, reason: remove ? 'Synthetic employee left' : 'Synthetic restore correction',
    expectedVersion: await token(key, month), sourceRef: 'POST /api/targets/rso-removal', ...extra });
const raw = async () => ({
    salary: (await pool.query('SELECT * FROM targets.rso_salary ORDER BY id')).rows,
    targets: (await pool.query('SELECT * FROM targets.rso_targets ORDER BY id')).rows,
    employees: (await pool.query('SELECT * FROM hr.employees ORDER BY id')).rows,
    payouts: (await pool.query('SELECT * FROM targets.incentive_payouts ORDER BY scheme_id,rso_key')).rows,
});
const audits = async () => (await pool.query(`SELECT actor_role,reason,source_ref,before_state,after_state
    FROM audit.entity_change_events WHERE after_state->>'part' = 'rso_target_removal' ORDER BY id`)).rows;

before(async () => {
    if (!disposable.enabled) return;
    const schema = await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await pool.query('CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA audit;');
    for (const name of ['core.branches', 'hr.employees']) {
        const definition = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(definition); await pool.query(definition[0]);
    }
    await pool.query(`ALTER TABLE core.branches ADD COLUMN active_since DATE;
        CREATE VIEW core.v_active_branches AS SELECT *, TRUE AS sells FROM core.branches;
        INSERT INTO core.branches(id,code,name,active_since) VALUES(1,'SYN','Synthetic showroom','1999-01-01');`);
    await pool.query(await fs.readFile(new URL('../db/targets-schema.sql', import.meta.url), 'utf8'));
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
    for (const code of ['101', '102', '103']) await pool.query(`INSERT INTO hr.employees
        (emp_code,full_name,role,branch_id,email,password_hash) VALUES($1,$2,'user',1,$3,'synthetic')`,
    [code, `Synthetic RSO ${code}`, `rso${code}@example.invalid`]);
    for (const month of ['2001-01','2001-02','2001-03']) await saveRsoTargets({ month, user: owner, rows: ['101','102','105'].map((emp_code) => ({
        emp_code, rso_name: `Synthetic RSO ${emp_code}`, branch_id: 1, salary: 10000,
        heads: [{ head_slug: 'sale', method: 'salary_multiple', multiple: 5 }] })) });
    const cfg = await getIncentiveConfig({ month: '2001-02' });
    await pool.query(`INSERT INTO targets.incentive_settings(scheme_id,finalized_at,grand_total)
        VALUES($1,NOW(),123) ON CONFLICT(scheme_id) DO UPDATE SET finalized_at=NOW(),grand_total=123`, [cfg.scheme.id]);
    await pool.query(`INSERT INTO targets.incentive_payouts(scheme_id,rso_key,emp_code,rso_name,branch_id,branch_code,total,breakdown)
        VALUES($1,'E:101','101','Synthetic RSO 101',1,'SYN',123,'[]')`, [cfg.scheme.id]);
});
after(async () => { await pool.end(); await disposable.close(); });

test('remove, restore and removed-list reject every non-Super Admin at route and service', async () => {
    for (const role of ['admin','branch_manager','manager','floor_manager','user','other_staff','vendor',undefined]) {
        for (const [path, method] of [['/rso-removal','post'],['/rso-removed','get']]) {
            const layer = routes.stack.find((x) => x.route?.path === path).route.stack[0];
            let allowed = false, status = 200;
            const res = { status(n) { status = n; return res; }, json() {} };
            layer.handle({ user: role ? { role } : undefined }, res, () => { allowed = true; });
            assert.equal(allowed, false, `${method} ${path} ${role}`);
            assert.equal(status, role ? 403 : 401);
        }
        for (const removed of [true,false]) await assert.rejects(setRsoTargetRemoval({ user: { role }, removed }), { status: 403 });
        await assert.rejects(listRemovedRsos({ user: { role } }), { status: 403 });
    }
});

test('invalid identity, boolean, reason and absent version are rejected before database work', async () => {
    const query = pool.query, connect = pool.connect;
    pool.query = pool.connect = async () => { throw new Error('Unexpected database access'); };
    const args = { user: owner, month: '2001-02', rso_key: 'E:101', removed: true, expectedVersion: 'loaded', reason: 'Left showroom' };
    try {
        for (const rso_key of ['E:0','E:-2','E:abc','E:9007199254740993',null])
            await assert.rejects(setRsoTargetRemoval({ ...args, rso_key }), { status: 400 });
        await assert.rejects(setRsoTargetRemoval({ ...args, removed: 'false' }), { status: 400 });
        await assert.rejects(setRsoTargetRemoval({ ...args, reason: '' }), { status: 422 });
        await assert.rejects(setRsoTargetRemoval({ ...args, expectedVersion: undefined }), { code: 'CONFIG_NOT_LOADED' });
    } finally { pool.query = query; pool.connect = connect; }
});

test('migration is additive and idempotent, retaining existing alert dismissal', { skip }, async () => {
    await setRsoStatus({ rso_key: 'E:101', is_active: false, user: owner, reason: 'Synthetic dismiss' });
    const migration = await fs.readFile(new URL('../db/migrations/2026_11_02_rso_target_removal.sql', import.meta.url), 'utf8');
    await pool.query(migration); await pool.query(migration);
    assert.equal((await pool.query("SELECT is_active FROM targets.rso_status WHERE rso_key='E:101'")).rows[0].is_active, false);
});

test('selected-month removal persists, adjusts search/count/paging, and keeps earlier months', { skip }, async () => {
    const before = await grid();
    const result = await change('E:101', true);
    assert.equal(result.changed, true); assert.equal(result.removed_from_month, '2001-02');
    for (const month of ['2001-02','2001-03','2002-01']) {
        const current = await grid(month);
        assert.equal(current.rows.some((r) => r.rso_key === 'E:101'), false);
        assert.equal((await grid(month, { q: '101' })).total, 0);
    }
    assert.equal((await grid()).total, before.total - 1);
    assert.equal((await grid('2001-01')).rows.some((r) => r.rso_key === 'E:101'), true);
    assert.equal((await removed()).rows[0].rso_key, 'E:101');
    const event = (await audits()).at(-1);
    assert.equal(event.actor_role, 'super_admin'); assert.equal(event.reason, 'Synthetic employee left');
    assert.equal(event.source_ref, 'POST /api/targets/rso-removal');
    assert.equal(event.after_state.removal.removed_from_month, '2001-02');
});

test('removal and restore preserve stored pay, account state, live payout inputs and finalized payout', { skip }, async () => {
    const before = await raw(), saved = await getRsoSaved({ month: '2001-02', user: owner });
    const snapshot = await loadIncentivePayout({ month: '2001-02', user: owner });
    assert.equal(snapshot.finalized, true); assert.equal(snapshot.rows[0].total, 123);
    assert.ok(saved.salaries.some((r) => r.rso_key === 'E:101'), 'removed person still paid from saved inputs');
    await change('E:101', false);
    assert.deepEqual(await raw(), before);
    assert.deepEqual(await getRsoSaved({ month: '2001-02', user: owner }), saved);
    assert.deepEqual(await loadIncentivePayout({ month: '2001-02', user: owner }), snapshot);
    const version = await token();
    await change('E:101', true); await change('E:101', false);
    assert.notEqual(await token(), version, 'revision prevents remove/restore ABA');
    assert.deepEqual(await raw(), before);
});

test('two concurrent removals with the same loaded token produce one audited change and one conflict', { skip }, async () => {
    const expectedVersion = await token(); const before = (await audits()).length;
    const args = { month: '2001-02', user: owner, rso_key: 'E:101', removed: true, expectedVersion, reason: 'Synthetic concurrent removal' };
    const results = await Promise.allSettled([setRsoTargetRemoval(args), setRsoTargetRemoval(args)]);
    assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(results.find((x) => x.status === 'rejected').reason.code, 'CONFIG_CHANGED');
    assert.equal((await audits()).length, before + 1);
});

test('legacy alert restore cannot undo Super Admin target removal', { skip }, async () => {
    const before = await token();
    await setRsoStatus({ rso_key: 'E:101', is_active: true, user: { ...owner, role: 'admin' }, reason: 'Restore alert only' });
    assert.equal(await token(), before);
    assert.equal((await grid()).rows.some((r) => r.rso_key === 'E:101'), false);
});

test('a stale bulk target save is rejected atomically, while pre-removal months remain editable', { skip }, async () => {
    const before = await raw();
    const rows = ['102','101'].map((emp_code) => ({ emp_code, salary: 99999, heads: [{ head_slug: 'sale', method: 'absolute', param: 1 }] }));
    await assert.rejects(saveRsoTargets({ month: '2001-02', user: owner, rows }), { code: 'RSO_REMOVED_FROM_TARGETS' });
    assert.deepEqual(await raw(), before);
    await saveRsoTargets({ month: '2001-01', user: owner, rows: [{ emp_code: '101', salary: 10000 }] });
});

test('copy excludes future removed targets but preserves existing destination salaries and targets', { skip }, async () => {
    const before = await raw();
    await copyScheme({ fromMonth: '2001-01', toMonth: '2001-03', user: owner, reason: 'Synthetic copy existing' });
    assert.deepEqual((await raw()).salary, before.salary); assert.deepEqual((await raw()).targets, before.targets);
    await copyScheme({ fromMonth: '2001-01', toMonth: '2001-04', user: owner, reason: 'Synthetic copy new' });
    const saved = await getRsoSaved({ month: '2001-04', user: owner });
    assert.equal(saved.salaries.some((r) => r.rso_key === 'E:101'), false);
    assert.equal(saved.salaries.some((r) => r.rso_key === 'E:102'), true);
});

test('template excludes removed RSOs and an old spreadsheet cannot restore them', { skip }, async () => {
    const buffer = await buildRsoTemplate({ month: '2001-02', user: owner });
    const book = XLSX.read(buffer, { type: 'buffer' });
    const sheet = book.Sheets[book.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet);
    assert.equal(rows.some((r) => String(r['Emp Code']) === '101'), false);
    const old = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(old, XLSX.utils.json_to_sheet([{ 'Emp Code': '101', 'RSO Name': 'Synthetic', 'Salary': 888 }]), book.SheetNames[0]);
    const before = await raw();
    await assert.rejects(importRsoTemplate({ month: '2001-02', user: owner, buffer: XLSX.write(old, { type: 'buffer', bookType: 'xlsx' }) }), { code: 'RSO_REMOVED_FROM_TARGETS' });
    assert.deepEqual(await raw(), before);
});

test('an employee with no salary or sales can be removed, listed and restored', { skip }, async () => {
    await change('E:103', true);
    assert.ok((await removed()).rows.some((r) => r.rso_key === 'E:103'));
    await change('E:103', false);
    assert.ok((await grid()).rows.some((r) => r.rso_key === 'E:103'));
});

test('an imported-only RSO can be removed and an unchanged request adds no audit event', { skip }, async () => {
    const before = await raw();
    assert.equal((await grid()).rows.find((r) => r.rso_key === 'E:105').user_exists, false);
    const first = await change('E:105', true);
    const count = (await audits()).length;
    const again = await change('E:105', true);
    assert.equal(again.changed, false); assert.equal(again.removal_version, first.removal_version);
    assert.equal((await audits()).length, count);
    await change('E:105', false);
    assert.deepEqual(await raw(), before);
});

test('audit failure rolls removal back and releases the lock for retry', { skip }, async () => {
    const before = await raw(); const version = await token('E:103');
    await pool.query(`CREATE FUNCTION audit.reject_removal_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.after_state->>'part'='rso_target_removal' THEN RAISE EXCEPTION 'synthetic audit refusal'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER reject_removal_fixture BEFORE INSERT ON audit.entity_change_events FOR EACH ROW EXECUTE FUNCTION audit.reject_removal_fixture();`);
    try { await assert.rejects(change('E:103', true), /synthetic audit refusal/); }
    finally { await pool.query('DROP TRIGGER reject_removal_fixture ON audit.entity_change_events; DROP FUNCTION audit.reject_removal_fixture();'); }
    assert.equal(await token('E:103'), version); assert.deepEqual(await raw(), before);
    await change('E:103', true); await change('E:103', false);
});

test('copy queued behind a removal sees its committed exclusion, with no stale repeatable-read snapshot', { skip }, async () => {
    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await blocker.query("SELECT pg_advisory_xact_lock(hashtext('targets.rso_removal'),0)");
    await blocker.query(`INSERT INTO targets.rso_status(rso_key,rso_name,target_removed_from_month,target_removal_revision)
        VALUES('E:102','Synthetic RSO 102','2001-05-01',1) ON CONFLICT(rso_key) DO UPDATE
        SET target_removed_from_month=EXCLUDED.target_removed_from_month,target_removal_revision=targets.rso_status.target_removal_revision+1`);
    let settled = false;
    const copying = copyScheme({ fromMonth: '2001-01', toMonth: '2001-05', user: owner, reason: 'Synthetic concurrent copy' }).finally(() => { settled = true; });
    try {
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(settled, false);
        await blocker.query('COMMIT'); await copying;
    } finally { await blocker.query('ROLLBACK'); blocker.release(); }
    const saved = await getRsoSaved({ month: '2001-05', user: owner });
    assert.equal(saved.salaries.some((r) => r.rso_key === 'E:102'), false);
    await change('E:102', false, '2001-05');
});

test('removed register is independently paginated at 50 and search never exposes another role', { skip }, async () => {
    await pool.query(`INSERT INTO targets.rso_status(rso_key,rso_name,target_removed_from_month)
        SELECT 'E:'||n,'Synthetic removed '||n,'2001-02-01'::date FROM generate_series(1001,1060) n`);
    try {
        const page = await removed('2001-02', { page: 2 });
        assert.equal(page.total, 61); assert.equal(page.perPage, 50); assert.equal(page.rows.length, 11); assert.equal(page.pages, 2);
        const found = await call(getRemovedRsos, { query: { month: '2001-02', q: '1042' } });
        assert.equal(found.status, 200); assert.equal(found.body.total, 1);
        const forbidden = await call(getRemovedRsos, { user: { ...owner, role: 'admin' }, query: { month: '2001-02' } });
        assert.equal(forbidden.status, 403);
    } finally { await pool.query("DELETE FROM targets.rso_status WHERE rso_key ~ '^E:10[0-9]{2}$'"); }
});

test('controller preserves version conflicts and restore authorization', { skip }, async () => {
    const reply = await call(setRsoRemoval, { body: { month: '2001-02', rso_key: 'E:101', removed: false, removal_version: 'stale', reason: 'Synthetic restore' } });
    assert.equal(reply.status, 409); assert.equal(reply.body.code, 'CONFIG_CHANGED');
    assert.equal(reply.body.latest.removed_from_month, '2001-02');
    const denied = await call(setRsoRemoval, { user: { ...owner, role: 'admin' }, body: { month: '2001-02', rso_key: 'E:101', removed: false, reason: 'Synthetic restore' } });
    assert.equal(denied.status, 403);
    await change('E:101', false);
});
