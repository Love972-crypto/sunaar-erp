/* W9-01 — change history for targets, incentive, scoring, Kitty cut-offs and
 * customer corrections (findings SEC-08, SEC-09; owner decision OQ-04).
 *
 * Every save of a month's showroom/RSO targets, RSO/staff incentive config,
 * scoring config, payout snapshot and Kitty cut-offs, every customer date
 * correction and every Google-review RSO mapping writes ONE
 * audit.entity_change_events row in the same transaction as the change,
 * through the W8-05 writer: actor, time, reason, route and the before/after
 * state, with the before-state read under FOR UPDATE. Clearing targets,
 * unlocking a month, copying a month, correcting a date and changing an
 * existing review mapping need a reason (422 REASON_REQUIRED without one).
 * Lock, unlock, copy and payout finalize are stored under their own actions
 * ('lock', 'unlock', 'copy', 'finalize'; U167), and always recorded.
 *
 * The PostgreSQL half runs only when TARGETS_AUDIT_TEST_URL names a newly
 * created, empty loopback database matching sunaar_targets_audit_test_* and
 * DB_NAME names the same database (the suite drives the application pool).
 * It builds a production-shaped fixture (core.v_active_branches without an
 * is_active filter), applies the real schema files and the approved audit
 * migration, and drops every schema it created. Those tests are declared
 * first, so the services' memoised on-demand DDL runs against the real
 * database and not against a stub. The stubbed half always runs.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import {
    saveStore, saveRso, saveIncentive, saveStaffIncentive, saveScoring, copy, lock, unlock, clearStore, clearRso,
    setRsoActive,
} from '../src/controllers/targets.controller.js';
import { saveConfig } from '../src/controllers/kitty.controller.js';
import { correctDate as correctDateController } from '../src/controllers/celebrations.controller.js';
import { assignRso as assignRsoController, getShowroomOptions } from '../src/controllers/googleReviews.controller.js';
import { correctDate } from '../src/services/celebrations.service.js';
import { filterOptions as celebrationFilterOptions } from '../src/services/celebrations.service.js';
import { assignRso, showroomOptions } from '../src/services/googleReviews.service.js';
import { requireChangeReason, optionalChangeReason } from '../src/services/targets.service.js';
import { cutoffState } from '../src/services/kittyStorage.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('TARGETS_AUDIT_TEST_URL', /^sunaar_targets_audit_test_[a-z0-9_]+$/, { appPool: pool });
const FIXTURE_SCHEMAS = ['audit', 'google_reviews', 'crm', 'kitty', 'targets', 'hr', 'core'];
let fixtureCreated = false;
after(async () => {
    if (fixtureCreated) await pool.query(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMAS.join(', ')} CASCADE`);
    await pool.end();
    await disposable.close();
});

const MIGRATION = new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url);
const ADMIN = Object.freeze({ sub: 1, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic owner' });
const MANAGER = Object.freeze({ sub: 21, account_type: 'employee', role: 'branch_manager', full_name: 'Synthetic manager', branch_ids: [7] });
const RSO = Object.freeze({ sub: 31, account_type: 'employee', role: 'user', full_name: 'Synthetic RSO', emp_code: '123', branch_ids: [7] });

const response = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};
const call = async (controller, req = {}) => {
    const { state, res } = response();
    await controller({ user: ADMIN, query: {}, params: {}, body: {}, ...req }, res);
    return state;
};
const quietly = async (work) => {
    const { error, warn } = console;
    console.error = () => {}; console.warn = () => {};
    try { return await work(); } finally { Object.assign(console, { error, warn }); }
};

/* ═══════════════════════════════════════════════════════════════════════
   Actual PostgreSQL
   ═══════════════════════════════════════════════════════════════════════ */

const FIXTURE_SQL = `
CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA audit;
CREATE TABLE core.branches (
    id SERIAL PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, name VARCHAR(120) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
-- production shape: no WHERE, is_active exposed
CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b;
CREATE TABLE hr.employees (
    id SERIAL PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
    role VARCHAR(20) NOT NULL, branch_id INTEGER NOT NULL REFERENCES core.branches(id),
    is_active BOOLEAN NOT NULL DEFAULT TRUE);
INSERT INTO core.branches (id, code, name, is_active, active_since) VALUES
    (7, 'TST', 'Synthetic showroom', TRUE, '2020-01-01'),
    (8, 'OLD', 'Closed showroom', FALSE, '2020-01-01');
INSERT INTO hr.employees (emp_code, full_name, role, branch_id) VALUES
    ('101', 'Synthetic RSO A', 'user', 7), ('102', 'Synthetic RSO B', 'user', 7);
`;

const pgTest = (name, fn) => test(name, { skip: disposable.skip, timeout: 60_000 }, fn);
const events = async (entityType, entityId) => (await pool.query(
    `SELECT entity_type, entity_id::text AS entity_id, action, actor_type, actor_id, actor_name, actor_role, reason, source_ref,
            before_state, after_state
       FROM audit.entity_change_events WHERE entity_type = $1 AND entity_id = $2 ORDER BY id`, [entityType, entityId])).rows;
const eventCount = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM audit.entity_change_events')).rows[0].n);
const schemeId = async (month) => (await pool.query(`SELECT id FROM targets.schemes WHERE period_month = $1::date`, [`${month}-01`])).rows[0]?.id;

if (disposable.enabled) {
    test('actual PostgreSQL fixture', { timeout: 60_000 }, async () => {
        assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
        fixtureCreated = true;
        await pool.query(FIXTURE_SQL);
        for (const file of ['targets-schema.sql', 'kitty-schema.sql', 'crm-schema.sql', 'google-reviews-schema.sql']) {
            await pool.query(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
        }
        const migration = await readFile(MIGRATION, 'utf8');
        await pool.query(migration);
        await pool.query(migration);   // idempotent
        await pool.query(`INSERT INTO crm.customers (branch_id, cust_id, name, birthday, anniversary, rso_emp_code, rso_name) VALUES
            (7, '0012', 'Synthetic customer', '1990-01-01', '2015-05-05', 123, 'SYNTHETIC RSO')`);
        await pool.query(`INSERT INTO google_reviews.reviews (branch_id, review_ts, customer_name, rating, rso_name, rso_emp_code) VALUES
            (7, '2026-09-01T10:00:00Z', 'Synthetic reviewer', 5, 'Guess', 101)`);
        assert.equal(await eventCount(), 0);
    });
}

pgTest('ACCEPTANCE (PG): saveIncentive records before_state equal to the prior config; the second save starts where the first ended', async () => {
    const month = '2001-03';
    const config = (kittyRate, extra = {}) => ({
        settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
        slabs: { kitty: [{ threshold_pct: 0, rate: kittyRate, rate_type: 'pct' }, { threshold_pct: 100, rate: 5, rate_type: 'pct' }] },
        tagBonuses: [{ head_slug: 'diamond', tag_threshold: 40000, bonus_pct: 0.5, min_tier: 2 }],
        gates: [{ head_slug: 'kitty', gate_metric: 'collection', threshold_pct: 75, slabs_down: 1, direction: 'down' }],
        specialTags: [], ...extra,
    });
    const first = await call(saveIncentive, { body: { month, config: config(3) } });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const id = await schemeId(month);
    const second = await call(saveIncentive, { body: { month, config: config(4, { specialTags: [{ main_category: 'pjws', tag_id: 'T-1', rate: 1, rate_type: 'flat' }] }), reason: 'Owner raised the kitty floor rate' } });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const trail = await events('incentive_config', String(id));
    assert.equal(trail.length, 2);
    assert.deepEqual(trail[0].before_state, { period_month: month, staff_class: 'rso', settings: null, slabs: [], tag_bonuses: [], gates: [], special_tags: [] });
    assert.deepEqual(trail[1].before_state, trail[0].after_state, 'the second save replaced exactly what the first saved');
    const priorSlabs = trail[1].before_state.slabs.map((s) => [s.head_slug, s.tier, Number(s.threshold_pct), Number(s.rate)]);
    assert.deepEqual(priorSlabs, [['kitty', 1, 0, 3], ['kitty', 2, 100, 5]]);
    assert.equal(trail[1].before_state.settings.kitty_basis, 'gross');
    assert.equal(Number(trail[1].after_state.slabs[0].rate), 4);
    assert.equal(trail[1].after_state.special_tags[0].tag_id, 'T-1');
    assert.deepEqual([trail[1].action, trail[1].actor_type, trail[1].actor_id, trail[1].actor_role, trail[1].reason, trail[1].source_ref],
        ['update', 'admin', 1, 'super_admin', 'Owner raised the kitty floor rate', 'PUT /api/targets/incentive']);

    const unchanged = await call(saveIncentive, { body: { month, config: config(4, { specialTags: [{ main_category: 'pjws', tag_id: 'T-1', rate: 1, rate_type: 'flat' }] }) } });
    assert.equal(unchanged.status, 200);
    assert.equal((await events('incentive_config', String(id))).length, 2, 'saving the same config again is not an edit');
});

pgTest('ACCEPTANCE (PG): clearing RSO targets without a reason is 422 and deletes nothing; with one the deleted rows are the before-state', async () => {
    const month = '2001-04';
    const saved = await call(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 7, salary: 20000, heads: [{ head_slug: 'sale', multiple: 6 }] },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 7, salary: 18000, heads: [] },
    ] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const id = await schemeId(month);
    const rows = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM targets.rso_salary WHERE scheme_id = $1', [id])).rows[0].n);
    assert.equal(await rows(), 2);
    const before = await eventCount();

    for (const reason of [undefined, '', '  ', 'no']) {
        const refused = await call(clearRso, { body: { month, ...(reason === undefined ? {} : { reason }) } });
        assert.equal(refused.status, 422, JSON.stringify(refused.body));
        assert.equal(refused.body.code, 'REASON_REQUIRED');
    }
    assert.equal(await rows(), 2, 'nothing was deleted');
    assert.equal(await eventCount(), before, 'no event without a change');

    const cleared = await call(clearRso, { body: { month, reason: 'Wrong month imported' } });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.deepEqual(cleared.body, { cleared: 2 });
    assert.equal(await rows(), 0);
    const trail = await events('target_scheme', String(id));
    const deletion = trail.at(-1);
    assert.equal(deletion.action, 'delete');
    assert.equal(deletion.after_state, null);
    assert.equal(deletion.reason, 'Wrong month imported');
    assert.equal(deletion.source_ref, 'POST /api/targets/rso/clear');
    assert.deepEqual(deletion.before_state.rso_salary.map((r) => [r.rso_key, Number(r.salary)]), [['E:101', 20000], ['E:102', 18000]]);
    assert.deepEqual(deletion.before_state.rso_targets.map((r) => [r.rso_key, r.head_slug, Number(r.resolved_value)]), [['E:101', 'sale', 120000]]);
    assert.deepEqual(trail[0].before_state.rso_salary, [], 'the first save started from no rows');
});

pgTest('ACCEPTANCE (PG): two successive date corrections write two events; the second before equals the first correction', async () => {
    const first = await call(correctDateController, { body: { branchId: 7, custId: '0012', field: 'birthday', value: '1990-01-02', reason: 'Customer confirmed on call' } });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const second = await call(correctDateController, { body: { branchId: 7, custId: '0012', field: 'birthday', value: '1990-02-01', reason: 'Day and month were swapped' } });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const refused = await call(correctDateController, { body: { branchId: 7, custId: '0012', field: 'birthday', value: '1990-03-01' } });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'REASON_REQUIRED');
    const customerId = (await pool.query(`SELECT id::text AS id, to_char(corrected_birthday, 'YYYY-MM-DD') AS corrected FROM crm.customers WHERE cust_id = '0012'`)).rows[0];
    assert.equal(customerId.corrected, '1990-02-01');
    const trail = await events('customer_date_correction', customerId.id);
    assert.equal(trail.length, 2);
    assert.equal(trail[0].before_state.value, null);
    assert.equal(trail[0].after_state.value, '1990-01-02');
    assert.equal(trail[1].before_state.value, trail[0].after_state.value);
    assert.equal(trail[1].after_state.value, '1990-02-01');
    assert.equal(trail[1].before_state.source_value, '1990-01-01', 'the JewelDB date is kept beside the correction');
    assert.deepEqual([trail[1].reason, trail[1].actor_type, trail[1].actor_id, trail[1].source_ref],
        ['Day and month were swapped', 'admin', 1, 'PATCH /api/crm/celebrations/correct-date']);
});

pgTest('ACCEPTANCE (PG): an admin reassigning a review keeps the previous RSO; a reassignment without a reason is 422', async () => {
    const reviewId = (await pool.query(`SELECT id::text AS id FROM google_reviews.reviews WHERE customer_name = 'Synthetic reviewer'`)).rows[0].id;
    const refused = await call(assignRsoController, { params: { id: reviewId }, body: { empCode: '102' } });
    assert.equal(refused.status, 422);
    assert.equal(refused.body.code, 'REASON_REQUIRED');
    assert.equal((await pool.query('SELECT rso_emp_code FROM google_reviews.reviews WHERE id = $1', [reviewId])).rows[0].rso_emp_code, 101);
    const moved = await call(assignRsoController, { params: { id: reviewId }, body: { empCode: '102', reason: 'Customer named RSO B' } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const trail = await events('google_review_assignment', reviewId);
    assert.equal(trail.length, 1);
    assert.equal(trail[0].before_state.rso_emp_code, 101);
    assert.equal(trail[0].after_state.rso_emp_code, 102);
    assert.equal(trail[0].reason, 'Customer named RSO B');
});

pgTest('PG: Kitty cut-offs, lock/unlock and copy are audited with their route; unlock and copy need a reason', async () => {
    const cutoffs = await call(saveConfig, { body: { month: '2001-06', same: 6, perScheme: [{ scheme_name: 'BDN 20', prematured_inst_no: 8 }],
        expected_fingerprint: (await import('../src/services/kittyStorage.service.js')).cutoffFingerprint('2001-06', []), reason: 'New scheme cut-off' } });
    assert.equal(cutoffs.status, 200, JSON.stringify(cutoffs.body));
    const kitty = await events('kitty_cutoff', '200106');
    assert.equal(kitty.length, 1);
    assert.deepEqual(kitty[0].before_state, { period_month: '2001-06', same_for_all: null, per_scheme: [] });
    assert.deepEqual(kitty[0].after_state, { period_month: '2001-06', same_for_all: 6, per_scheme: [{ scheme_name: 'BDN 20', prematured_inst_no: 8 }] });

    const month = '2001-04';
    const id = await schemeId(month);
    assert.equal((await call(lock, { body: { month } })).status, 200);
    const refused = await call(unlock, { body: { month } });
    assert.equal(refused.status, 422);
    assert.equal((await pool.query('SELECT status FROM targets.schemes WHERE id = $1', [id])).rows[0].status, 'locked');
    assert.equal((await call(unlock, { body: { month, reason: 'Correct April salaries' } })).status, 200);
    const lockTrail = (await events('target_scheme', String(id))).filter((e) => /lock/.test(e.source_ref));
    // U167: lock and unlock are stored under their own actions, which the widened action CHECK accepts.
    assert.deepEqual(lockTrail.map((e) => [e.source_ref, e.action, e.before_state.status, e.after_state.status, e.reason]), [
        ['POST /api/targets/lock', 'lock', 'draft', 'locked', null],
        ['POST /api/targets/unlock', 'unlock', 'locked', 'draft', 'Correct April salaries'],
    ]);

    assert.equal((await call(saveStore, { body: { month: '2001-03', rows: [{ branch_id: 7, head_slug: 'sale', param: 500000 }] } })).status, 200);
    assert.equal((await call(copy, { body: { from_month: '2001-03', to_month: '2001-07' } })).status, 422);
    const copied = await call(copy, { body: { from_month: '2001-03', to_month: '2001-07', reason: 'Start July from March' } });
    assert.equal(copied.status, 200, JSON.stringify(copied.body));
    const july = (await events('target_scheme', String(copied.body.id))).at(-1);
    assert.equal(july.source_ref, 'POST /api/targets/copy');
    assert.equal(july.action, 'copy');
    assert.deepEqual(july.before_state.store_targets, []);
    assert.deepEqual(july.after_state.store_targets.map((r) => [r.branch_id, r.head_slug, Number(r.param)]), [[7, 'sale', 500000]]);
});

pgTest('PG: the history stays append-only for these entity types', async () => {
    await assert.rejects(pool.query(`UPDATE audit.entity_change_events SET reason = 'edited' WHERE entity_type = 'incentive_config'`), /append-only/);
    await assert.rejects(pool.query(`DELETE FROM audit.entity_change_events WHERE entity_type = 'kitty_cutoff'`), /append-only/);
});

pgTest('ACCEPTANCE (PG, U165): hiding then restoring an RSO in the no-target alert writes two rso_alert_status events', async () => {
    const statusRows = async (key) => Number((await pool.query('SELECT COUNT(*) AS n FROM targets.rso_status WHERE rso_key = $1', [key])).rows[0].n);
    const start = await eventCount();

    /* No reason: 422 before any write, nothing recorded. */
    const missing = await call(setRsoActive, { body: { rso_key: 'E:101', is_active: false, rso_name: 'Synthetic RSO A' } });
    assert.equal(missing.status, 422);
    assert.equal(missing.body.code, 'REASON_REQUIRED');
    assert.equal(await eventCount(), start, 'a missing reason writes no event');
    assert.equal(await statusRows('E:101'), 0, 'a missing reason hides nobody');

    /* Hide (admin), then hide again (no change), then restore (the RSO's manager). */
    const hidden = await call(setRsoActive, { body: { rso_key: 'E:101', is_active: false, rso_name: 'Synthetic RSO A', reason: 'Left the showroom in August' } });
    assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
    assert.deepEqual(hidden.body, { rso_key: 'E:101', is_active: false, changed: true });
    const again = await call(setRsoActive, { body: { rso_key: 'E:101', is_active: false, reason: 'Hidden twice by mistake' } });
    assert.deepEqual([again.status, again.body], [200, { rso_key: 'E:101', is_active: false, changed: false }]);
    const restored = await call(setRsoActive, { user: MANAGER, body: { rso_key: 'E:0101', is_active: true, reason: 'Back from leave' } });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.deepEqual(restored.body, { rso_key: 'E:101', is_active: true, changed: true });

    const trail = await events('rso_alert_status', '101');
    assert.deepEqual(trail.map((e) => [e.entity_id, e.action, e.actor_type, e.actor_id, e.actor_name, e.actor_role, e.reason, e.source_ref]), [
        ['101', 'create', 'admin', 1, 'Synthetic owner', 'super_admin', 'Left the showroom in August', 'POST /api/targets/rso-status'],
        ['101', 'update', 'employee', 21, 'Synthetic manager', 'branch_manager', 'Back from leave', 'POST /api/targets/rso-status'],
    ]);
    assert.equal(trail[0].before_state, null, 'the first hide creates the status row');
    assert.deepEqual(trail[0].after_state, { rso_key: 'E:101', is_active: false, rso_name: 'Synthetic RSO A' });
    assert.deepEqual(trail[1].before_state, trail[0].after_state, 'the restore replaced exactly what the hide wrote');
    assert.deepEqual(trail[1].after_state, { rso_key: 'E:101', is_active: true, rso_name: 'Synthetic RSO A' });
    const stamped = (await pool.query(`SELECT COUNT(*) AS n FROM audit.entity_change_events
        WHERE entity_type = 'rso_alert_status' AND created_at > NOW() - INTERVAL '5 minutes'`)).rows[0];
    assert.equal(Number(stamped.n), 2, 'each event carries when it happened');

    /* Restoring an RSO nobody hid (no row counts as active) changes nothing. */
    const noop = await call(setRsoActive, { body: { rso_key: 'E:102', is_active: true, reason: 'Never hidden' } });
    assert.deepEqual([noop.status, noop.body], [200, { rso_key: 'E:102', is_active: true, changed: false }]);
    assert.equal(await statusRows('E:102'), 0);
    assert.equal(await eventCount(), start + 2, 'only the two real changes are recorded');

    await assert.rejects(pool.query(`DELETE FROM audit.entity_change_events WHERE entity_type = 'rso_alert_status'`), /append-only/);
});

pgTest('ROSTER (PG): an RSO\'s review showroom options follow their own reviews to active showrooms only; a closed showroom never appears', async () => {
    await pool.query(`INSERT INTO google_reviews.reviews (branch_id, review_ts, customer_name, rating, rso_name, rso_emp_code) VALUES
        (8, '2026-08-01T10:00:00Z', 'Synthetic closed-showroom reviewer', 4, 'Guess', 7102),
        (7, '2026-08-02T10:00:00Z', 'Synthetic transferred-RSO reviewer', 5, 'Guess', 7555)`);
    const codes = async (user) => (await showroomOptions({ user })).showrooms.map((row) => row.showroom_code);
    assert.deepEqual(await codes({ role: 'user', emp_code: '7102', branch_ids: [] }), [], 'the only review sits at a closed showroom');
    assert.deepEqual(await codes({ role: 'user', emp_code: '7102', branch_ids: [7] }), ['TST'], 'the current showroom is listed');
    assert.deepEqual(await codes({ role: 'user', emp_code: '7555', branch_ids: [] }), ['TST'], 'a transferred RSO still reaches the showroom of their reviews');
    assert.deepEqual(await codes({ role: 'user', emp_code: '', branch_ids: [7] }), [], 'no emp code, no reviews, no options');
    assert.deepEqual(await codes({ role: 'admin' }), ['TST'], 'admins get the active roster, never the closed showroom');
    assert.deepEqual(await codes({ role: 'manager', branch_ids: [7, 8] }), ['TST']);
});

/* ═══════════════════════════════════════════════════════════════════════
   Stubbed database
   ═══════════════════════════════════════════════════════════════════════ */

/** Replace the application pool with a scripted fake; every statement is
 *  recorded with where it ran ('pool' or 'client'). */
const stubDb = (handler = () => undefined) => {
    const calls = [];
    const originalQuery = pool.query, originalConnect = pool.connect;
    const run = async (via, sql, params = []) => {
        const text = String(sql?.text ?? sql);
        calls.push({ via, sql: text, params });
        return (await handler(text, params, via)) ?? { rows: [], rowCount: 0 };
    };
    pool.query = (sql, params) => run('pool', sql, params);
    pool.connect = async () => ({ query: (sql, params) => run('client', sql, params), release: (err) => { calls.push({ via: 'release', sql: 'RELEASE', params: [err] }); } });
    return { calls, restore: () => { pool.query = originalQuery; pool.connect = originalConnect; } };
};
const withoutDatabase = async (fn) => {
    const query = pool.query, connect = pool.connect;
    let calls = 0;
    pool.query = pool.connect = async () => { calls++; throw new Error('Database must not be called'); };
    try { await fn(); } finally { pool.query = query; pool.connect = connect; }
    return calls;
};
const auditInserts = (calls) => calls.filter((c) => /INSERT INTO audit\.entity_change_events/.test(c.sql));
/** The audit row as the writer bound it. */
const auditRow = (c) => ({
    entity_type: c.params[0], entity_id: c.params[1], action: c.params[2], actor_type: c.params[3], actor_id: c.params[4],
    actor_name: c.params[5], actor_role: c.params[6], reason: c.params[7], source_ref: c.params[8],
    before: c.params[9] == null ? null : JSON.parse(c.params[9]), after: c.params[10] == null ? null : JSON.parse(c.params[10]),
});
const sqlIndex = (calls, pattern) => calls.findIndex((c) => pattern.test(c.sql));

test('reasons: required ones need 3-500 characters of text; optional ones may be absent', () => {
    for (const value of [undefined, null, '', '   ', 'ab', 42, {}]) {
        assert.throws(() => requireChangeReason(value, 'unlock this month'), { status: 422, code: 'REASON_REQUIRED' });
    }
    assert.throws(() => requireChangeReason('x'.repeat(501), 'unlock this month'), { status: 422, code: 'REASON_TOO_LONG' });
    assert.equal(requireChangeReason('  Salary fix  ', 'unlock this month'), 'Salary fix');
    assert.equal(optionalChangeReason(undefined), null);
    assert.equal(optionalChangeReason('   '), null);
    assert.equal(optionalChangeReason(' ok '), 'ok');
    assert.throws(() => optionalChangeReason(7), { status: 422, code: 'REASON_INVALID' });
    assert.throws(() => optionalChangeReason('x'.repeat(501)), { status: 422, code: 'REASON_TOO_LONG' });
});

test('ACCEPTANCE: clearRso, clearStore, unlock and copy without a reason are 422 before any database call', async () => {
    const calls = await withoutDatabase(async () => {
        for (const [controller, body] of [
            [clearRso, { month: '2001-09' }],
            [clearRso, { month: '2001-09', reason: '  ' }],
            [clearStore, { month: '2001-09', reason: 'no' }],
            [unlock, { month: '2001-09' }],
            [copy, { from_month: '2001-08', to_month: '2001-09' }],
        ]) {
            const reply = await call(controller, { body });
            assert.equal(reply.status, 422, JSON.stringify(reply.body));
            assert.equal(reply.body.code, 'REASON_REQUIRED');
            assert.match(reply.body.message, /^Give a reason to .+ \(at least 3 characters\)\.$/);
        }
        // Same-month copy is still the 400 it always was, before the reason.
        const same = await call(copy, { body: { from_month: '2001-09', to_month: '2001-09' } });
        assert.equal(same.status, 400);
        // A non-admin is refused before the reason matters.
        const manager = await call(clearRso, { user: MANAGER, body: { month: '2001-09' } });
        assert.equal(manager.status, 403);
    });
    assert.equal(calls, 0);
});

/* Prior RSO incentive config, as the database returns it (numerics as text). */
const PRIOR_INCENTIVE = Object.freeze({
    slabs: [
        { head_slug: 'kitty', tier: 1, threshold_pct: '0.00000000', rate: '3.00000000', rate_type: 'pct', note: null },
        { head_slug: 'kitty', tier: 2, threshold_pct: '100.00000000', rate: '5.00000000', rate_type: 'pct', note: null },
    ],
    tag_bonuses: [{ head_slug: 'diamond', staff_class: 'rso', main_category: null, tag_threshold: '40000.00', bonus_pct: '0.50000000', min_tier: 2, note: null }],
    gates: [{ head_slug: 'kitty', staff_class: 'rso', gate_metric: 'collection', gate_category: null, threshold_pct: '75.00000000', slabs_down: 1, direction: 'down', note: null }],
    special_tags: [{ staff_class: 'rso', main_category: 'pjws', tag_id: 'T-9', rate: '2.00000000', rate_type: 'flat', note: null }],
    settings: { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: '10.00000000', kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
});
const NEW_SLABS = [{ head_slug: 'kitty', tier: 1, threshold_pct: '0.00000000', rate: '4.00000000', rate_type: 'pct', note: null }];

/** Answers the RSO incentive reads: FOR UPDATE reads get the prior config,
 *  later reads the saved one; the scheme is id 42. */
const incentiveHandler = (auditFailure = null) => (sql) => {
    if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
    if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
    if (/INSERT INTO audit\.entity_change_events/.test(sql)) {
        if (auditFailure) throw auditFailure;
        return { rows: [{ id: '1' }] };
    }
    const locked = /FOR UPDATE/.test(sql);
    if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: locked ? PRIOR_INCENTIVE.slabs : NEW_SLABS };
    if (/FROM targets\.incentive_tag_bonuses/.test(sql)) return { rows: locked ? PRIOR_INCENTIVE.tag_bonuses : [] };
    if (/FROM targets\.incentive_gates/.test(sql)) return { rows: locked ? PRIOR_INCENTIVE.gates : [] };
    if (/FROM targets\.incentive_special_tags/.test(sql)) return { rows: locked ? PRIOR_INCENTIVE.special_tags : [] };
    if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [locked ? PRIOR_INCENTIVE.settings : { ...PRIOR_INCENTIVE.settings, kitty_basis: 'gross' }] };
    return { rows: [], rowCount: 0 };
};
const NEW_INCENTIVE = {
    settings: { kitty_basis: 'gross' }, slabs: { kitty: [{ threshold_pct: 0, rate: 4, rate_type: 'pct' }] },
    tagBonuses: [], gates: [], specialTags: [],
};

test('ACCEPTANCE: saveIncentive writes one audit event whose before_state equals the prior config, inside the save transaction', async () => {
    const db = stubDb(incentiveHandler());
    try {
        const reply = await call(saveIncentive, { body: { month: '2001-03', config: NEW_INCENTIVE, reason: 'Kitty floor raised' } });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        const inserts = auditInserts(db.calls);
        assert.equal(inserts.length, 1);
        const event = auditRow(inserts[0]);
        assert.deepEqual(event.before, {
            period_month: '2001-03', staff_class: 'rso',
            settings: PRIOR_INCENTIVE.settings,
            slabs: PRIOR_INCENTIVE.slabs, tag_bonuses: PRIOR_INCENTIVE.tag_bonuses,
            gates: PRIOR_INCENTIVE.gates, special_tags: PRIOR_INCENTIVE.special_tags,
        }, 'before_state is the prior config exactly as stored');
        assert.deepEqual(event.after.slabs, NEW_SLABS);
        assert.equal(event.after.settings.kitty_basis, 'gross');
        assert.deepEqual([event.entity_type, event.entity_id, event.action, event.actor_type, event.actor_id, event.actor_role, event.reason, event.source_ref],
            ['incentive_config', 42, 'update', 'admin', 1, 'super_admin', 'Kitty floor raised', 'PUT /api/targets/incentive']);

        // Order inside ONE client transaction: lock → locked reads → delete → audit → commit.
        const tx = db.calls.filter((c) => c.via === 'client');
        const at = (pattern) => sqlIndex(tx, pattern);
        assert.equal(tx[0].sql, 'BEGIN');
        assert.ok(at(/pg_advisory_xact_lock/) < at(/FOR UPDATE/));
        assert.ok(at(/FOR UPDATE/) < at(/DELETE FROM targets\.incentive_slabs/));
        assert.ok(at(/DELETE FROM targets\.incentive_slabs/) < at(/INSERT INTO audit\.entity_change_events/));
        assert.ok(at(/INSERT INTO audit\.entity_change_events/) < at(/^COMMIT$/));
        assert.ok(tx.filter((c) => /FROM targets\.incentive_\w+/.test(c.sql) && /SELECT/.test(c.sql)).slice(0, 5).every((c) => /FOR UPDATE/.test(c.sql)),
            'every before-state read is locked');
    } finally { db.restore(); }
});

test('without the approved audit table an incentive save fails closed (409) and rolls back', async () => {
    const db = stubDb(incentiveHandler(Object.assign(new Error('relation "audit.entity_change_events" does not exist'), { code: '42P01' })));
    try {
        const reply = await quietly(() => call(saveIncentive, { body: { month: '2001-03', config: NEW_INCENTIVE } }));
        assert.equal(reply.status, 409);
        assert.equal(reply.body.code, 'ENTITY_AUDIT_NOT_CONFIGURED');
        const tx = db.calls.filter((c) => c.via === 'client').map((c) => c.sql);
        assert.ok(tx.includes('ROLLBACK'));
        assert.equal(tx.includes('COMMIT'), false);
    } finally { db.restore(); }
});

test('a save by a session without an account id or type is refused (401) and rolled back, never recorded as anonymous', async () => {
    const db = stubDb(incentiveHandler());
    try {
        const reply = await quietly(() => call(saveIncentive, { user: { role: 'admin' }, body: { month: '2001-03', config: NEW_INCENTIVE } }));
        assert.equal(reply.status, 401);
        assert.equal(reply.body.code, 'ENTITY_ACTOR_REQUIRED');
        assert.equal(auditInserts(db.calls).length, 0);
        assert.ok(db.calls.some((c) => c.sql === 'ROLLBACK'));
    } finally { db.restore(); }
});

/* Owner 9-Oct-2026: "Slab picked by" (a column on each slab row) and the
   "Kitty on bill" rule (a column beside the Kitty settings) both move pay. A
   save that changes nothing else must still be an edit on the month's
   history, so both columns have to be part of the audited state. */
test('a save that changes only "Slab picked by" and the Kitty on bill rule is recorded: the audited state carries basis on each slab row and kitty_bill in the settings', async () => {
    const rule = {
        enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
        mix: { gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
            'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' },
        others_as: 'ignore',
    };
    const slab = (basis) => ({ head_slug: 'diamond', tier: 1, threshold_pct: '0.00000000', rate: '0.25000000', rate_type: 'pct', basis, note: null });
    const prior = { slabs: [slab('own_target')], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: null } };
    const saved = { slabs: [slab('showroom_share')], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: rule } };
    const db = stubDb((sql) => {
        if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
        if (/INSERT INTO audit\.entity_change_events/.test(sql)) return { rows: [{ id: '1' }] };
        const state = /FOR UPDATE/.test(sql) ? prior : saved;
        if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: state.slabs };
        if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [state.settings] };
        return undefined;
    });
    try {
        const reply = await call(saveIncentive, { body: { month: '2001-03', reason: 'October plan', config: {
            settings: PRIOR_INCENTIVE.settings, slabs: { diamond: [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
            slabBasis: { diamond: 'showroom_share', antique: 'own_target' }, kittyBill: rule,
        } } });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));

        /* Both states are read with the two columns named, locked first. */
        const stateReads = db.calls.filter((c) => c.via === 'client' && /^\s*SELECT/.test(c.sql));
        const slabReads = stateReads.filter((c) => /FROM targets\.incentive_slabs/.test(c.sql));
        const settingsReads = stateReads.filter((c) => /FROM targets\.incentive_settings/.test(c.sql));
        assert.deepEqual([slabReads.length, settingsReads.length], [2, 2], 'the before-state and the after-state');
        for (const read of slabReads) assert.match(read.sql, /SELECT head_slug, tier, threshold_pct, rate, rate_type, basis, note FROM targets\.incentive_slabs/);
        for (const read of settingsReads) assert.match(read.sql, /kitty_periods_count, kitty_negative_basis, kitty_bill\s+FROM targets\.incentive_settings/);
        assert.match(slabReads[0].sql, /FOR UPDATE$/);

        const inserts = auditInserts(db.calls);
        assert.equal(inserts.length, 1, 'nothing else changed, and it is still an edit');
        const event = auditRow(inserts[0]);
        assert.deepEqual([event.before.slabs[0].basis, event.after.slabs[0].basis], ['own_target', 'showroom_share']);
        assert.deepEqual([event.before.settings.kitty_bill, event.after.settings.kitty_bill], [null, rule]);
        assert.deepEqual({ ...event.after, slabs: prior.slabs, settings: prior.settings }, event.before, 'these two are the whole difference');
        assert.deepEqual([event.action, event.reason, event.source_ref], ['update', 'October plan', 'PUT /api/targets/incentive']);

        /* What the save answers with (GET's shape): the two parts beside the lists, the settings and slab rows as they always were. */
        assert.deepEqual([reply.body.slabBasis, reply.body.kittyBill], [{ diamond: 'showroom_share', antique: 'own_target' }, rule]);
        assert.deepEqual(Object.keys(reply.body.settings), Object.keys(PRIOR_INCENTIVE.settings), 'kitty_bill never appears inside settings');
        assert.deepEqual(reply.body.slabs, { diamond: [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }] });
        /* The basis and the rule are written, not only read. */
        const slabInsert = db.calls.find((c) => /INSERT INTO targets\.incentive_slabs/.test(c.sql));
        assert.deepEqual(slabInsert.params, [42, 'diamond', 1, 0, 0.25, 'pct', 'showroom_share']);
        const settingsInsert = db.calls.find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql));
        assert.deepEqual(JSON.parse(settingsInsert.params[7]), { ...rule, base: 'final_price_with_tax' });
    } finally { db.restore(); }
});

/* Owner 10-Oct-2026: "Bill value from" is one key inside the stored rule
   (`base`: the bill's MRP with tax or its final sale price with tax). The
   rule is audited whole, so a save that changes that key and nothing else is
   an edit on the month's history like any other change of the rule. */
test('a save that changes only the bill rule\'s "Bill value from" is recorded with both states: from a rule saved before the option to MRP, and from MRP back to the final sale price', async () => {
    const rule = {
        enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
        mix: { gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
            'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' },
        others_as: 'ignore',
    };
    const slab = { head_slug: 'kitty', tier: 1, threshold_pct: '0.00000000', rate: '3.00000000', rate_type: 'pct', basis: 'own_target', note: null };
    for (const [label, storedRule, base] of [
        ['a rule saved before the option, moved to MRP', rule, 'mrp_with_tax'],
        ['from MRP back to the final sale price', { ...rule, base: 'mrp_with_tax' }, 'final_price_with_tax'],
    ]) {
        const sent = { ...rule, base };
        const prior = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: storedRule } };
        const saved = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: sent } };
        const db = stubDb((sql) => {
            if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
            if (/INSERT INTO audit\.entity_change_events/.test(sql)) return { rows: [{ id: '1' }] };
            const state = /FOR UPDATE/.test(sql) ? prior : saved;
            if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: state.slabs };
            if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [state.settings] };
            return undefined;
        });
        try {
            const reply = await call(saveIncentive, { body: { month: '2001-03', reason: 'Bill value from', config: {
                settings: PRIOR_INCENTIVE.settings, slabs: { kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
                slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill: sent,
            } } });
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            const inserts = auditInserts(db.calls);
            assert.equal(inserts.length, 1, `${label}: the base alone is an edit`);
            const event = auditRow(inserts[0]);
            assert.deepEqual([event.before.settings.kitty_bill, event.after.settings.kitty_bill], [storedRule, sent], label);
            assert.deepEqual(['base' in event.before.settings.kitty_bill, event.after.settings.kitty_bill.base], ['base' in storedRule, base], label);
            assert.deepEqual({ ...event.after, settings: prior.settings }, event.before, `${label}: the rule is the whole difference`);
            assert.deepEqual([event.entity_type, event.action, event.reason, event.source_ref], ['incentive_config', 'update', 'Bill value from', 'PUT /api/targets/incentive'], label);
            /* The rule is written with its base, and the save answers with it. */
            const settingsInsert = db.calls.find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql));
            assert.deepEqual(JSON.parse(settingsInsert.params[7]), sent, label);
            assert.deepEqual(reply.body.kittyBill, sent, label);
        } finally { db.restore(); }
    }

    /* A page loaded before the release sends the rule without a base. On a month whose rule is on MRP it is
       refused before anything is written, so nothing is recorded either. */
    const onMrp = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: { ...rule, base: 'mrp_with_tax' } } };
    const db = stubDb((sql) => {
        if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
        if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: onMrp.slabs };
        if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [onMrp.settings] };
        return undefined;
    });
    try {
        const reply = await call(saveIncentive, { body: { month: '2001-03', config: {
            settings: PRIOR_INCENTIVE.settings, slabs: { kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
            slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill: rule,
        } } });
        assert.deepEqual([reply.status, reply.body], [422, { message: 'Load the saved configuration before saving.', code: 'CONFIG_NOT_LOADED' }]);
        assert.equal(auditInserts(db.calls).length, 0);
        assert.deepEqual(db.calls.filter((c) => /^\s*(DELETE|INSERT|UPDATE)\b/.test(c.sql)), []);
        assert.ok(db.calls.some((c) => c.sql === 'ROLLBACK'));
        assert.equal(db.calls.some((c) => c.sql === 'COMMIT'), false);
    } finally { db.restore(); }
});

/* Owner 10-Oct-2026 midday: the rule is redefined, a bill qualifying when its
   invoice amount is a set multiple of the SLS amount paid on it. A rule on
   that method names it inside the stored rule (`method: 'sls_upsell'`, with
   `min_multiple` in place of the share and the base). The rule is audited
   whole, so moving a month off the discount share is an edit on its history
   with the old rule and the new one side by side, and so is a change of the
   multiple alone. */
test('a save that moves the bill rule to upsell, or changes only its minimum multiple, is recorded with both rules whole; a rule sent without a method on a month that is by upsell is refused before anything is written, so nothing is recorded', async () => {
    const mix = { gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
        'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' };
    /* As October 2026 was saved on the morning of 10-Oct-2026, and as a rule was stored before the base option existed. */
    const onMrp = { enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix, others_as: 'ignore', base: 'mrp_with_tax' };
    const { base: _base, ...beforeBase } = onMrp;
    const byUpsell = (min_multiple) => ({ enabled: true, method: 'sls_upsell', min_multiple, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix, others_as: 'ignore' });
    const slab = { head_slug: 'kitty', tier: 1, threshold_pct: '0.00000000', rate: '3.00000000', rate_type: 'pct', basis: 'own_target', note: null };
    const config = (kittyBill) => ({
        settings: PRIOR_INCENTIVE.settings, slabs: { kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
        slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill,
    });
    for (const [label, storedRule, sent] of [
        ['from the discount share on MRP', onMrp, byUpsell(2)],
        ['from a rule saved before the base option', beforeBase, byUpsell(2)],
        ['the multiple alone, 2 to 3', byUpsell(2), byUpsell(3)],
    ]) {
        const prior = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: storedRule } };
        const saved = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: sent } };
        const db = stubDb((sql) => {
            if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
            if (/INSERT INTO audit\.entity_change_events/.test(sql)) return { rows: [{ id: '1' }] };
            const state = /FOR UPDATE/.test(sql) ? prior : saved;
            if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: state.slabs };
            if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [state.settings] };
            return undefined;
        });
        try {
            const reply = await call(saveIncentive, { body: { month: '2001-03', reason: 'Kitty on bill by upsell', config: config(sent) } });
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            const inserts = auditInserts(db.calls);
            assert.equal(inserts.length, 1, `${label}: the rule alone is an edit`);
            const event = auditRow(inserts[0]);
            assert.deepEqual([event.before.settings.kitty_bill, event.after.settings.kitty_bill], [storedRule, sent], `${label}: the old rule whole, and the new one whole`);
            for (const key of ['min_share_pct', 'base']) assert.equal(key in event.after.settings.kitty_bill, false, `${label}: no ${key} is left on the rule by upsell`);
            assert.deepEqual({ ...event.after, settings: prior.settings }, event.before, `${label}: the rule is the whole difference`);
            assert.deepEqual([event.entity_type, event.action, event.reason, event.source_ref], ['incentive_config', 'update', 'Kitty on bill by upsell', 'PUT /api/targets/incentive'], label);
            /* The rule is written as it was sent, and the save answers with it. */
            const settingsInsert = db.calls.find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql));
            assert.deepEqual(JSON.parse(settingsInsert.params[7]), sent, label);
            assert.deepEqual(Object.keys(JSON.parse(settingsInsert.params[7])), ['enabled', 'method', 'min_multiple', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'], label);
            assert.deepEqual(reply.body.kittyBill, sent, label);
        } finally { db.restore(); }
    }

    /* A page loaded before the release sends the rule without a method, with its base or without. On a month whose
       rule is by upsell it is refused before anything is written, so nothing is recorded either. */
    for (const old of [onMrp, beforeBase]) {
        const current = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: byUpsell(2) } };
        const db = stubDb((sql) => {
            if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
            if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: current.slabs };
            if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [current.settings] };
            return undefined;
        });
        try {
            const reply = await call(saveIncentive, { body: { month: '2001-03', config: config(old) } });
            assert.deepEqual([reply.status, reply.body], [422, { message: 'Load the saved configuration before saving.', code: 'CONFIG_NOT_LOADED' }]);
            assert.equal(auditInserts(db.calls).length, 0);
            assert.deepEqual(db.calls.filter((c) => /^\s*(DELETE|INSERT|UPDATE)\b/.test(c.sql)), []);
            assert.ok(db.calls.some((c) => c.sql === 'ROLLBACK'));
            assert.equal(db.calls.some((c) => c.sql === 'COMMIT'), false);
        } finally { db.restore(); }
    }
});

/* Owner 10-Oct-2026 afternoon: the rule is said in the owner's own formula,
   upsell % = (invoice amount − SLS amount) ÷ invoice amount, and is stored as
   that (`method: 'sls_upsell'` with `min_upsell_pct`, and no multiple). A rule
   the midday release saved keeps its multiple until a Super admin saves the
   rule again. The rule is audited whole, so storing a month's multiple as an
   upsell % is an edit on its history with the old rule and the new one side
   by side, although at 50% against a multiple of 2 not a bill is paid
   differently; and so is a change of the % alone. */
test('a save that stores the bill rule as an upsell %, or changes only its minimum upsell %, is recorded with both rules whole; a rule by multiple sent on a month that is by upsell % is refused before anything is written, so nothing is recorded', async () => {
    const mix = { gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
        'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' };
    const onMrp = { enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix, others_as: 'ignore', base: 'mrp_with_tax' };
    /* As the midday release stored a rule, and as this one does. */
    const byMultiple = (min_multiple) => ({ enabled: true, method: 'sls_upsell', min_multiple, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix, others_as: 'ignore' });
    const byPct = (min_upsell_pct) => ({ enabled: true, method: 'sls_upsell', min_upsell_pct, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100, mix, others_as: 'ignore' });
    const slab = { head_slug: 'kitty', tier: 1, threshold_pct: '0.00000000', rate: '3.00000000', rate_type: 'pct', basis: 'own_target', note: null };
    const config = (kittyBill) => ({
        settings: PRIOR_INCENTIVE.settings, slabs: { kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
        slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill,
    });
    for (const [label, storedRule, sent] of [
        ['from a multiple of 2 to 50%, which pay the same bills', byMultiple(2), byPct(50)],
        ['from a multiple of 3', byMultiple(3), byPct(66.67)],
        ['from the discount share on MRP', onMrp, byPct(50)],
        ['the % alone, 50 to 60', byPct(50), byPct(60)],
    ]) {
        const prior = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: storedRule } };
        const saved = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: sent } };
        const db = stubDb((sql) => {
            if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
            if (/INSERT INTO audit\.entity_change_events/.test(sql)) return { rows: [{ id: '1' }] };
            const state = /FOR UPDATE/.test(sql) ? prior : saved;
            if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: state.slabs };
            if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [state.settings] };
            return undefined;
        });
        try {
            const reply = await call(saveIncentive, { body: { month: '2001-03', reason: 'Kitty on bill by upsell %', config: config(sent) } });
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            const inserts = auditInserts(db.calls);
            assert.equal(inserts.length, 1, `${label}: the rule alone is an edit`);
            const event = auditRow(inserts[0]);
            assert.deepEqual([event.before.settings.kitty_bill, event.after.settings.kitty_bill], [storedRule, sent], `${label}: the old rule whole, and the new one whole`);
            for (const key of ['min_multiple', 'min_share_pct', 'base']) assert.equal(key in event.after.settings.kitty_bill, false, `${label}: no ${key} is left on the rule by upsell %`);
            assert.deepEqual({ ...event.after, settings: prior.settings }, event.before, `${label}: the rule is the whole difference`);
            assert.deepEqual([event.entity_type, event.action, event.reason, event.source_ref], ['incentive_config', 'update', 'Kitty on bill by upsell %', 'PUT /api/targets/incentive'], label);
            /* The rule is written as it was sent, and the save answers with it. */
            const settingsInsert = db.calls.find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql));
            assert.deepEqual(JSON.parse(settingsInsert.params[7]), sent, label);
            assert.deepEqual(Object.keys(JSON.parse(settingsInsert.params[7])), ['enabled', 'method', 'min_upsell_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'], label);
            assert.deepEqual(reply.body.kittyBill, sent, label);
        } finally { db.restore(); }
    }

    /* A page loaded before the release sends the rule by multiple, or with no method at all. On a month whose rule is
       by upsell % it is refused before anything is written, so nothing is recorded either. */
    for (const old of [byMultiple(2), byMultiple(3), onMrp]) {
        const current = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_bill: byPct(50) } };
        const db = stubDb((sql) => {
            if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
            if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: current.slabs };
            if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [current.settings] };
            return undefined;
        });
        try {
            const reply = await call(saveIncentive, { body: { month: '2001-03', config: config(old) } });
            assert.deepEqual([reply.status, reply.body], [422, { message: 'Load the saved configuration before saving.', code: 'CONFIG_NOT_LOADED' }]);
            assert.equal(auditInserts(db.calls).length, 0);
            assert.deepEqual(db.calls.filter((c) => /^\s*(DELETE|INSERT|UPDATE)\b/.test(c.sql)), []);
            assert.ok(db.calls.some((c) => c.sql === 'ROLLBACK'));
            assert.equal(db.calls.some((c) => c.sql === 'COMMIT'), false);
        } finally { db.restore(); }
    }
});

/* Owner 16-Oct-2026: the third "Negative cut basis", "Carry to next cycle,
   cut on last" ('carry_next_period'), moves pay like the other two, so a save that
   changes only that is an edit on the month's history, with both values as
   stored. */
test('a save that changes only the Negative cut basis to "Carry to next cycle, cut on last" writes it as sent and is recorded with both values as stored', async () => {
    const slab = { head_slug: 'kitty', tier: 1, threshold_pct: '0.00000000', rate: '3.00000000', rate_type: 'pct', basis: 'own_target', note: null };
    const prior = { slabs: [slab], settings: { ...PRIOR_INCENTIVE.settings, kitty_periods_count: 3, kitty_bill: null } };
    const saved = { slabs: [slab], settings: { ...prior.settings, kitty_negative_basis: 'carry_next_period' } };
    const db = stubDb((sql) => {
        if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 42, status: 'draft', period_month: '2001-03-01' }] };
        if (/INSERT INTO audit\.entity_change_events/.test(sql)) return { rows: [{ id: '1' }] };
        const state = /FOR UPDATE/.test(sql) ? prior : saved;
        if (/FROM targets\.incentive_slabs/.test(sql)) return { rows: state.slabs };
        if (/FROM targets\.incentive_settings/.test(sql)) return { rows: [state.settings] };
        return undefined;
    });
    try {
        const { kitty_bill: _rule, ...settings } = saved.settings;
        const reply = await call(saveIncentive, { body: { month: '2001-03', reason: 'Carry, cut on last', config: {
            settings, slabs: { kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
            slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill: null,
        } } });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        const settingsInsert = db.calls.find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql));
        assert.equal(settingsInsert.params[6], 'carry_next_period', 'written as sent');
        const inserts = auditInserts(db.calls);
        assert.equal(inserts.length, 1, 'nothing else changed, and it is still an edit');
        const event = auditRow(inserts[0]);
        assert.deepEqual([event.before.settings.kitty_negative_basis, event.after.settings.kitty_negative_basis], ['fixed_pct', 'carry_next_period']);
        assert.deepEqual({ ...event.after, settings: prior.settings }, event.before, 'the basis is the whole difference');
        assert.equal(reply.body.settings.kitty_negative_basis, 'carry_next_period', 'the save answers with the stored value');
    } finally { db.restore(); }
});

test('clearRso with a reason deletes inside one transaction and keeps the deleted rows as the before-state', async () => {
    const deletedSalary = [{ rso_key: 'E:102', branch_id: 7, rso_name: 'B', emp_code: '102', salary: '18000.00' },
        { rso_key: 'E:101', branch_id: 7, rso_name: 'A', emp_code: '101', salary: '20000.00' }];
    const deletedTargets = [{ rso_key: 'E:101', head_slug: 'sale', method: 'salary_multiple', multiple: '6.0000', param: null, resolved_value: '120000.00', note: null }];
    const db = stubDb((sql) => {
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 9, status: 'draft' }] };
        if (/DELETE FROM targets\.rso_targets/.test(sql)) return { rows: deletedTargets, rowCount: 1 };
        if (/DELETE FROM targets\.rso_salary/.test(sql)) return { rows: deletedSalary, rowCount: 2 };
        return undefined;
    });
    try {
        const reply = await call(clearRso, { body: { month: '2001-09', reason: 'Imported into the wrong month' } });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(reply.body, { cleared: 2 });
        const [insert] = auditInserts(db.calls);
        const event = auditRow(insert);
        assert.deepEqual([event.entity_type, event.entity_id, event.action, event.reason, event.source_ref, event.after],
            ['target_scheme', 9, 'delete', 'Imported into the wrong month', 'POST /api/targets/rso/clear', null]);
        assert.deepEqual(event.before, {
            period_month: '2001-09', part: 'rso_targets',
            rso_salary: [deletedSalary[1], deletedSalary[0]],
            rso_targets: deletedTargets,
        });
        assert.equal(insert.via, 'client', 'the event is written by the transaction that deleted');
        assert.ok(db.calls.every((c) => !/DELETE/.test(c.sql) || c.via === 'client'));
    } finally { db.restore(); }
});

test('clearStore with nothing to delete writes no event', async () => {
    const db = stubDb((sql) => {
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 9, status: 'draft' }] };
        return undefined;
    });
    try {
        const reply = await call(clearStore, { body: { month: '2001-09', reason: 'Start the month again' } });
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body, { cleared: 0 });
        assert.equal(auditInserts(db.calls).length, 0);
    } finally { db.restore(); }
});

test('showroom, RSO, staff incentive and scoring saves each write one event from their locked before-state', async () => {
    const storeBefore = [{ branch_id: 7, head_slug: 'sale', tier: 1, method: 'absolute', param: '100.0000', resolved_value: '100.00', note: null }];
    const storeAfter = [{ ...storeBefore[0], param: '250.0000', resolved_value: '250.00' }];
    const staffBefore = [{ head_slug: 'sale', tier: 1, threshold_pct: '80.00000000', rate: '2000.00000000', rate_type: 'flat' }];
    let staffDeleted = false;
    const db = stubDb((sql) => {
        if (/CREATE TABLE|ALTER TABLE|DO \$/.test(sql)) return { rows: [] };
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 5, status: 'draft' }] };
        if (/FROM hr\.employees|FROM core\.branches|FROM core\.v_active_branches/.test(sql)) return { rows: [] };
        const locked = /FOR UPDATE/.test(sql);
        if (/FROM targets\.store_targets\s+WHERE scheme_id = \$1 AND branch_id = ANY/.test(sql)) return { rows: locked ? storeBefore : storeAfter };
        if (/FROM targets\.rso_salary\s+WHERE scheme_id = \$1 AND rso_key = ANY/.test(sql)) {
            return { rows: locked ? [] : [{ rso_key: 'E:101', branch_id: 7, rso_name: 'A', emp_code: '101', salary: '20000.00' }] };
        }
        if (/DELETE FROM targets\.incentive_slabs/.test(sql) && /staff_class=\$2/.test(sql)) staffDeleted = true;
        if (/FROM targets\.incentive_slabs/.test(sql) && /staff_class=\$2/.test(sql)) return { rows: locked && !staffDeleted ? staffBefore : [] };
        if (/FROM targets\.score_cards/.test(sql)) return { rows: locked ? [{ param_key: 'store_target', label: 'Store Target', section: 1, measure: 'percent', source: 'auto', source_key: 'store_sale', target_value: '90.00000000', target_method: 'pct', weightage: '40.00000000', is_active: true }] : [] };
        return undefined;
    });
    try {
        const store = await call(saveStore, { body: { month: '2001-05', rows: [{ branch_id: 7, head_slug: 'sale', param: 250 }] } });
        assert.equal(store.status, 200, JSON.stringify(store.body));
        const rso = await call(saveRso, { body: { month: '2001-05', rows: [{ emp_code: '101', rso_name: 'A', branch_id: 7, salary: 20000, heads: [] }] } });
        assert.equal(rso.status, 200, JSON.stringify(rso.body));
        const staff = await call(saveStaffIncentive, { body: { month: '2001-05', staff_class: 'store_manager',
            config: { staff_class: 'store_manager', slabs: { sale: [], diamond: [], antique: [], kitty: [] } } } });
        assert.equal(staff.status, 200, JSON.stringify(staff.body));
        const scoring = await call(saveScoring, { body: { month: '2001-05', staff_class: 'rso',
            config: { staff_class: 'rso', params: [], slabs: [], showroom_off: [], manual: {} } } });
        assert.equal(scoring.status, 200, JSON.stringify(scoring.body));

        const eventsWritten = auditInserts(db.calls).map(auditRow);
        assert.deepEqual(eventsWritten.map((e) => [e.entity_type, e.entity_id, e.source_ref]), [
            ['target_scheme', 5, 'PUT /api/targets/store'],
            ['target_scheme', 5, 'PUT /api/targets/rso'],
            ['incentive_config', 5, 'PUT /api/targets/staff-incentive'],
            ['scoring_config', 5, 'PUT /api/targets/scoring'],
        ]);
        assert.deepEqual(eventsWritten[0].before, { period_month: '2001-05', part: 'store_targets', branch_ids: [7], store_targets: storeBefore });
        assert.deepEqual(eventsWritten[0].after.store_targets, storeAfter);
        assert.deepEqual(eventsWritten[1].before, { period_month: '2001-05', part: 'rso_targets', rso_keys: ['E:101'], rso_salary: [], rso_targets: [] });
        assert.equal(eventsWritten[1].after.rso_salary[0].salary, '20000.00');
        assert.deepEqual(eventsWritten[2].before, { period_month: '2001-05', staff_class: 'store_manager', slabs: staffBefore, gates: [], gates_configured: false });
        assert.deepEqual(eventsWritten[2].after, { period_month: '2001-05', staff_class: 'store_manager', slabs: [], gates: [], gates_configured: false });
        assert.equal(eventsWritten[3].before.params[0].param_key, 'store_target');
        assert.deepEqual(eventsWritten[3].after, { period_month: '2001-05', staff_class: 'rso', params: [], slabs: [], showroom_off: [], manual: [] });
    } finally { db.restore(); }
});

/* A month's saved plan, as far as Finalize asks: one list row of its own (owner 9-Oct-2026, see the refusals below). */
const SAVED_PLAN_SLAB = Object.freeze({ head_slug: 'kitty', tier: 1, threshold_pct: '0.00000000', rate: '3.00000000', rate_type: 'pct', basis: 'own_target' });
const RSO_SLAB_READ = /FROM targets\.incentive_slabs WHERE scheme_id=\$1 AND staff_class='rso'/;

test('finalizing the RSO payout keeps the replaced snapshot (run stamp and rows) as the before-state', async () => {
    const priorRun = { finalized_at: '2001-08-31T12:00:00.000Z', finalized_by: 'owner@example.invalid', grand_total: '1500.00' };
    const priorPayouts = [{ rso_key: 'E:101', emp_code: '101', rso_name: 'A', branch_id: 7, branch_code: 'TST', total: '1500.00', breakdown: { v: 2, heads: {} } }];
    const db = stubDb((sql) => {
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 77, status: 'locked' }] };
        if (RSO_SLAB_READ.test(sql)) return { rows: [SAVED_PLAN_SLAB] };   // the month's own plan is saved, so it may be finalized
        const locked = /FOR UPDATE/.test(sql);
        if (/SELECT finalized_at, finalized_by, grand_total FROM targets\.incentive_settings/.test(sql)) {
            return { rows: [locked ? priorRun : { finalized_at: '2001-09-01T09:00:00.000Z', finalized_by: 'owner@example.invalid', grand_total: '0.00' }] };
        }
        if (/FROM targets\.incentive_payouts/.test(sql) && /SELECT/.test(sql)) return { rows: locked ? priorPayouts : [] };
        return undefined;
    });
    try {
        const { finalizeIncentive } = await import('../src/controllers/targets.controller.js');
        const reply = await quietly(() => call(finalizeIncentive, { body: { month: '2001-08', reason: 'Re-run after the Kitty cut-off fix' } }));
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        const [event] = auditInserts(db.calls).map(auditRow);
        assert.deepEqual([event.entity_type, event.entity_id, event.action, event.reason, event.source_ref],
            ['incentive_config', 77, 'finalize', 'Re-run after the Kitty cut-off fix', 'POST /api/targets/incentive-finalize']);
        assert.deepEqual(event.before, { period_month: '2001-08', part: 'rso_payout_snapshot', run: priorRun, payouts: priorPayouts });
        assert.deepEqual(event.after.payouts, []);
        assert.equal(event.after.run.grand_total, '0.00');
        const tx = db.calls.filter((c) => c.via === 'client').map((c) => c.sql);
        assert.ok(tx.findIndex((sql) => /FOR UPDATE/.test(sql)) < tx.findIndex((sql) => /DELETE FROM targets\.incentive_payouts/.test(sql)),
            'the replaced snapshot is read, locked, before it is deleted');
        assert.equal(tx.at(-1), 'COMMIT');
    } finally { db.restore(); }
});

/* Owner 9-Oct-2026 ("Dono kar do"): until a month's own plan is saved on Set
   RSO Incentive it is worked out on last month's plan (or the template), and
   that must never be frozen as the month-end payout. A month's plan is its
   list rows: a settings row alone (the RSO targets import writes one, and the
   old Finalize inserted a bare one) is not a plan. The refusal comes first:
   nothing is computed, no month row is created and nothing is written. */
test('finalizing the RSO payout is refused (409) while the month\'s own plan is not saved - a first Finalize and a Re-finalize - before anything is computed or written; a staff class of that month still finalizes', async () => {
    const SETTINGS_ROW = { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: '0.00000000', kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct', kitty_bill: null };
    const NOT_SAVED = 'Save this month\'s plan on Set RSO Incentive before finalizing. It is still worked out on';
    /* August 2001 is scheme 77 and July scheme 76; each is null (no month row), or what it has stored. */
    const planDb = ({ august, july }) => stubDb((sql, params) => {
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) {
            if (params[0] === '2001-08-01') return { rows: august ? [{ id: 77, status: 'locked' }] : [] };
            return { rows: july && params[0] === '2001-07-01' ? [{ id: 76, status: 'locked' }] : [] };
        }
        const stored = (params[0] === 77 ? august : params[0] === 76 ? july : null) || {};
        if (RSO_SLAB_READ.test(sql)) return { rows: stored.slabs || [] };
        if (/SELECT kitty_basis[\s\S]*FROM targets\.incentive_settings/.test(sql)) return { rows: stored.settings ? [SETTINGS_ROW] : [] };
        return undefined;
    });
    for (const [label, state, plan] of [
        ['only the settings row the RSO targets import writes; July\'s plan is saved', { august: { settings: true }, july: { slabs: [SAVED_PLAN_SLAB], settings: true } }, 'last month\'s plan'],
        ['nothing stored for August; July\'s plan is saved', { august: {}, july: { slabs: [SAVED_PLAN_SLAB], settings: true } }, 'last month\'s plan'],
        ['finalized before on a bare settings row, a Re-finalize; no plan in July either', { august: { settings: true }, july: { settings: true } }, 'the built-in template'],
        ['no month row at all', { august: null, july: null }, 'the built-in template'],
    ]) {
        const db = planDb(state);
        try {
            const { finalizeIncentive } = await import('../src/controllers/targets.controller.js');
            const reply = await quietly(() => call(finalizeIncentive, { body: { month: '2001-08', reason: 'Month end' } }));
            assert.deepEqual([reply.status, reply.body], [409, { message: `${NOT_SAVED} ${plan}.`, code: 'INCENTIVE_PLAN_NOT_SAVED' }], label);
            /* The memoised table DDL may run here first; it is not part of a Finalize. */
            const sent = db.calls.filter((c) => !/CREATE TABLE IF NOT EXISTS/.test(c.sql));
            assert.deepEqual(sent.filter((c) => c.via !== 'pool'), [], `${label}: no transaction is opened`);
            assert.deepEqual(sent.filter((c) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(c.sql)), [], `${label}: nothing is written, not the month row and not a settings row`);
            assert.ok(sent.every((c) => /FROM targets\.(schemes WHERE period_month|incentive_(slabs|tag_bonuses|gates|settings|special_tags) WHERE scheme_id)/.test(c.sql)),
                `${label}: only the plan is read, nothing is computed`);
            assert.equal(auditInserts(db.calls).length, 0, label);
        } finally { db.restore(); }
    }
    /* The rule is the RSO payout's alone: a staff class of the same month, with no RSO plan saved, still finalizes. */
    const db = planDb({ august: { settings: true }, july: null });
    try {
        const { finalizeIncentive } = await import('../src/controllers/targets.controller.js');
        const reply = await quietly(() => call(finalizeIncentive, { body: { month: '2001-08', staff_class: 'store_manager', reason: 'Month end' } }));
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.equal(auditInserts(db.calls).length, 1);
    } finally { db.restore(); }
});

test('finalizing the RSO payout never saves a payout worked out on a plan that is not the month\'s own: a plan emptied between the check and the computation is refused too, with nothing written', async () => {
    /* The plan is there when Finalize checks it, and gone (a save with every list
       emptied) by the time the payout reads it: that payout is worked out on the template. */
    let planReads = 0;
    const db = stubDb((sql) => {
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 77, status: 'locked' }] };
        if (RSO_SLAB_READ.test(sql)) return { rows: (planReads += 1) === 1 ? [SAVED_PLAN_SLAB] : [] };
        return undefined;
    });
    try {
        const { finalizeIncentive } = await import('../src/controllers/targets.controller.js');
        const reply = await quietly(() => call(finalizeIncentive, { body: { month: '2001-08', reason: 'Month end' } }));
        assert.deepEqual([reply.status, reply.body], [409, { code: 'INCENTIVE_PLAN_NOT_SAVED',
            message: 'Save this month\'s plan on Set RSO Incentive before finalizing. It is still worked out on the built-in template.' }]);
        assert.ok(planReads > 1, 'the payout was worked out, on the plan as it then stood');
        assert.deepEqual(db.calls.filter((c) => c.via !== 'pool'), [], 'no transaction is opened');
        assert.deepEqual(db.calls.filter((c) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(c.sql)), [], 'nothing is written');
    } finally { db.restore(); }
});

test('lock may carry a reason; unlock with one records the lock state before and after', async () => {
    let status = 'draft';
    const db = stubDb((sql, params) => {
        if (/SELECT id FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 3 }] };
        if (/FROM targets\.schemes WHERE id = \$1/.test(sql)) {
            return { rows: [{ id: 3, period_month: '2001-10', title: null, status, copied_from: null, locked_at: status === 'locked' ? '2001-10-31T10:00:00.000Z' : null, locked_by: status === 'locked' ? 'Synthetic owner' : null }] };
        }
        if (/UPDATE targets\.schemes/.test(sql)) { status = params[1]; return { rows: [{ id: 3, status }] }; }
        return undefined;
    });
    try {
        assert.equal((await call(lock, { body: { month: '2001-10' } })).status, 200);
        assert.equal((await call(unlock, { body: { month: '2001-10', reason: 'Salary correction for October' } })).status, 200);
        const written = auditInserts(db.calls).map(auditRow);
        assert.deepEqual(written.map((e) => [e.source_ref, e.action, e.before.status, e.after.status, e.reason]), [
            ['POST /api/targets/lock', 'lock', 'draft', 'locked', null],
            ['POST /api/targets/unlock', 'unlock', 'locked', 'draft', 'Salary correction for October'],
        ]);
        assert.ok(db.calls.some((c) => /SELECT id FROM targets\.schemes WHERE period_month = \$1 FOR UPDATE/.test(c.sql)), 'the scheme row is locked first');

        // U167: a command is always recorded. Locking twice leaves the audited state as it was, and still writes a 'lock' event
        // (an 'update' that changes nothing is skipped as a form save that was not an edit).
        assert.equal((await call(lock, { body: { month: '2001-10' } })).status, 200);
        assert.equal((await call(lock, { body: { month: '2001-10', reason: 'Checked twice' } })).status, 200);
        const again = auditInserts(db.calls).map(auditRow).slice(2);
        assert.deepEqual(again.map((e) => [e.action, e.before.status, e.after.status, e.reason]),
            [['lock', 'draft', 'locked', null], ['lock', 'locked', 'locked', 'Checked twice']]);
        assert.deepEqual(again[1].before, again[1].after, 'nothing moved, yet the command is on record');
    } finally { db.restore(); }
});

test('finalizing a staff class payout is recorded as finalize on the incentive_config of the month (U167)', async () => {
    const priorRun = { finalized_at: '2001-08-31T12:00:00.000Z', finalized_by: 'owner@example.invalid', grand_total: '900.00' };
    const db = stubDb((sql) => {
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 78, status: 'locked' }] };
        if (/SELECT finalized_at, finalized_by, grand_total FROM targets\.staff_payout_runs/.test(sql)) {
            return { rows: [/FOR UPDATE/.test(sql) ? priorRun : { ...priorRun, finalized_at: '2001-09-01T09:00:00.000Z', grand_total: '0.00' }] };
        }
        return undefined;
    });
    try {
        const { finalizeIncentive } = await import('../src/controllers/targets.controller.js');
        const reply = await quietly(() => call(finalizeIncentive, { body: { month: '2001-08', staff_class: 'store_manager', reason: 'Store manager payout run' } }));
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        const written = auditInserts(db.calls).map(auditRow);
        assert.equal(written.length, 1);
        assert.deepEqual([written[0].entity_type, written[0].entity_id, written[0].action, written[0].reason, written[0].source_ref],
            ['incentive_config', 78, 'finalize', 'Store manager payout run', 'POST /api/targets/incentive-finalize']);
        assert.deepEqual([written[0].before.part, written[0].before.staff_class, written[0].before.run], ['staff_payout_snapshot', 'store_manager', priorRun]);
        assert.equal(written[0].after.run.grand_total, '0.00');
        assert.equal(db.calls.filter((c) => c.via === 'client').at(-1).sql, 'COMMIT');
    } finally { db.restore(); }
});

/* ─── Undo finalize (owner 16-Oct-2026) ──────────────────────────────────
   "Super Admin ko Right chaiye ki incentive finalize hone ke baad wo unko
   undo kr paye": a Super admin removes one class's snapshot of one month,
   with a reason, recorded as 'unfinalize' with the removed snapshot as the
   before-state. The route guard is in targetsAuthorization.test.js. */
const OWNER = Object.freeze({ sub: 1, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic owner' });
const DESK_ADMIN = Object.freeze({ sub: 2, account_type: 'admin', role: 'admin', full_name: 'Synthetic admin' });
const UNDO_REF = 'POST /api/targets/incentive-unfinalize';
const SM_RUN = Object.freeze({ finalized_at: '2001-08-31T12:00:00.000Z', finalized_by: 'admin@example.invalid', grand_total: '900.00' });
const SM_PAYOUTS = Object.freeze([
    { subject_key: 'B:7', emp_code: '901', name: 'Synthetic manager', branch_id: 7, branch_code: 'TST', total: '600.00', breakdown: { v: 2, heads: { sale: { total: 600 } } } },
    { subject_key: 'B:8', emp_code: '902', name: 'Synthetic manager two', branch_id: 8, branch_code: 'OLD', total: '300.00', breakdown: { v: 2, heads: {} } },
]);
/** The month's own RSO plan: one Kitty slab row, by default. */
const RSO_PLAN = Object.freeze({ incentive_slabs: [{ head_slug: 'kitty', tier: 1, threshold_pct: '0', rate: '3', rate_type: 'pct', basis: 'own_target' }] });
/** The snapshot tables as a finalized month holds them until the DELETE, then empty; scheme 78 is August 2001. */
const finalizedMonthDb = ({ staffRun = SM_RUN, staffPayouts = SM_PAYOUTS, rsoRun = null, rsoPayouts = [], rsoPlan = RSO_PLAN, scheme = { id: 78, status: 'locked' }, auditFailure = null } = {}) => {
    let removed = false;
    const db = stubDb((sql) => {
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: scheme ? [scheme] : [] };
        const planList = /FROM targets\.(incentive_slabs|incentive_tag_bonuses|incentive_gates|incentive_special_tags) /.exec(sql);
        if (planList) return { rows: rsoPlan[planList[1]] || [] };
        if (/^DELETE FROM targets\.(staff_payouts|staff_payout_runs|incentive_payouts)/.test(sql) || /^UPDATE targets\.incentive_settings SET finalized_at = NULL/.test(sql)) { removed = true; return { rows: [], rowCount: 1 }; }
        if (/INSERT INTO audit\.entity_change_events/.test(sql)) { if (auditFailure) throw auditFailure; return { rows: [{ id: '1' }] }; }
        if (/FROM targets\.staff_payout_runs/.test(sql)) return { rows: !removed && staffRun ? [staffRun] : [] };
        if (/FROM targets\.staff_payouts/.test(sql)) return { rows: removed ? [] : staffPayouts };
        if (/SELECT finalized_at, finalized_by, grand_total FROM targets\.incentive_settings/.test(sql)) {
            return { rows: [!removed && rsoRun ? rsoRun : { finalized_at: null, finalized_by: null, grand_total: null }] };
        }
        if (/FROM targets\.incentive_payouts/.test(sql)) return { rows: removed ? [] : rsoPayouts };
        return undefined;
    });
    return db;
};
const undo = async (body, user = OWNER) => {
    const { unfinalizeIncentive } = await import('../src/controllers/targets.controller.js');
    return quietly(() => call(unfinalizeIncentive, { user, body }));
};
/** What the transaction sent, in order. */
const txOf = (db) => db.calls.filter((c) => c.via === 'client');
/** Every statement but the memoised table DDL, which may run first and is not part of an undo. */
const sentOf = (db) => db.calls.filter((c) => !/CREATE TABLE IF NOT EXISTS/.test(c.sql));

test('undo finalize: a Super admin only, a named month, a known class and a reason of 3-500 characters, every one checked before any database call', async () => {
    const calls = await withoutDatabase(async () => {
        for (const staff_class of [undefined, 'rso', 'store_manager', 'floor_manager', 'other_staff']) {
            const admin = await undo({ month: '2001-08', staff_class, reason: 'Finalized by mistake' }, DESK_ADMIN);
            assert.deepEqual([admin.status, admin.body], [403, { message: 'Only a Super admin can undo a finalize.', code: 'SUPER_ADMIN_ONLY' }], String(staff_class));
            for (const reason of [undefined, null, '', '   ', 'no', 42]) {
                const reply = await undo({ month: '2001-08', staff_class, reason });
                assert.deepEqual([reply.status, reply.body], [422, { message: 'Give a reason to undo this finalize (at least 3 characters).', code: 'REASON_REQUIRED' }],
                    `${staff_class} ${JSON.stringify(reason)}`);
            }
            const long = await undo({ month: '2001-08', staff_class, reason: 'x'.repeat(501) });
            assert.deepEqual([long.status, long.body.code], [422, 'REASON_TOO_LONG']);
        }
        for (const body of [{ reason: 'Finalized by mistake' }, { month: '', reason: 'Finalized by mistake' }, { month: '2001-13', reason: 'Finalized by mistake' },
            { month: '2001-08-15x', staff_class: 'store_manager', reason: 'Finalized by mistake' }]) {
            const reply = await undo(body);
            assert.deepEqual([reply.status, reply.body], [400, { message: 'Choose a valid month.', code: 'INVALID_MONTH' }], JSON.stringify(body));
        }
        /* A blank or unknown class is refused, never read as the RSO payout. */
        for (const staff_class of ['', 'manager', 'RSO', ['store_manager'], 7]) {
            const reply = await undo({ month: '2001-08', staff_class, reason: 'Finalized by mistake' });
            assert.deepEqual([reply.status, reply.body.message], [400, 'Invalid staff class.'], JSON.stringify(staff_class));
        }
        /* A role string alone is not an account: never recorded as anonymous. */
        const anonymous = await undo({ month: '2001-08', staff_class: 'store_manager', reason: 'Finalized by mistake' }, { role: 'super_admin' });
        assert.deepEqual([anonymous.status, anonymous.body.code], [401, 'ENTITY_ACTOR_REQUIRED']);
    });
    assert.equal(calls, 0);
});

test('undoing a Showroom Manager finalize removes that class\'s snapshot rows and run, under the lock its finalize takes, in one transaction, and records unfinalize with the whole snapshot before and nothing after', async () => {
    const db = finalizedMonthDb();
    try {
        const reply = await undo({ month: '2001-08', staff_class: 'store_manager', reason: 'Finalized by mistake, October SM' });
        assert.deepEqual([reply.status, reply.body], [200, { unfinalized: true, staff_class: 'store_manager', count: 2, grandTotal: 900 }]);
        const tx = txOf(db);
        const ORDER = [
            /^BEGIN$/,
            /^SELECT pg_advisory_xact_lock\(hashtext\(\$1\), \$2\)$/,
            /^SELECT finalized_at, finalized_by, grand_total FROM targets\.staff_payout_runs\s+WHERE scheme_id=\$1 AND staff_class=\$2 FOR UPDATE$/,
            /^SELECT subject_key, [\s\S]+ FROM targets\.staff_payouts\s+WHERE scheme_id=\$1 AND staff_class=\$2 ORDER BY subject_key FOR UPDATE$/,
            /^DELETE FROM targets\.staff_payouts WHERE scheme_id=\$1 AND staff_class=\$2$/,
            /^DELETE FROM targets\.staff_payout_runs WHERE scheme_id=\$1 AND staff_class=\$2$/,
            /^SELECT finalized_at, finalized_by, grand_total FROM targets\.staff_payout_runs\s+WHERE scheme_id=\$1 AND staff_class=\$2$/,
            /^SELECT subject_key, [\s\S]+ FROM targets\.staff_payouts\s+WHERE scheme_id=\$1 AND staff_class=\$2 ORDER BY subject_key$/,
            /^INSERT INTO audit\.entity_change_events/,
            /^COMMIT$/,
        ];
        assert.equal(tx.length, ORDER.length, tx.map((c) => c.sql).join('\n'));
        ORDER.forEach((pattern, index) => assert.match(tx[index].sql, pattern, `statement ${index}`));
        assert.deepEqual(tx[1].params, ['targets.staff_payout:store_manager', 78], 'the lock store_manager\'s finalize takes');
        for (const index of [2, 3, 4, 5, 6, 7]) assert.deepEqual(tx[index].params, [78, 'store_manager'], `statement ${index} is store_manager's of scheme 78 only`);
        assert.equal(sentOf(db).some((c) => /incentive_payouts|incentive_settings|incentive_slabs|UPDATE targets/.test(c.sql)), false,
            'the RSO snapshot, the plan and the month row are not touched');
        const [event, ...more] = auditInserts(db.calls).map(auditRow);
        assert.equal(more.length, 0, 'one event');
        assert.deepEqual([event.entity_type, event.entity_id, event.action, event.actor_type, event.actor_id, event.actor_role, event.reason, event.source_ref],
            ['incentive_config', 78, 'unfinalize', 'admin', 1, 'super_admin', 'Finalized by mistake, October SM', UNDO_REF]);
        assert.deepEqual(event.before, { period_month: '2001-08', part: 'staff_payout_snapshot', staff_class: 'store_manager', run: SM_RUN, payouts: SM_PAYOUTS },
            'the removed snapshot, every row with its breakdown, stays in Change history');
        assert.deepEqual(event.after, { period_month: '2001-08', part: 'staff_payout_snapshot', staff_class: 'store_manager', run: null, payouts: [] });
        assert.equal(db.calls.at(-1).sql, 'RELEASE');
        assert.equal(db.calls.at(-1).params[0], undefined, 'the connection goes back to the pool');
    } finally { db.restore(); }
});

test('undoing the RSO finalize clears the stamp and removes the snapshot rows but keeps the settings row, which holds the month\'s plan settings; no class and "rso" are the same undo', async () => {
    const RSO_RUN = { finalized_at: '2001-08-31T12:00:00.000Z', finalized_by: 'admin@example.invalid', grand_total: '1500.00' };
    const RSO_PAYOUTS = [{ rso_key: 'E:101', emp_code: '101', rso_name: 'A', branch_id: 7, branch_code: 'TST', total: '1500.00', breakdown: { v: 2, heads: {} } }];
    for (const staff_class of [undefined, 'rso']) {
        const db = finalizedMonthDb({ scheme: { id: 77, status: 'draft' }, rsoRun: RSO_RUN, rsoPayouts: RSO_PAYOUTS });
        try {
            const reply = await undo({ month: '2001-08', staff_class, reason: 'Finalized before the Kitty fix' });
            assert.deepEqual([reply.status, reply.body], [200, { unfinalized: true, staff_class: 'rso', count: 1, grandTotal: 1500 }]);
            const tx = txOf(db);
            assert.deepEqual(tx[1].params, ['targets.rso_payout', 77], 'the lock the RSO finalize takes');
            const writes = tx.filter((c) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(c.sql)).map((c) => [c.sql, c.params]);
            assert.deepEqual(writes.slice(0, 2), [
                ['DELETE FROM targets.incentive_payouts WHERE scheme_id=$1', [77]],
                ['UPDATE targets.incentive_settings SET finalized_at = NULL, finalized_by = NULL, grand_total = NULL WHERE scheme_id = $1', [77]],
            ]);
            assert.equal(writes.length, 3, 'and the audit event: the settings row is never deleted and nothing else is written');
            assert.equal(sentOf(db).some((c) => /staff_payout/.test(c.sql)), false, 'the staff snapshots are not read or touched');
            /* The plan is read (is it the month's own?) in the transaction, after the locked stamp and before the first DELETE, and only read. */
            const planReads = tx.map((c, index) => [c.sql, index]).filter(([sql]) => /incentive_slabs|incentive_gates|incentive_tag_bonuses|incentive_special_tags|kitty_negative_basis/.test(sql));
            assert.equal(planReads.length, 5, 'the five plan reads');
            assert.ok(planReads.every(([sql, index]) => /^SELECT /.test(sql) && index > sqlIndex(tx, /FOR UPDATE/) && index < sqlIndex(tx, /^DELETE /)));
            assert.ok(planReads.every(([, index]) => tx[index].params.length === 1 && tx[index].params[0] === 77), 'scheme 77\'s plan');
            assert.equal(sentOf(db).filter((c) => c.via === 'pool').some((c) => /incentive_slabs/.test(c.sql)), false, 'not outside the transaction');
            const [event] = auditInserts(db.calls).map(auditRow);
            assert.deepEqual([event.entity_id, event.action, event.reason, event.source_ref], [77, 'unfinalize', 'Finalized before the Kitty fix', UNDO_REF]);
            assert.deepEqual(event.before, { period_month: '2001-08', part: 'rso_payout_snapshot', run: RSO_RUN, payouts: RSO_PAYOUTS });
            assert.deepEqual(event.after, { period_month: '2001-08', part: 'rso_payout_snapshot', run: null, payouts: [] });
            assert.equal(tx.at(-1).sql, 'COMMIT');
        } finally { db.restore(); }
    }
});

test('undo finalize of a class that is not finalized is 409 NOT_FINALIZED, naming the class, and writes nothing: no month row opens no transaction, a month without a stamp rolls back', async () => {
    const NOT = (label) => ({ message: `This month's ${label} incentive is not finalized; there is nothing to undo.`, code: 'NOT_FINALIZED' });
    /* No month row at all: nothing was ever finalized, and no month row is created. */
    for (const [staff_class, label] of [[undefined, 'RSO'], ['store_manager', 'Showroom Manager']]) {
        const db = finalizedMonthDb({ scheme: null });
        try {
            const reply = await undo({ month: '2001-08', staff_class, reason: 'Finalized by mistake' });
            assert.deepEqual([reply.status, reply.body], [409, NOT(label)]);
            assert.deepEqual(txOf(db), [], 'no transaction is opened');
            assert.equal(sentOf(db).some((c) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(c.sql)), false, 'not even a month row');
        } finally { db.restore(); }
    }
    /* A month row whose class has no stamp: another class finalized, or this one undone already.
       The RSO case is a month whose plan is saved (settings row) and was never finalized. */
    for (const [staff_class, label] of [[undefined, 'RSO'], ['rso', 'RSO'], ['store_manager', 'Showroom Manager'], ['floor_manager', 'Floor Manager'], ['other_staff', 'Other Staff']]) {
        const db = finalizedMonthDb({ staffRun: null, staffPayouts: [], rsoRun: null });
        try {
            const reply = await undo({ month: '2001-08', staff_class, reason: 'Finalized by mistake' });
            assert.deepEqual([reply.status, reply.body], [409, NOT(label)], label);
            const tx = txOf(db).map((c) => c.sql);
            assert.equal(tx[0], 'BEGIN');
            assert.ok(tx.some((sql) => /FOR UPDATE/.test(sql)), 'the stamp was read under the lock');
            assert.equal(tx.at(-1), 'ROLLBACK');
            assert.equal(tx.some((sql) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql) || sql === 'COMMIT'), false, `${label}: nothing is written`);
        } finally { db.restore(); }
    }
});

test('undo finalize on a database whose audit CHECK has no \'unfinalize\' yet (publish Step 5 not run) is 409 ENTITY_AUDIT_NOT_CONFIGURED in plain words, and rolls back: the month stays finalized', async () => {
    const outdated = Object.assign(new Error('new row violates check constraint'), { code: '23514', constraint: 'entity_change_events_action_check' });
    const db = finalizedMonthDb({ auditFailure: outdated });
    try {
        const reply = await undo({ month: '2001-08', staff_class: 'store_manager', reason: 'Finalized by mistake' });
        assert.deepEqual([reply.status, reply.body], [409, { code: 'ENTITY_AUDIT_NOT_CONFIGURED',
            message: 'Undo finalize needs the database update of this release, which has not been applied yet. Nothing was changed: the month stays finalized.' }]);
        const tx = txOf(db).map((c) => c.sql);
        assert.equal(tx.at(-1), 'ROLLBACK', 'the two DELETEs are rolled back with the refused event');
        assert.equal(tx.includes('COMMIT'), false);
    } finally { db.restore(); }
    /* Any other failure keeps the shared contract: a fixed 500, the SQL text never shown. */
    const broken = finalizedMonthDb({ auditFailure: Object.assign(new Error('relation "secret_table" exploded'), { code: 'XX000' }) });
    try {
        const reply = await undo({ month: '2001-08', staff_class: 'store_manager', reason: 'Finalized by mistake' });
        assert.equal(reply.status, 500);
        assert.doesNotMatch(JSON.stringify(reply.body), /secret_table/);
        assert.equal(txOf(broken).at(-1).sql, 'ROLLBACK');
    } finally { broken.restore(); }
});

test('undoing the RSO finalize of a month with no plan of its own (only a settings row, as Finalize left it before 9-Oct-2026) is 409 INCENTIVE_PLAN_NOT_SAVED and rolls back: Finalize would refuse that month, so its snapshot stays', async () => {
    const RSO_RUN = { finalized_at: '2001-08-31T12:00:00.000Z', finalized_by: 'admin@example.invalid', grand_total: '1500.00' };
    const RSO_PAYOUTS = [{ rso_key: 'E:101', emp_code: '101', rso_name: 'A', branch_id: 7, branch_code: 'TST', total: '1500.00', breakdown: {} }];
    for (const staff_class of [undefined, 'rso']) {
        const db = finalizedMonthDb({ scheme: { id: 77, status: 'locked' }, rsoRun: RSO_RUN, rsoPayouts: RSO_PAYOUTS, rsoPlan: {} });
        try {
            const reply = await undo({ month: '2001-08', staff_class, reason: 'Finalized before the Kitty fix' });
            assert.deepEqual([reply.status, reply.body], [409, { code: 'INCENTIVE_PLAN_NOT_SAVED',
                message: 'Save this month\'s plan on Set RSO Incentive before undoing its finalize: without its own plan the month could not be finalized again. Nothing was changed: the month stays finalized.' }]);
            const tx = txOf(db).map((c) => c.sql);
            assert.equal(tx.at(-1), 'ROLLBACK');
            assert.equal(tx.some((sql) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql) || sql === 'COMMIT'), false, 'nothing is removed and no event is written');
            assert.ok(sqlIndex(txOf(db), /incentive_slabs/) > sqlIndex(txOf(db), /FOR UPDATE/), 'the plan is looked at once the stamp is found');
        } finally { db.restore(); }
    }
    /* Any one list row of the month's own is a saved plan, the test getIncentiveConfig and Finalize use. */
    for (const list of ['incentive_slabs', 'incentive_tag_bonuses', 'incentive_gates', 'incentive_special_tags']) {
        const row = { incentive_slabs: RSO_PLAN.incentive_slabs[0], incentive_tag_bonuses: { head_slug: 'sale', main_category: 'GOLD', tag_threshold: '1', bonus_pct: '1', min_tier: 1 },
            incentive_gates: { head_slug: 'sale', gate_metric: 'kitty', gate_category: null, threshold_pct: '50', slabs_down: 1, direction: 'down' },
            incentive_special_tags: { main_category: 'GOLD', tag_id: 'T1', rate: '1', rate_type: 'pct' } }[list];
        const db = finalizedMonthDb({ scheme: { id: 77, status: 'draft' }, rsoRun: RSO_RUN, rsoPayouts: RSO_PAYOUTS, rsoPlan: { [list]: [row] } });
        try {
            const reply = await undo({ month: '2001-08', reason: 'Finalized before the Kitty fix' });
            assert.deepEqual([reply.status, reply.body.unfinalized], [200, true], list);
        } finally { db.restore(); }
    }
});

/* An undo removes a class's rows and its stamp in one commit, while the
   payout page reads the stamp and then the rows. A reader whose two reads
   straddle that commit must get the live payout, never a frozen ₹0. */
test('a payout read that finds the stamp but no snapshot rows reads the stamp again: gone (an undo committed in between) is the live payout, still there is a finalized month with no rows', async () => {
    const { loadStaffPayout, loadIncentivePayout } = await import('../src/services/targets.service.js');
    const STAMP = new Date('2001-08-31T12:00:00Z');
    const readerDb = ({ table, stampReads }) => {
        let reads = 0;
        return stubDb((sql) => {
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 78, period_month: '2001-08-01', status: 'open' }] };
            if (sql.startsWith(`SELECT finalized_at FROM targets.${table} WHERE`)) { reads += 1; return { rows: reads <= stampReads ? [{ finalized_at: STAMP }] : [] }; }
            return undefined;   // every snapshot row is gone, and the live engine reads an empty month
        });
    };
    for (const [label, table, load] of [
        ['Showroom Manager', 'staff_payout_runs', () => loadStaffPayout({ month: '2001-08', staffClass: 'store_manager', user: OWNER })],
        ['RSO', 'incentive_settings', () => loadIncentivePayout({ month: '2001-08', user: OWNER })],
    ]) {
        const straddled = readerDb({ table, stampReads: 1 });
        try {
            const payout = await quietly(load);
            assert.deepEqual([payout.finalized, payout.finalized_at], [false, null], `${label}: live, as after the undo`);
            assert.ok(payout.computed_at, `${label}: worked out live`);
            assert.equal(straddled.calls.filter((c) => c.sql.startsWith(`SELECT finalized_at FROM targets.${table} WHERE`)).length, 2);
        } finally { straddled.restore(); }
        const empty = readerDb({ table, stampReads: 2 });
        try {
            const payout = await quietly(load);
            assert.deepEqual([payout.finalized, payout.finalized_at, payout.rows, payout.grandTotal], [true, STAMP, [], 0], `${label}: finalized with no rows stays finalized`);
        } finally { empty.restore(); }
    }
});

test('RSO alert hide/restore (U165): 422 without a reason before any database call; one event after the locked before-state; none when unchanged', async () => {
    const refused = [];
    const calls = await withoutDatabase(async () => {
        for (const is_active of [false, true]) {
            refused.push(await call(setRsoActive, { body: { rso_key: 'E:101', is_active } }));
            refused.push(await call(setRsoActive, { body: { rso_key: 'E:101', is_active, reason: 'ok' } }));
        }
    });
    assert.equal(calls, 0, 'the reason is checked before any database work');
    assert.deepEqual(refused.map((r) => [r.status, r.body.code]), Array(4).fill([422, 'REASON_REQUIRED']));

    let row = { rso_key: 'E:101', is_active: true, rso_name: 'Synthetic RSO A' };
    const db = stubDb((sql, params) => {
        if (/SELECT rso_key, is_active, rso_name FROM targets\.rso_status WHERE rso_key = \$1/.test(sql)) return { rows: [{ ...row }] };
        if (/UPDATE targets\.rso_status/.test(sql)) { row = { ...row, is_active: params[1] }; return { rows: [{ ...row }] }; }
        return undefined;
    });
    try {
        const hidden = await call(setRsoActive, { body: { rso_key: 'E:101', is_active: false, reason: '  Left the showroom  ' } });
        assert.deepEqual([hidden.status, hidden.body], [200, { rso_key: 'E:101', is_active: false, changed: true }]);
        const tx = db.calls.filter((c) => c.via === 'client').map((c) => c.sql.trim().split(/\s+/).slice(0, 2).join(' '));
        assert.deepEqual(tx, ['BEGIN', 'SELECT rso_key,', 'UPDATE targets.rso_status', 'INSERT INTO', 'COMMIT'],
            'lock the before-state, write, record, commit: one transaction');
        assert.match(db.calls.find((c) => /FROM targets\.rso_status WHERE rso_key/.test(c.sql)).sql, /FOR UPDATE$/);
        const [event] = auditInserts(db.calls).map(auditRow);
        assert.deepEqual(event, {
            entity_type: 'rso_alert_status', entity_id: 101, action: 'update', actor_type: 'admin', actor_id: 1,
            actor_name: 'Synthetic owner', actor_role: 'super_admin', reason: 'Left the showroom', source_ref: 'POST /api/targets/rso-status',
            before: { rso_key: 'E:101', is_active: true, rso_name: 'Synthetic RSO A' },
            after: { rso_key: 'E:101', is_active: false, rso_name: 'Synthetic RSO A' },
        });

        db.calls.length = 0;
        const unchanged = await call(setRsoActive, { body: { rso_key: 'E:101', is_active: false, reason: 'Hidden again' } });
        assert.deepEqual([unchanged.status, unchanged.body], [200, { rso_key: 'E:101', is_active: false, changed: false }]);
        assert.equal(auditInserts(db.calls).length, 0, 'no change, no event');
        assert.equal(db.calls.some((c) => /UPDATE targets\.rso_status|INSERT INTO targets\.rso_status/.test(c.sql)), false, 'no change, no write');
    } finally { db.restore(); }
});

test('a Kitty cut-off save records the month\'s cut-offs before (locked) and after, keyed YYYYMM, with the optional reason', async () => {
    const before = [{ scheme_name: '*', prematured_inst_no: 6 }, { scheme_name: 'BDN 20', prematured_inst_no: 8 }];
    const after = [{ scheme_name: '*', prematured_inst_no: 7 }];
    const { cutoffFingerprint } = await import('../src/services/kittyStorage.service.js');
    const db = stubDb((sql) => {
        if (/CREATE SCHEMA|CREATE TABLE/.test(sql)) return { rows: [] };
        if (/SELECT scheme_name, prematured_inst_no FROM kitty\.scheme_cutoffs WHERE period_month = \$1 FOR UPDATE/.test(sql)) return { rows: before };
        if (/SELECT scheme_name, prematured_inst_no FROM kitty\.scheme_cutoffs WHERE period_month = \$1$/.test(sql)) return { rows: after };
        if (/FROM kitty\.scheme_cutoffs WHERE period_month/.test(sql)) return { rows: after };
        return undefined;
    });
    try {
        const reply = await call(saveConfig, { body: { month: '2001-06', same: 7, perScheme: [], expected_fingerprint: cutoffFingerprint('2001-06', before), reason: 'BDN 20 follows the default' } });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        const [event] = auditInserts(db.calls).map(auditRow);
        assert.deepEqual([event.entity_type, event.entity_id, event.action, event.reason, event.source_ref],
            ['kitty_cutoff', 200106, 'update', 'BDN 20 follows the default', 'PUT /api/kitty/config']);
        assert.deepEqual(event.before, cutoffState('2001-06', before));
        assert.deepEqual(event.before, { period_month: '2001-06', same_for_all: 6, per_scheme: [{ scheme_name: 'BDN 20', prematured_inst_no: 8 }] });
        assert.deepEqual(event.after, { period_month: '2001-06', same_for_all: 7, per_scheme: [] });
        const tooLong = await withoutDatabase(async () => {
            const refused = await call(saveConfig, { body: { month: '2001-06', same: 7, perScheme: [], expected_fingerprint: 'f'.repeat(64), reason: 'x'.repeat(501) } });
            assert.equal(refused.status, 422);
            assert.equal(refused.body.code, 'REASON_TOO_LONG');
        });
        assert.equal(tooLong, 0);
    } finally { db.restore(); }
});

/* ── customer date corrections (SEC-09) ────────────────────────────── */

/** A one-customer database: the correction reads and writes corrected_birthday. */
const customerDb = () => {
    const customer = { id: '55', branch_id: 7, cust_id: '0012', birthday: '1990-01-01', corrected_birthday: null };
    const db = stubDb((sql, params) => {
        if (/FROM crm\.customers c/.test(sql) && /FOR UPDATE/.test(sql)) {
            return { rows: [{ id: customer.id, branch_id: customer.branch_id, cust_id: customer.cust_id,
                source_value: customer.birthday, corrected_value: customer.corrected_birthday }] };
        }
        if (/UPDATE crm\.customers/.test(sql)) { customer.corrected_birthday = params[2]; return { rows: [], rowCount: 1 }; }
        return undefined;
    });
    return { db, customer };
};

test('ACCEPTANCE: a date correction without a reason is 422 before any database call', async () => {
    const calls = await withoutDatabase(async () => {
        for (const reason of [undefined, '', '  ', 'ok']) {
            const reply = await call(correctDateController, { body: { branchId: 7, custId: '0012', field: 'birthday', value: '1990-01-02', ...(reason === undefined ? {} : { reason }) } });
            assert.equal(reply.status, 422);
            assert.equal(reply.body.code, 'REASON_REQUIRED');
            assert.equal(reply.body.message, 'Give a reason for this correction (at least 3 characters).');
        }
    });
    assert.equal(calls, 0);
});

test('ACCEPTANCE: two successive date corrections write two events; the second before.value equals the first correction', async () => {
    const { db, customer } = customerDb();
    try {
        await correctDate({ user: ADMIN, branchId: 7, custId: '0012', field: 'birthday', value: '1990-01-02', reason: 'Customer confirmed on call' });
        await correctDate({ user: ADMIN, branchId: 7, custId: '0012', field: 'birthday', value: '1990-02-01', reason: 'Day and month were swapped' });
        const written = auditInserts(db.calls).map(auditRow);
        assert.equal(written.length, 2);
        assert.deepEqual(written.map((e) => [e.entity_type, e.entity_id, e.action]), [
            ['customer_date_correction', 55, 'update'], ['customer_date_correction', 55, 'update']]);
        assert.equal(written[0].before.value, null);
        assert.equal(written[0].after.value, '1990-01-02');
        assert.equal(written[1].before.value, '1990-01-02', 'the second correction keeps the first as its before-state');
        assert.equal(written[1].after.value, '1990-02-01');
        assert.deepEqual(written[1].before, { customer_id: '55', branch_id: 7, cust_id: '0012', field: 'birthday',
            source_value: '1990-01-01', value: '1990-01-02', effective_value: '1990-01-02' });
        assert.equal(written[1].reason, 'Day and month were swapped');
        assert.equal(customer.corrected_birthday, '1990-02-01');

        // Re-saving the value already stored writes nothing.
        const before = db.calls.length;
        const same = await correctDate({ user: ADMIN, branchId: 7, custId: '0012', field: 'birthday', value: '1990-02-01', reason: 'Double click' });
        assert.equal(same.unchanged, true);
        assert.equal(db.calls.slice(before).some((c) => /UPDATE crm\.customers|INSERT INTO audit/.test(c.sql)), false);
    } finally { db.restore(); }
});

test('a correction runs in one transaction, scoped to the caller, and a request body cannot stand in for the session', async () => {
    const { db } = customerDb();
    try {
        const reply = await call(correctDateController, {
            user: RSO,
            body: { user: ADMIN, branchId: 7, custId: '0012', field: 'birthday', value: '1990-01-02', reason: 'Customer confirmed on call' },
        });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        const scoped = db.calls.find((c) => /FROM crm\.customers c/.test(c.sql));
        assert.match(scoped.sql, /c\.rso_emp_code = \$3/, 'the RSO\'s own scope applies, not the body\'s "user"');
        assert.deepEqual(scoped.params, [7, '0012', 123]);
        const [event] = auditInserts(db.calls).map(auditRow);
        assert.deepEqual([event.actor_type, event.actor_id, event.actor_role, event.source_ref],
            ['employee', 31, 'user', 'PATCH /api/crm/celebrations/correct-date']);
        const tx = db.calls.filter((c) => c.via === 'client').map((c) => c.sql);
        assert.equal(tx[0], 'BEGIN');
        assert.equal(tx.at(-1), 'COMMIT');
        assert.ok(tx.findIndex((sql) => /UPDATE crm\.customers/.test(sql)) < tx.findIndex((sql) => /INSERT INTO audit/.test(sql)));
    } finally { db.restore(); }
});

/* ── Google review RSO mapping (SEC-09) ─────────────────────────────── */

const reviewDb = (review) => stubDb((sql, params) => {
    if (/FROM google_reviews\.reviews WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: [{ ...review }] };
    if (/FROM hr\.employees WHERE emp_code/.test(sql)) return { rows: [{ full_name: `RSO ${params[0]}`, branch_id: 7 }] };
    if (/UPDATE google_reviews\.reviews/.test(sql)) {
        Object.assign(review, { rso_emp_code: params[1], rso_manager_locked: params[3] ?? review.rso_manager_locked, rso_assigned_at: '2026-09-19T00:00:00.000Z' });
        return { rows: [{ ...review }] };
    }
    return undefined;
});

test('ACCEPTANCE: an admin reassignment writes before.rso_emp_code; without a reason it is 422 and nothing is written', async () => {
    const review = { id: '900', branch_id: 7, rso_emp_code: 101, rso_manager_locked: false, rso_assigned_at: null };
    const db = reviewDb(review);
    try {
        const refused = await call(assignRsoController, { params: { id: '900' }, body: { empCode: '102' } });
        assert.equal(refused.status, 422);
        assert.equal(refused.body.code, 'REASON_REQUIRED');
        assert.equal(db.calls.some((c) => /UPDATE google_reviews|INSERT INTO audit/.test(c.sql)), false);
        assert.ok(db.calls.some((c) => c.sql === 'ROLLBACK'));

        const moved = await call(assignRsoController, { params: { id: '900' }, body: { empCode: '102', reason: 'Customer named RSO 102' } });
        assert.equal(moved.status, 200, JSON.stringify(moved.body));
        const [event] = auditInserts(db.calls).map(auditRow);
        assert.deepEqual([event.entity_type, event.entity_id, event.reason, event.source_ref],
            ['google_review_assignment', 900, 'Customer named RSO 102', 'PATCH /api/google-reviews/:id/rso']);
        assert.deepEqual(event.before, { review_id: 900, branch_id: 7, rso_emp_code: 101, rso_manager_locked: false });
        assert.deepEqual(event.after, { review_id: 900, branch_id: 7, rso_emp_code: 102, rso_manager_locked: false });

        // Clearing an existing mapping is a reassignment too.
        const cleared = await call(assignRsoController, { params: { id: '900' }, body: { empCode: '' } });
        assert.equal(cleared.status, 422);
    } finally { db.restore(); }
});

test('a manager\'s first mapping of an unassigned review needs no reason and records the empty before-state', async () => {
    const review = { id: '901', branch_id: 7, rso_emp_code: null, rso_manager_locked: false, rso_assigned_at: null };
    const db = reviewDb(review);
    try {
        const mapped = await assignRso({ user: MANAGER, id: '901', empCode: '101' });
        assert.equal(mapped.rso_emp_code, 101);
        const [event] = auditInserts(db.calls).map(auditRow);
        assert.deepEqual(event.before, { review_id: 901, branch_id: 7, rso_emp_code: null, rso_manager_locked: false });
        assert.deepEqual(event.after, { review_id: 901, branch_id: 7, rso_emp_code: 101, rso_manager_locked: true });
        assert.equal(event.reason, null);
        assert.deepEqual([event.actor_type, event.actor_id], ['employee', 21]);

        // The mapping it already has changes nothing and writes nothing.
        review.rso_manager_locked = false;
        const count = auditInserts(db.calls).length;
        const same = await assignRso({ user: ADMIN, id: '901', empCode: '101', reason: 'Double submit' });
        assert.equal(same.unchanged, true);
        assert.equal(auditInserts(db.calls).length, count);
        assert.equal(db.calls.filter((c) => /UPDATE google_reviews/.test(c.sql)).length, 1);
    } finally { db.restore(); }
});

test('an over-long or non-text reason is refused before any database call', async () => {
    const calls = await withoutDatabase(async () => {
        await assert.rejects(assignRso({ user: ADMIN, id: '900', empCode: '101', reason: 'x'.repeat(501) }), { status: 422, code: 'REASON_TOO_LONG' });
        await assert.rejects(assignRso({ user: ADMIN, id: '900', empCode: '101', reason: 12 }), { status: 422, code: 'REASON_INVALID' });
        await assert.rejects(correctDate({ user: ADMIN, branchId: 7, custId: '1', field: 'birthday', value: '1990-01-01', reason: 'x'.repeat(501) }), { status: 422, code: 'REASON_TOO_LONG' });
    });
    assert.equal(calls, 0);
});

/* ── ROSTER SQL contracts touched here (W2-10, W5-07) ───────────────── */

test('ROSTER: the review showroom filter reads core.v_active_branches with is_active = TRUE, scoped for non-admins', async () => {
    const db = stubDb((sql) => (/core\.v_active_branches/.test(sql) ? { rows: [{ branch_id: 7, showroom_code: 'TST', showroom_name: 'Synthetic showroom' }] } : undefined));
    try {
        const all = await call(getShowroomOptions);
        assert.equal(all.status, 200);
        assert.deepEqual(all.body, { showrooms: [{ branch_id: 7, showroom_code: 'TST', showroom_name: 'Synthetic showroom' }] });
        assert.match(db.calls[0].sql, /FROM core\.v_active_branches\s+WHERE is_active = TRUE\s+ORDER BY code, id/);
        assert.deepEqual(db.calls[0].params, []);
        await showroomOptions({ user: MANAGER });
        assert.match(db.calls[1].sql, /FROM core\.v_active_branches\s+WHERE is_active = TRUE AND id = ANY\(\$1::int\[\]\)/);
        assert.deepEqual(db.calls[1].params, [[7]]);
        assert.deepEqual(await showroomOptions({ user: { role: 'manager', branch_ids: [] } }), { showrooms: [] });
        assert.deepEqual(await showroomOptions({}), { showrooms: [] });
        assert.deepEqual(await showroomOptions({ user: { role: 'user', branch_ids: [7], emp_code: '' } }), { showrooms: [] },
            'an RSO without an emp code sees no reviews, so no showroom options');
        assert.equal(db.calls.length, 2, 'no scope, no query');
    } finally { db.restore(); }
});

test('ROSTER: an RSO\'s review showroom filter also lists the active showrooms of the reviews mapped to them (transfer-safe)', async () => {
    const db = stubDb((sql) => (/core\.v_active_branches/.test(sql) ? { rows: [] } : undefined));
    try {
        await showroomOptions({ user: { role: 'user', branch_ids: [7], emp_code: 'E-4411' } });
        assert.equal(db.calls.length, 1);
        const [{ sql, params }] = db.calls;
        assert.match(sql, /FROM core\.v_active_branches\s+WHERE is_active = TRUE\s+AND \(id = ANY\(\$1::int\[\]\)/);
        assert.match(sql, /OR id IN \(SELECT r\.branch_id FROM google_reviews\.reviews r WHERE r\.rso_emp_code = \$2\)/,
            'reviewScope scopes an RSO by emp code, so the options follow the same key');
        assert.deepEqual(params, [[7], 4411]);
    } finally { db.restore(); }
});

test('ROSTER: the celebration showroom and RSO filters join core.v_active_branches with is_active = TRUE', async () => {
    const db = stubDb(() => ({ rows: [] }));
    try {
        await celebrationFilterOptions({ user: MANAGER });
        assert.equal(db.calls.length, 2);
        for (const { sql, params } of db.calls) {
            assert.match(sql, /JOIN core\.v_active_branches b ON b\.id = c\.branch_id AND b\.is_active = TRUE/);
            assert.doesNotMatch(sql, /core\.branches\b/);
            assert.deepEqual(params, [[7]]);
        }
    } finally { db.restore(); }
});

test('HISTORICAL: Kitty store-code resolution reads the schema-qualified branch table, closed showrooms included', async () => {
    const source = await readFile(new URL('../src/services/kittyStorage.service.js', import.meta.url), 'utf8');
    assert.match(source, /HISTORICAL:[^\n]*\n\s*const br = await pool\.query\(`SELECT id, code FROM core\.branches`\);/);
});
