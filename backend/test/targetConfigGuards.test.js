/* W1-08 — Targets and Kitty config guards.
   A save that does not carry the configuration the page loaded must never
   replace (DELETE) saved rows: 422 without config, 409 on a stale version or
   Kitty fingerprint, 400 naming the row for a value that is not a number.
   Owner decision OQ-16: blank keeps today's math and negative values save.

   The PostgreSQL tests run only against a newly created empty loopback
   database named by TARGET_CONFIG_GUARDS_TEST_URL (DB_* must point at the
   same database); the stubbed tests below them always run. PostgreSQL tests
   are declared first so the services' memoised on-demand DDL runs against
   the real database, not a stub. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import {
    saveStore, saveRso, getStaffIncentive, saveStaffIncentive, getScoring, saveScoring, getIncentive, saveIncentive,
} from '../src/controllers/targets.controller.js';
import { getConfig, saveConfig, startBackfill } from '../src/controllers/kitty.controller.js';
import { cutoffFingerprint, normaliseCutoffInput, DEFAULT_CUTOFF } from '../src/services/kittyStorage.service.js';
import { fitsColumn } from '../src/services/targets.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('TARGET_CONFIG_GUARDS_TEST_URL',
    /^sunaar_target_config_guards_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin', id: 1, sub: 1, account_type: 'admin', full_name: 'Synthetic admin' };
/* Owner 9-Oct-2026: only a Super admin may set, change or clear the "Kitty on
   bill" rule. Every other request in this file is made as the admin above. */
const superAdmin = { role: 'super_admin', id: 2, sub: 2, account_type: 'admin', full_name: 'Synthetic super admin' };

const response = () => {
    const state = { status: 200, body: null };
    const res = { status(n) { state.status = n; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};
const call = async (controller, req = {}) => {
    const { state, res } = response();
    await controller({ user: admin, query: {}, body: {}, ...req }, res);
    return state;
};
const snapshot = async (sql, values = []) => (await pool.query(sql, values)).rows;

/** Record every statement sent through pool.query and pool.connect clients.
 *  pg-pool's own query() calls connect(callback), so that form passes through. */
const recordStatements = () => {
    const query = pool.query, connect = pool.connect;
    const statements = [];
    pool.query = function recordedQuery(sql, ...rest) { statements.push(String(sql?.text ?? sql)); return query.call(pool, sql, ...rest); };
    pool.connect = function recordedConnect(callback) {
        if (typeof callback === 'function') return connect.call(pool, callback);
        return connect.call(pool).then((client) => ({
            query: (sql, ...rest) => { statements.push(String(sql?.text ?? sql)); return client.query(sql, ...rest); },
            release: (...args) => client.release(...args),
        }));
    };
    return { statements, restore: () => { pool.query = query; pool.connect = connect; } };
};
const writes = (statements) => statements.filter((sql) => /\b(DELETE|INSERT|UPDATE)\b/i.test(sql));

/** Run fn with every database entry point replaced by a counter that throws. */
const withoutDatabase = async (fn) => {
    const query = pool.query, connect = pool.connect;
    let calls = 0;
    pool.query = pool.connect = async () => { calls++; throw new Error('Database must not be called'); };
    try { await fn(); } finally { pool.query = query; pool.connect = connect; }
    return calls;
};

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    const schema = await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await pool.query('CREATE SCHEMA IF NOT EXISTS core; CREATE SCHEMA IF NOT EXISTS hr;');
    // Current repository definitions, without the unrelated schema.sql seeds.
    for (const name of ['core.branches', 'hr.employees']) {
        const statement = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(statement, `Current ${name} definition is required`);
        await pool.query(statement[0]);
    }
    await pool.query(`ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS active_since date;
        CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed`);
    await pool.query(await fs.readFile(new URL('../db/targets-schema.sql', import.meta.url), 'utf8'));
    await pool.query(await fs.readFile(new URL('../db/kitty-schema.sql', import.meta.url), 'utf8'));
    await pool.query('CREATE SCHEMA IF NOT EXISTS audit');
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES
        (1,'A','Showroom one',TRUE,'2000-01-01'),(2,'B','Showroom two',TRUE,'2000-01-01'),(3,'C','Closed showroom',FALSE,'2000-01-01')`);
});

after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

/* ───────────────────────── PostgreSQL ───────────────────────── */

test('PG: staff incentive save without the loaded config is refused before any delete; a stale version is 409 with rows unchanged', { skip }, async () => {
    const month = '2001-01', staff_class = 'store_manager';
    const readSlabs = () => snapshot(`SELECT s.head_slug, s.tier, s.threshold_pct, s.rate, s.rate_type
        FROM targets.incentive_slabs s JOIN targets.schemes sc ON sc.id = s.scheme_id
        WHERE sc.period_month = '2001-01-01' AND s.staff_class = $1 ORDER BY 1, 2`, [staff_class]);

    const loaded = await call(getStaffIncentive, { query: { month, staff_class } });
    assert.equal(loaded.status, 200);
    assert.equal(loaded.body.source, 'default');
    assert.match(loaded.body.config_version, /^[0-9a-f]{64}$/);
    const first = await call(saveStaffIncentive, { body: { month, staff_class, config: { ...loaded.body, expected_version: loaded.body.config_version } } });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.source, 'saved');
    const saved = await readSlabs();
    assert.equal(saved.length, 15);   // owner default ladder: sale 3 + diamond 4 + antique 4 + kitty 4

    const recorder = recordStatements();
    try {
        for (const body of [{ month, staff_class }, { month, staff_class, config: null }, { month, staff_class, config: [] }, { month, staff_class, config: 'slabs' }]) {
            const reply = await call(saveStaffIncentive, { body });
            assert.equal(reply.status, 422);
            assert.deepEqual(reply.body, { message: 'Load the saved configuration before saving.', code: 'CONFIG_NOT_LOADED' });
        }
        const { slabs: _slabs, ...withoutSlabs } = first.body;
        assert.equal((await call(saveStaffIncentive, { body: { month, staff_class, config: withoutSlabs } })).status, 422);
        const otherClass = await call(saveStaffIncentive, { body: { month, staff_class, config: { ...first.body, staff_class: 'floor_manager' } } });
        assert.equal(otherClass.status, 422);
        assert.equal(otherClass.body.code, 'STAFF_CLASS_MISMATCH');
        assert.deepEqual(writes(recorder.statements), []);
    } finally { recorder.restore(); }
    assert.deepEqual(await readSlabs(), saved);

    // A second editor saves; the first editor's version is now stale.
    const edited = structuredClone(first.body);
    edited.slabs.sale[0].rate = 2500;
    const second = await call(saveStaffIncentive, { body: { month, staff_class, config: { ...edited, expected_version: first.body.config_version } } });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.notEqual(second.body.config_version, first.body.config_version);
    const afterSecond = await readSlabs();
    for (const body of [
        { month, staff_class, expected_version: first.body.config_version, config: { ...first.body, slabs: { ...first.body.slabs, sale: [] } } },
        { month, staff_class, config: { ...first.body, expected_updated_at: first.body.config_version } },
    ]) {
        const stale = await call(saveStaffIncentive, { body });
        assert.equal(stale.status, 409);
        assert.equal(stale.body.code, 'CONFIG_CHANGED');
        assert.equal(stale.body.latest.config_version, second.body.config_version);
        assert.equal(stale.body.latest.slabs.sale[0].rate, 2500);
    }
    assert.deepEqual(await readSlabs(), afterSecond);

    const notNumber = structuredClone(second.body);
    notNumber.slabs.diamond[1].rate = 'abc';
    const invalid = await call(saveStaffIncentive, { body: { month, staff_class, config: notNumber } });
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.body, { message: 'Diamond slab 2: rate must be a number.', code: 'INVALID_TARGET_INPUT',
        list: 'slabs', head_slug: 'diamond', row: 2, field: 'rate' });
    assert.deepEqual(await readSlabs(), afterSecond);

    // OQ-16: negative values save; a blank slab row is skipped as before, and reported.
    const oq16 = structuredClone(second.body);
    oq16.slabs.sale[0].rate = -100;
    oq16.slabs.kitty.push({ threshold_pct: '', rate: 10, rate_type: 'flat' });
    const accepted = await call(saveStaffIncentive, { body: { month, staff_class, config: oq16 } });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    assert.equal(accepted.body.slabs.sale[0].rate, -100);
    assert.deepEqual(accepted.body.skipped, [{ list: 'slabs', head_slug: 'kitty', row: oq16.slabs.kitty.length, reason: 'blank_threshold' }]);

    // "Too large" is judged after Postgres rounds to the column scale (threshold_pct NUMERIC(14,8)).
    const edge = structuredClone(accepted.body);
    edge.slabs.kitty = [{ threshold_pct: 999999.99999999, rate: 1, rate_type: 'flat' }];
    const fits = await call(saveStaffIncentive, { body: { month, staff_class, config: edge } });
    assert.equal(fits.status, 200, JSON.stringify(fits.body));
    assert.deepEqual(await snapshot(`SELECT s.threshold_pct FROM targets.incentive_slabs s JOIN targets.schemes sc ON sc.id = s.scheme_id
        WHERE sc.period_month = '2001-01-01' AND s.staff_class = $1 AND s.head_slug = 'kitty'`, [staff_class]), [{ threshold_pct: '999999.99999999' }]);
    const beforeOverflow = await readSlabs();
    for (const threshold_pct of [999999.999999999, 999999.999999995]) {
        edge.slabs.kitty = [{ threshold_pct, rate: 1, rate_type: 'flat' }];
        const overflows = await call(saveStaffIncentive, { body: { month, staff_class, config: edge } });
        assert.equal(overflows.status, 400, `${threshold_pct} rounds to 1000000.00000000`);
        assert.deepEqual(overflows.body, { message: 'Kitty slab 1: threshold is too large.', code: 'INVALID_TARGET_INPUT',
            list: 'slabs', head_slug: 'kitty', row: 1, field: 'threshold_pct' });
    }
    assert.deepEqual(await readSlabs(), beforeOverflow);
});

test('PG: scoring save guards, stale version and role-scoped scoring config against the real schema', { skip }, async () => {
    const month = '2001-01', staff_class = 'store_manager';
    const loaded = await call(getScoring, { query: { month, staff_class } });
    assert.equal(loaded.status, 200);
    assert.deepEqual(loaded.body.branches.map((b) => b.code), ['A', 'B'], 'closed showroom C is not on the roster list');

    const config = structuredClone(loaded.body);
    config.showroom_off = [1];
    config.manual = { mystery_audit: { 1: 70, 2: 80, 3: 90 } };
    const saved = await call(saveScoring, { body: { month, staff_class, config: { ...config, expected_version: loaded.body.config_version } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const readScoring = async () => ({
        cards: await snapshot('SELECT param_key, weightage, target_value FROM targets.score_cards ORDER BY param_key COLLATE "C"'),
        slabs: await snapshot('SELECT tier, up_to_pct, payout_pct FROM targets.score_payout_slabs ORDER BY tier'),
        off: await snapshot('SELECT branch_id FROM targets.score_applicability ORDER BY branch_id'),
        manual: await snapshot('SELECT param_key, branch_id, value FROM targets.score_manual ORDER BY branch_id'),
    });
    const stored = await readScoring();
    assert.equal(stored.manual.length, 3);
    assert.deepEqual(stored.off, [{ branch_id: 1 }]);

    const recorder = recordStatements();
    try {
        assert.equal((await call(saveScoring, { body: { month, staff_class } })).status, 422);
        const { manual: _manual, ...withoutManual } = saved.body;
        assert.equal((await call(saveScoring, { body: { month, staff_class, config: withoutManual } })).status, 422);
        assert.deepEqual(writes(recorder.statements), []);
    } finally { recorder.restore(); }

    const stale = await call(saveScoring, { body: { month, staff_class, config: { ...saved.body, params: [], expected_version: loaded.body.config_version } } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'CONFIG_CHANGED');
    assert.equal(stale.body.latest.config_version, saved.body.config_version);

    const notNumber = structuredClone(saved.body);
    notNumber.params[1].weightage = 'ten';
    const invalid = await call(saveScoring, { body: { month, staff_class, config: notNumber } });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.row, 2);
    assert.equal(invalid.body.field, 'weightage');
    assert.equal(invalid.body.param_key, notNumber.params[1].param_key);
    assert.deepEqual(await readScoring(), stored);

    const manager = await call(getScoring, { user: { role: 'branch_manager', branch_ids: [2] }, query: { month, staff_class } });
    assert.equal(manager.status, 200);
    assert.deepEqual(manager.body.branches.map((b) => b.id), [2]);
    assert.deepEqual(manager.body.manual.mystery_audit, { 2: 80 });
    assert.deepEqual(manager.body.showroom_off, []);
    const rso = await call(getScoring, { user: { role: 'user', emp_code: '101', branch_ids: [2] }, query: { month, staff_class } });
    assert.deepEqual(Object.keys(rso.body).sort(), ['locked', 'params', 'scheme', 'slabs', 'staff_class']);
});

test('PG: a non-numeric showroom target is refused naming the row and deletes nothing; negative and blank targets keep today\'s math', { skip }, async () => {
    const month = '2001-01';
    const read = () => snapshot('SELECT branch_id, head_slug, tier, param, resolved_value FROM targets.store_targets ORDER BY branch_id, head_slug COLLATE "C", tier');
    const saved = await call(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', param: 1000000 },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: 9 },
        { branch_id: 2, head_slug: 'sale', param: 500000 },
    ] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.skipped, []);
    const stored = await read();
    assert.equal(stored.length, 3);

    const invalid = await call(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', param: 900000 },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: 'nine' },
    ] } });
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.body, { message: 'Row 2 (showroom 1 · diamond): target value must be a number.', code: 'INVALID_TARGET_INPUT',
        row: 2, branch_id: 1, head_slug: 'diamond', field: 'param' });
    for (const param of [Infinity, true, { value: 5 }, '1e999', '12abc']) {
        const reply = await call(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', param }] } });
        assert.equal(reply.status, 400);
        assert.equal(reply.body.field, 'param');
    }
    assert.deepEqual(await read(), stored);

    const oq16 = await call(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', param: -5000 },
        { branch_id: 1, head_slug: 'kitty', param: '' },
        { head_slug: 'sale', param: 10 },
    ] } });
    assert.equal(oq16.status, 200, JSON.stringify(oq16.body));
    assert.deepEqual(oq16.body.skipped, [{ row: 3, branch_id: null, head_slug: 'sale', reason: 'missing_showroom' }]);
    assert.deepEqual(await read(), [
        { branch_id: 1, head_slug: 'kitty', tier: 1, param: '0.0000', resolved_value: '0.00' },
        { branch_id: 1, head_slug: 'sale', tier: 1, param: '-5000.0000', resolved_value: '-5000.00' },
        { branch_id: 2, head_slug: 'sale', tier: 1, param: '500000.0000', resolved_value: '500000.00' },
    ]);
});

test('PG: an RSO salary that is not a number is refused naming the emp code; blank salary keeps today\'s zero', { skip }, async () => {
    const month = '2001-01';
    const read = () => snapshot('SELECT rso_key, salary FROM targets.rso_salary ORDER BY rso_key COLLATE "C"');
    const stored = await read();
    const invalid = await call(saveRso, { body: { month, rows: [
        { emp_code: '201', rso_name: 'Fixture A', branch_id: 1, salary: 20000, heads: [{ head_slug: 'sale', method: 'salary_multiple', multiple: 6 }] },
        { emp_code: '202', rso_name: 'Fixture B', branch_id: 1, salary: '20,000', heads: [] },
    ] } });
    assert.equal(invalid.status, 400);
    assert.deepEqual(invalid.body, { message: 'Row 2 (emp code 202): salary must be a number.', code: 'INVALID_TARGET_INPUT',
        row: 2, emp_code: '202', field: 'salary' });
    const multiple = await call(saveRso, { body: { month, rows: [{ emp_code: '201', branch_id: 1, salary: 1, heads: [{ head_slug: 'kitty', multiple: 'x' }] }] } });
    assert.equal(multiple.status, 400);
    assert.equal(multiple.body.head_slug, 'kitty');
    assert.equal(multiple.body.field, 'multiple');
    assert.deepEqual(await read(), stored);

    const saved = await call(saveRso, { body: { month, rows: [
        { emp_code: '201', rso_name: 'Fixture A', branch_id: 1, salary: '', heads: [{ head_slug: 'sale', method: 'salary_multiple', multiple: 6 }] },
        { rso_name: 'No code', branch_id: 1, salary: 1 },
    ] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body, { ok: true, saved: 1, skipped: [{ row: 2, emp_code: null, reason: 'missing_emp_code' }] });
    assert.deepEqual(await snapshot("SELECT salary FROM targets.rso_salary WHERE rso_key = 'E:201'"), [{ salary: '0.00' }]);
});

test('PG: Kitty cut-offs need the loaded fingerprint; a stale one is 409 and the rows stay unchanged', { skip }, async () => {
    const month = '2001-01';
    const readCutoffs = () => snapshot(`SELECT scheme_name, prematured_inst_no FROM kitty.scheme_cutoffs
        WHERE period_month = '2001-01-01' ORDER BY scheme_name COLLATE "C"`);
    const loaded = await call(getConfig, { query: { month } });
    assert.equal(loaded.status, 200);
    assert.match(loaded.body.fingerprint, /^[0-9a-f]{64}$/);

    const first = await call(saveConfig, { body: { month, same: 6, perScheme: [{ scheme_name: 'BDN 20', prematured_inst_no: 8 }], expected_fingerprint: loaded.body.fingerprint } });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const saved = await readCutoffs();
    assert.deepEqual(saved, [{ scheme_name: '*', prematured_inst_no: 6 }, { scheme_name: 'BDN 20', prematured_inst_no: 8 }]);

    const recorder = recordStatements();
    try {
        for (const body of [
            { month, same: 6, perScheme: [] },                                                             // failed load: no fingerprint
            { month, same: 6, perScheme: { 'BDN 20': 8 }, expected_fingerprint: first.body.fingerprint },  // old object shape
        ]) {
            const reply = await call(saveConfig, { body });
            assert.equal(reply.status, 422);
            assert.deepEqual(reply.body, { message: 'Load the saved cut-offs before saving.', code: 'CUTOFFS_NOT_LOADED' });
        }
        assert.deepEqual(recorder.statements, []);
    } finally { recorder.restore(); }

    const stale = await call(saveConfig, { body: { month, same: 7, perScheme: [], expected_fingerprint: loaded.body.fingerprint } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'CUTOFFS_CHANGED');
    assert.deepEqual(stale.body.latest, { month, default: 6, perScheme: { 'BDN 20': 8 }, fingerprint: first.body.fingerprint });
    assert.deepEqual(await readCutoffs(), saved);

    // Input that is not a number (or cannot fit SMALLINT) is refused naming the field; nothing changes.
    for (const [same, perScheme, field] of [
        [6, [{ scheme_name: 'BDN 20', prematured_inst_no: 'eight' }], 'prematured_inst_no'],
        ['six', [], 'same'],
        [{ value: 6 }, [], 'same'],
        [6, [{ scheme_name: 'YGS 12', prematured_inst_no: 40000 }], 'prematured_inst_no'],
    ]) {
        const reply = await call(saveConfig, { body: { month, same, perScheme, expected_fingerprint: first.body.fingerprint } });
        assert.equal(reply.status, 400, JSON.stringify(reply.body));
        assert.equal(reply.body.field, field);
    }
    assert.deepEqual(await readCutoffs(), saved);

    // OQ-16: numeric values keep today's clamp (blank or 0 → default, below 1 → 1, 7.5 → 7), and the reply lists each one.
    const clamped = await call(saveConfig, { body: { month, same: '', perScheme: [
        { scheme_name: 'BDN 20', prematured_inst_no: 0 },
        { scheme_name: 'YGS 12', prematured_inst_no: 7.5 },
        { scheme_name: 'ZEN 5', prematured_inst_no: -3 },
        { scheme_name: 'ZEN 9', prematured_inst_no: '9' },
    ], expected_fingerprint: first.body.fingerprint } });
    assert.equal(clamped.status, 200, JSON.stringify(clamped.body));
    assert.deepEqual(await readCutoffs(), [
        { scheme_name: '*', prematured_inst_no: DEFAULT_CUTOFF }, { scheme_name: 'BDN 20', prematured_inst_no: DEFAULT_CUTOFF },
        { scheme_name: 'YGS 12', prematured_inst_no: 7 }, { scheme_name: 'ZEN 5', prematured_inst_no: 1 }, { scheme_name: 'ZEN 9', prematured_inst_no: 9 },
    ]);
    assert.deepEqual(clamped.body.adjusted, [
        { field: 'same', sent: '', saved: DEFAULT_CUTOFF },
        { row: 1, scheme_name: 'BDN 20', field: 'prematured_inst_no', sent: 0, saved: DEFAULT_CUTOFF },
        { row: 2, scheme_name: 'YGS 12', field: 'prematured_inst_no', sent: 7.5, saved: 7 },
        { row: 3, scheme_name: 'ZEN 5', field: 'prematured_inst_no', sent: -3, saved: 1 },
    ]);

    const fresh = await call(saveConfig, { body: { month, same: 7, perScheme: [], expected_fingerprint: clamped.body.fingerprint } });
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
    assert.deepEqual(fresh.body.adjusted, []);
    assert.notEqual(fresh.body.fingerprint, clamped.body.fingerprint);
    assert.deepEqual(await readCutoffs(), [{ scheme_name: '*', prematured_inst_no: 7 }]);

    // Two editors holding the same fingerprint: exactly one save wins.
    const current = await call(getConfig, { query: { month } });
    const racing = await Promise.all([9, 10].map((same) =>
        call(saveConfig, { body: { month, same, perScheme: [], expected_fingerprint: current.body.fingerprint } })));
    assert.deepEqual(racing.map((reply) => reply.status).sort(), [200, 409]);
    assert.equal((await readCutoffs()).length, 1);
});

/* Owner 9-Oct-2026: two per-month choices on the RSO incentive. "Slab picked
   by" (own target or showroom share, Diamond and Antique) is stored on the
   slab rows; the "Kitty on bill" rule is stored whole beside the Kitty
   settings. A save replaces the whole config, so a save that does not carry
   them (a tab opened before the release) is accepted only while the month's
   effective value is the default; otherwise it is refused and nothing is
   written, or the choice would be lost and pay would move with it.
   The bill rule is a Super admin's alone (owner 9-Oct-2026): an admin's save
   keeps the month's effective rule as it stands, and one that would change,
   switch off, clear or create a rule is refused (403), nothing written. */
const BILL_RULE = Object.freeze({
    enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: Object.freeze({
        gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique',
        'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond', 'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique',
    }),
    others_as: 'ignore',
});
const billRule = (over = {}) => ({ ...BILL_RULE, mix: { ...BILL_RULE.mix }, ...over });
const NOT_LOADED = { message: 'Load the saved configuration before saving.', code: 'CONFIG_NOT_LOADED' };
const SUPER_ADMIN_ONLY = { message: 'Only a Super admin can change the Kitty on bill rule.', code: 'KITTY_BILL_SUPER_ADMIN_ONLY' };

test('PG: RSO incentive - "Slab picked by" and "Kitty on bill" are stored and returned whole and audited; a save that does not carry them is refused once the month, or the month it copies, uses them, and no config row is written; only a Super admin changes the bill rule, and an admin\'s save keeps it', { skip }, async () => {
    const month = '2001-02', next = '2001-03';
    const stored = async (of) => ({
        slabs: (await snapshot(`SELECT s.head_slug, s.tier, s.basis FROM targets.incentive_slabs s JOIN targets.schemes sc ON sc.id = s.scheme_id
            WHERE sc.period_month = $1::date AND s.staff_class = 'rso' ORDER BY 1, 2`, [`${of}-01`])).map((r) => [r.head_slug, r.tier, r.basis]),
        rule: (await snapshot(`SELECT t.kitty_bill FROM targets.incentive_settings t JOIN targets.schemes sc ON sc.id = t.scheme_id
            WHERE sc.period_month = $1::date`, [`${of}-01`]))[0]?.kitty_bill ?? null,
    });
    /* What every caller sent before 9-Oct-2026. */
    const old = {
        settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
        slabs: { diamond: [{ threshold_pct: 0, rate: 0.25, rate_type: 'pct' }, { threshold_pct: 9, rate: 0.4, rate_type: 'pct' }], kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] },
        tagBonuses: [], gates: [], specialTags: [],
    };
    /* Saved as the admin unless a Super admin is named: only that one may set, change or clear the bill rule. */
    const save = (config, of = month, user = admin) => call(saveIncentive, { user, body: { month: of, config } });
    const OWN = { diamond: 'own_target', antique: 'own_target' }, SHARE = { diamond: 'showroom_share', antique: 'own_target' };

    const loaded = await call(getIncentive, { query: { month } });
    assert.equal(loaded.status, 200, JSON.stringify(loaded.body));
    assert.deepEqual([loaded.body.source, loaded.body.slabBasis, loaded.body.kittyBill], ['default', OWN, null]);

    /* The old payload still saves, and is stored on the defaults. */
    const first = await save(old);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual([first.body.source, first.body.slabBasis, first.body.kittyBill], ['saved', OWN, null]);
    assert.deepEqual(await stored(month), { slabs: [['diamond', 1, 'own_target'], ['diamond', 2, 'own_target'], ['kitty', 1, 'own_target']], rule: null });

    /* The new page sends both. Numbers arrive as typed; keys the server does not know are dropped.
       An admin cannot create the rule (403, nothing written, the month still on its first save); a Super admin can. */
    const typed = { ...old, slabBasis: SHARE, kittyBill: billRule({ min_share_pct: '50', amount_diamond: ' 100 ', mix: { ...BILL_RULE.mix, 'diamond+others': 'diamond' }, note: 'x' }) };
    const refusedCreate = await save(typed);
    assert.deepEqual([refusedCreate.status, refusedCreate.body], [403, SUPER_ADMIN_ONLY]);
    assert.deepEqual(await stored(month), { slabs: [['diamond', 1, 'own_target'], ['diamond', 2, 'own_target'], ['kitty', 1, 'own_target']], rule: null });
    const chosen = await save(typed, month, superAdmin);
    assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
    assert.deepEqual([chosen.body.slabBasis, chosen.body.kittyBill], [SHARE, billRule({ base: 'final_price_with_tax' })]);
    assert.deepEqual(Object.keys(chosen.body.settings).sort(), Object.keys(old.settings).sort(), 'the bill rule is not inside the Kitty settings');
    assert.deepEqual(chosen.body.slabs.diamond[1], { threshold_pct: 9, rate: 0.4, rate_type: 'pct' }, 'a slab row keeps its three fields');
    const kept = await stored(month);
    assert.deepEqual(kept, { slabs: [['diamond', 1, 'showroom_share'], ['diamond', 2, 'showroom_share'], ['kitty', 1, 'own_target']], rule: billRule({ base: 'final_price_with_tax' }) });

    /* A save that leaves either one out would wipe it: refused inside the transaction, rolled back, nothing written. */
    const recorder = recordStatements();
    try {
        for (const config of [old, { ...old, slabBasis: SHARE }, { ...old, kittyBill: billRule() }, { ...old, slabBasis: { antique: 'own_target' }, kittyBill: billRule() }]) {
            const reply = await save(config);
            assert.equal(reply.status, 422, JSON.stringify(reply.body));
            assert.deepEqual(reply.body, NOT_LOADED);
        }
        assert.deepEqual(recorder.statements.filter((sql) => /^\s*(DELETE|INSERT|UPDATE)\b/i.test(sql)), []);
        assert.equal(recorder.statements.filter((sql) => sql === 'ROLLBACK').length, 4);
        assert.equal(recorder.statements.includes('COMMIT'), false);
    } finally { recorder.restore(); }
    assert.deepEqual(await stored(month), kept);
    /* A head that is not named is "unchanged" too, and Antique is still on the default.
       The admin sends the rule back as it was shown, so the save goes through and the rule is kept. */
    const partial = await save({ ...old, slabBasis: { diamond: 'showroom_share' }, kittyBill: billRule() });
    assert.equal(partial.status, 200, JSON.stringify(partial.body));
    assert.deepEqual(await stored(month), kept);
    /* An admin's save that would change the rule, switch it off or clear it is refused whole. */
    for (const kittyBill of [billRule({ amount_diamond: 500 }), billRule({ min_share_pct: 49.99 }), billRule({ enabled: false }), null]) {
        const reply = await save({ ...old, slabBasis: OWN, kittyBill });
        assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], JSON.stringify(kittyBill));
    }
    assert.deepEqual(await stored(month), kept, 'not the rule, and not the basis sent with it either');

    /* Next month has nothing saved and shows this month's config, choices included. */
    const copied = await call(getIncentive, { query: { month: next } });
    assert.deepEqual([copied.body.source, copied.body.slabBasis, copied.body.kittyBill], ['last_month', SHARE, billRule({ base: 'final_price_with_tax' })]);
    /* The refused save writes no config. The month's header row in targets.schemes may exist afterwards: every
       targets save creates it before its transaction, and an empty one still reads as "nothing saved". */
    assert.deepEqual((await save(old, next)).body, NOT_LOADED, 'what the admin was shown cannot be dropped by a save that never saw it');
    assert.deepEqual(await stored(next), { slabs: [], rule: null });
    /* An admin's first save of the new month cannot drop last month's rule... */
    assert.deepEqual((await save({ ...old, slabBasis: OWN, kittyBill: null }, next)).body, SUPER_ADMIN_ONLY);
    assert.deepEqual(await stored(next), { slabs: [], rule: null });
    /* ...and with the rule as it was shown, the save carries that rule into the month unchanged. The basis is the admin's to choose. */
    const carried = await save({ ...old, slabBasis: OWN, kittyBill: copied.body.kittyBill }, next);
    assert.equal(carried.status, 200, JSON.stringify(carried.body));
    assert.deepEqual([carried.body.source, carried.body.slabBasis, carried.body.kittyBill], ['saved', OWN, billRule({ base: 'final_price_with_tax' })]);
    assert.deepEqual((await stored(next)).rule, billRule({ base: 'final_price_with_tax' }));
    /* A Super admin's explicit choice for the new month is accepted, and may differ from last month's. */
    const fresh = await save({ ...old, slabBasis: OWN, kittyBill: null }, next, superAdmin);
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
    assert.deepEqual([fresh.body.source, fresh.body.slabBasis, fresh.body.kittyBill], ['saved', OWN, null]);
    assert.equal((await save(old, next)).status, 200, 'with the month on the defaults the old payload is harmless again');
    assert.deepEqual(await stored(month), kept, 'last month is untouched');

    /* Switched off is still a stored rule; null clears it. Both are a Super admin's to do. */
    assert.equal((await save({ ...old, slabBasis: SHARE, kittyBill: billRule({ enabled: false }) }, month, superAdmin)).status, 200);
    assert.equal((await stored(month)).rule.enabled, false);
    assert.deepEqual((await save({ ...old, slabBasis: SHARE })).body, NOT_LOADED, 'a rule that is off would still be lost');
    const cleared = await save({ ...old, slabBasis: OWN, kittyBill: null }, month, superAdmin);
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.deepEqual(await stored(month), { slabs: [['diamond', 1, 'own_target'], ['diamond', 2, 'own_target'], ['kitty', 1, 'own_target']], rule: null });
    assert.equal((await save(old)).status, 200);

    /* Each change of only these two parts is on the month's history, with both states. */
    const trail = await snapshot(`SELECT e.before_state, e.after_state FROM audit.entity_change_events e JOIN targets.schemes sc ON sc.id = e.entity_id
        WHERE e.entity_type = 'incentive_config' AND sc.period_month = $1::date ORDER BY e.id`, [`${month}-01`]);
    assert.equal(trail.length, 4, 'first save, the two choices, the rule switched off, both cleared; saving the same again is not an edit');
    const basisOf = (state) => state.slabs.map((row) => [row.head_slug, row.tier, row.basis]);
    assert.deepEqual([basisOf(trail[1].before_state), trail[1].before_state.settings.kitty_bill],
        [[['diamond', 1, 'own_target'], ['diamond', 2, 'own_target'], ['kitty', 1, 'own_target']], null]);
    assert.deepEqual([basisOf(trail[1].after_state), trail[1].after_state.settings.kitty_bill], [kept.slabs, billRule({ base: 'final_price_with_tax' })]);
    assert.equal(trail[2].after_state.settings.kitty_bill.enabled, false);
    assert.deepEqual(trail[3].before_state, trail[2].after_state);
    assert.deepEqual([basisOf(trail[3].after_state), trail[3].after_state.settings.kitty_bill], [basisOf(trail[1].before_state), null]);
});

/* Owner 10-Oct-2026 ("muje aap option dedo UI me he Finalsales pricewithtxa se
   krna h ya MRPWITHTAX se"): the bill rule says what its share is measured
   against, "Bill value from". It is one more key of the rule, `base`:
   final_price_with_tax or mrp_with_tax. A rule without it is on the final
   sale price, as every rule saved before that day has been paid, and nothing
   is migrated. Being part of the rule, everything above holds for it: stored
   and returned with the rule, audited, a Super admin's alone, carried into
   next month. One thing is new. A page loaded before the release sends the
   rule without a base, and such a save must never put a month that is on MRP
   back on the final sale price: it is refused like any other save that never
   saw what it would replace. */
const FINAL_PRICE = 'final_price_with_tax', MRP = 'mrp_with_tax';
const BILL_RULE_KEYS = ['enabled', 'min_share_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as', 'base'];

test('PG: RSO incentive - "Bill value from" is stored in the rule, returned as stored and audited; a rule sent without it is the final sale price, and is refused where the month, or the month it copies, is on MRP; only a Super admin changes it, and an admin\'s save keeps the stored rule as it is', { skip }, async () => {
    const month = '2002-04', next = '2002-05';
    const storedRule = async (of) => (await snapshot(`SELECT t.kitty_bill FROM targets.incentive_settings t JOIN targets.schemes sc ON sc.id = t.scheme_id
        WHERE sc.period_month = $1::date`, [`${of}-01`]))[0]?.kitty_bill ?? null;
    const plan = (kittyBill) => ({
        settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
        slabs: { kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
        slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill,
    });
    /* Saved as the admin unless a Super admin is named. */
    const save = (kittyBill, of = month, user = admin) => call(saveIncentive, { user, body: { month: of, config: plan(kittyBill) } });
    const shown = async (of) => (await call(getIncentive, { query: { month: of } })).body;

    /* A page loaded before the release creates the rule: its payload has no base. That is the final sale price, and what is stored says so. */
    const created = await save(billRule(), month, superAdmin);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.deepEqual(created.body.kittyBill, billRule({ base: FINAL_PRICE }));
    assert.deepEqual(await storedRule(month), billRule({ base: FINAL_PRICE }));

    /* The rule as the 9-Oct-2026 release stored it: without the key. GET returns it as it is stored, and nothing migrates it. */
    await pool.query(`UPDATE targets.incentive_settings t SET kitty_bill = t.kitty_bill - 'base'::text
        FROM targets.schemes sc WHERE sc.id = t.scheme_id AND sc.period_month = $1::date`, [`${month}-01`]);
    assert.deepEqual((await shown(month)).kittyBill, billRule());
    /* An admin's page sends it back on the final sale price, naming it (the new page) or not (a page from before):
       saved with the rest of the page, and the stored rule stays exactly as it was, without the key. */
    for (const sent of [billRule({ base: FINAL_PRICE }), billRule()]) {
        const reply = await save(sent);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(await storedRule(month), billRule(), JSON.stringify(sent.base));
    }
    /* An admin cannot move it to MRP. */
    const refusedMrp = await save(billRule({ base: MRP }));
    assert.deepEqual([refusedMrp.status, refusedMrp.body], [403, SUPER_ADMIN_ONLY]);
    assert.deepEqual(await storedRule(month), billRule());

    /* A Super admin chooses MRP: stored whole, returned as stored. */
    const chosen = await save(billRule({ base: MRP }), month, superAdmin);
    assert.equal(chosen.status, 200, JSON.stringify(chosen.body));
    assert.deepEqual(chosen.body.kittyBill, billRule({ base: MRP }));
    const kept = await storedRule(month);
    assert.deepEqual(kept, billRule({ base: MRP }));
    assert.deepEqual(Object.keys(kept).sort(), [...BILL_RULE_KEYS].sort());

    /* A page loaded before the release: the rule without a base, as it is or with something else changed on it too.
       Refused for a Super admin and an admin alike, inside the transaction, rolled back, nothing written. */
    const recorder = recordStatements();
    try {
        for (const user of [superAdmin, admin]) {
            for (const sent of [billRule(), billRule({ enabled: false }), billRule({ amount_diamond: 500 })]) {
                const reply = await save(sent, month, user);
                assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], `${user.role}: ${JSON.stringify(sent)}`);
            }
        }
        assert.deepEqual(recorder.statements.filter((sql) => /^\s*(DELETE|INSERT|UPDATE)\b/i.test(sql)), []);
        assert.equal(recorder.statements.filter((sql) => sql === 'ROLLBACK').length, 6);
        assert.equal(recorder.statements.includes('COMMIT'), false);
    } finally { recorder.restore(); }
    assert.deepEqual(await storedRule(month), kept);

    /* An admin's page that shows MRP sends it back: saved, the rule kept. Sent back on the final sale price it is a change: refused. */
    assert.equal((await save(billRule({ base: MRP }))).status, 200);
    assert.deepEqual(await storedRule(month), kept);
    const refusedFinal = await save(billRule({ base: FINAL_PRICE }));
    assert.deepEqual([refusedFinal.status, refusedFinal.body], [403, SUPER_ADMIN_ONLY]);
    assert.deepEqual(await storedRule(month), kept);

    /* Next month has nothing saved and shows this month's rule, its base included. */
    const copied = await shown(next);
    assert.deepEqual([copied.source, copied.kittyBill], ['last_month', billRule({ base: MRP })]);
    /* A page from before the release cannot drop that base on the month's first save, whoever sends it... */
    for (const user of [superAdmin, admin]) assert.deepEqual((await save(billRule(), next, user)).body, NOT_LOADED, user.role);
    assert.equal(await storedRule(next), null);
    /* ...an admin cannot change it... */
    assert.deepEqual((await save(billRule({ base: FINAL_PRICE }), next)).body, SUPER_ADMIN_ONLY);
    assert.equal(await storedRule(next), null);
    /* ...and with the rule as it was shown, the admin's first save carries it into the month unchanged. */
    const carried = await save(copied.kittyBill, next);
    assert.equal(carried.status, 200, JSON.stringify(carried.body));
    assert.deepEqual([carried.body.source, carried.body.kittyBill], ['saved', billRule({ base: MRP })]);
    assert.deepEqual(await storedRule(next), billRule({ base: MRP }));

    /* A Super admin puts the month back on the final sale price: a choice that is made is accepted. */
    const back = await save(billRule({ base: FINAL_PRICE }), month, superAdmin);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual(await storedRule(month), billRule({ base: FINAL_PRICE }));
    /* On the final sale price a page from before the release is harmless again: it says what the month is on already. */
    assert.equal((await save(billRule(), month, superAdmin)).status, 200);
    assert.equal((await save(billRule())).status, 200);
    assert.deepEqual(await storedRule(month), billRule({ base: FINAL_PRICE }));
    assert.deepEqual(await storedRule(next), billRule({ base: MRP }), 'next month keeps its own choice');

    /* The base alone is an edit on the month's history, with both states: created, moved to MRP, moved back.
       The saves that sent the rule back unchanged are not edits. */
    const trail = await snapshot(`SELECT e.before_state, e.after_state FROM audit.entity_change_events e JOIN targets.schemes sc ON sc.id = e.entity_id
        WHERE e.entity_type = 'incentive_config' AND sc.period_month = $1::date ORDER BY e.id`, [`${month}-01`]);
    assert.deepEqual(trail.map((event) => [event.before_state.settings?.kitty_bill ?? null, event.after_state.settings.kitty_bill]), [
        [null, billRule({ base: FINAL_PRICE })],
        [billRule(), billRule({ base: MRP })],
        [billRule({ base: MRP }), billRule({ base: FINAL_PRICE })],
    ]);
    const { settings: movedFrom, ...restBefore } = trail[2].before_state, { settings: movedTo, ...restAfter } = trail[2].after_state;
    assert.deepEqual(restAfter, restBefore, 'nothing but the rule changed');
    assert.deepEqual({ ...movedTo, kitty_bill: { ...movedTo.kitty_bill, base: MRP } }, movedFrom, 'and in the rule nothing but the base');
});

/* Owner 10-Oct-2026 midday ("agar 50000 sls value h or invoice amount 100000
   ya usse jayda h to hum usko 25,50,100 wala incenitve denge ... invoice
   amount >= sls*2"): the bill rule is redefined. A bill qualifies when its
   invoice amount is a set multiple of the SLS amount paid on it, or more. A
   rule on that method says so, `method: 'sls_upsell'`, and holds
   `min_multiple` in place of the share and the base. A rule without a method
   is a discount-share rule, saved before that day: nothing is migrated, and
   everything above holds for it unchanged. Being part of the rule, the method
   and the multiple are stored and returned with it, audited, a Super admin's
   alone and carried into next month. And as with the base: a page loaded
   before the release sends the rule without a method, and such a save must
   never put a month that is by upsell back on the discount share. */
const UPSELL = 'sls_upsell';
const UPSELL_RULE_KEYS = ['enabled', 'method', 'min_multiple', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'];
const upsellRule = (over = {}) => ({ enabled: true, method: UPSELL, min_multiple: 2, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: { ...BILL_RULE.mix }, others_as: 'ignore', ...over });

test('PG: RSO incentive - a rule by upsell is stored and returned whole, with no share and no base, and audited; a rule sent without a method is refused where the month, or the month it copies, is by upsell; only a Super admin sets or changes it and an admin\'s save keeps it; a Super admin moves a discount-share month to it from either base, and no page from before moves it back', { skip }, async () => {
    const month = '2002-07', next = '2002-08';
    const storedRule = async (of) => (await snapshot(`SELECT t.kitty_bill FROM targets.incentive_settings t JOIN targets.schemes sc ON sc.id = t.scheme_id
        WHERE sc.period_month = $1::date`, [`${of}-01`]))[0]?.kitty_bill ?? null;
    const plan = (kittyBill) => ({
        settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
        slabs: { kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
        slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill,
    });
    /* Saved as the admin unless a Super admin is named. */
    const save = (kittyBill, of = month, user = admin) => call(saveIncentive, { user, body: { month: of, config: plan(kittyBill) } });
    const shown = async (of) => (await call(getIncentive, { query: { month: of } })).body;
    /* The rule as a page loaded before the release sends it: with its base (the page of the morning), or without (the page of 9-Oct-2026). */
    const OLD_PAGES = [billRule({ base: MRP }), billRule({ base: FINAL_PRICE }), billRule()];

    /* An admin cannot create the rule; a Super admin can. Numbers arrive as typed; a share and a base the form no longer has are not stored. */
    const refusedCreate = await save(upsellRule());
    assert.deepEqual([refusedCreate.status, refusedCreate.body], [403, SUPER_ADMIN_ONLY]);
    assert.equal(await storedRule(month), null);
    const created = await save(upsellRule({ min_multiple: ' 2 ', amount_diamond: '100', min_share_pct: 50, base: MRP, note: 'x' }), month, superAdmin);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.deepEqual(created.body.kittyBill, upsellRule());
    const kept = await storedRule(month);
    assert.deepEqual(kept, upsellRule());
    assert.deepEqual(Object.keys(kept).sort(), [...UPSELL_RULE_KEYS].sort(), 'no share and no base');
    assert.deepEqual((await shown(month)).kittyBill, upsellRule(), 'GET returns the rule as stored');

    /* An admin's page sends it back as shown: saved with the rest of the page, the rule kept. Any change to it is refused whole. */
    assert.equal((await save(upsellRule())).status, 200);
    assert.deepEqual(await storedRule(month), kept);
    for (const changed of [upsellRule({ min_multiple: 3 }), upsellRule({ min_multiple: 1.99 }), upsellRule({ enabled: false }), upsellRule({ amount_diamond: 500 }), null]) {
        const reply = await save(changed);
        assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], JSON.stringify(changed));
    }
    assert.deepEqual(await storedRule(month), kept);

    /* A page loaded before the release: the rule without a method, as it was or with something else changed on it
       too. Refused for a Super admin and an admin alike, inside the transaction, rolled back, nothing written. */
    const recorder = recordStatements();
    try {
        for (const user of [superAdmin, admin]) {
            for (const sent of [...OLD_PAGES, billRule({ base: MRP, enabled: false }), billRule({ base: MRP, amount_diamond: 500 })]) {
                const reply = await save(sent, month, user);
                assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], `${user.role}: ${JSON.stringify(sent)}`);
            }
        }
        assert.deepEqual(recorder.statements.filter((sql) => /^\s*(DELETE|INSERT|UPDATE)\b/i.test(sql)), []);
        assert.equal(recorder.statements.filter((sql) => sql === 'ROLLBACK').length, 10);
        assert.equal(recorder.statements.includes('COMMIT'), false);
    } finally { recorder.restore(); }
    assert.deepEqual(await storedRule(month), kept);

    /* A Super admin changes the multiple: stored whole, returned as stored. */
    const raised = await save(upsellRule({ min_multiple: 3 }), month, superAdmin);
    assert.equal(raised.status, 200, JSON.stringify(raised.body));
    assert.deepEqual([raised.body.kittyBill, await storedRule(month)], [upsellRule({ min_multiple: 3 }), upsellRule({ min_multiple: 3 })]);

    /* Next month has nothing saved and shows this month's rule, method and multiple included. */
    const copied = await shown(next);
    assert.deepEqual([copied.source, copied.kittyBill], ['last_month', upsellRule({ min_multiple: 3 })]);
    /* A page from before the release cannot undo it on the month's first save, whoever sends it... */
    for (const user of [superAdmin, admin]) for (const sent of OLD_PAGES) assert.deepEqual((await save(sent, next, user)).body, NOT_LOADED, `${user.role}: ${sent.base}`);
    assert.equal(await storedRule(next), null);
    /* ...an admin cannot change it... */
    assert.deepEqual((await save(upsellRule({ min_multiple: 2 }), next)).body, SUPER_ADMIN_ONLY);
    assert.equal(await storedRule(next), null);
    /* ...and with the rule as it was shown, the admin's first save carries it into the month unchanged. */
    const carried = await save(copied.kittyBill, next);
    assert.equal(carried.status, 200, JSON.stringify(carried.body));
    assert.deepEqual([carried.body.source, carried.body.kittyBill, await storedRule(next)], ['saved', upsellRule({ min_multiple: 3 }), upsellRule({ min_multiple: 3 })]);

    /* Moving a month that was saved on the discount share, as October 2026 was. From MRP and from the final sale
       price: an admin cannot, a Super admin's save is taken (a rule by upsell has no base to have left out), and
       what is stored is the new rule whole. After that no page from before moves the month back. */
    for (const [of, saved] of [['2002-10', billRule({ base: MRP })], ['2002-12', billRule({ base: FINAL_PRICE })]]) {
        assert.equal((await save(saved, of, superAdmin)).status, 200);
        assert.deepEqual(await storedRule(of), saved);
        assert.deepEqual((await save(upsellRule(), of)).body, SUPER_ADMIN_ONLY, `${of}: an admin cannot move the month`);
        assert.deepEqual(await storedRule(of), saved);
        const moved = await save(upsellRule(), of, superAdmin);
        assert.equal(moved.status, 200, `${of}: ${JSON.stringify(moved.body)}`);
        assert.deepEqual([moved.body.kittyBill, await storedRule(of)], [upsellRule(), upsellRule()], of);
        for (const user of [superAdmin, admin]) assert.deepEqual((await save(saved, of, user)).body, NOT_LOADED, `${of}: ${user.role}`);
        assert.deepEqual(await storedRule(of), upsellRule());
    }
    /* Clearing the rule is a choice that is made: a Super admin's null is taken. With no rule in effect a page from
       before is harmless again, and what it sends is a discount-share rule, stored as it always was. */
    assert.equal((await save(null, '2002-12', superAdmin)).status, 200);
    assert.equal(await storedRule('2002-12'), null);
    assert.equal((await save(billRule(), '2002-12', superAdmin)).status, 200);
    assert.deepEqual(await storedRule('2002-12'), billRule({ base: FINAL_PRICE }));

    /* The method and the multiple are edits on the month's history, with both states: created, then raised to 3.
       The saves that sent the rule back unchanged, and the refused ones, are not on it. */
    const trail = await snapshot(`SELECT e.before_state, e.after_state FROM audit.entity_change_events e JOIN targets.schemes sc ON sc.id = e.entity_id
        WHERE e.entity_type = 'incentive_config' AND sc.period_month = $1::date ORDER BY e.id`, [`${month}-01`]);
    assert.deepEqual(trail.map((event) => [event.before_state.settings?.kitty_bill ?? null, event.after_state.settings.kitty_bill]), [
        [null, upsellRule()],
        [upsellRule(), upsellRule({ min_multiple: 3 })],
    ]);
    /* And so is the move off the discount share: the old rule whole before, the new rule whole after. */
    const movedTrail = await snapshot(`SELECT e.before_state, e.after_state FROM audit.entity_change_events e JOIN targets.schemes sc ON sc.id = e.entity_id
        WHERE e.entity_type = 'incentive_config' AND sc.period_month = '2002-10-01'::date ORDER BY e.id`);
    assert.deepEqual(movedTrail.map((event) => [event.before_state.settings?.kitty_bill ?? null, event.after_state.settings.kitty_bill]), [
        [null, billRule({ base: MRP })],
        [billRule({ base: MRP }), upsellRule()],
    ]);
});

/* Owner 10-Oct-2026 afternoon ("muje upsell pr dena h ab yaha
   (Invoice_Amt-SLS)/Invoice_Amt: if Value Get >=50% usko dena h 25,50,100
   wala samjhe ab ye final h"): the rule is said in the owner's own formula.
   It is stored as an upsell %, `method: 'sls_upsell'` with `min_upsell_pct`,
   and with no multiple, share or base. A rule saved by the release of that
   midday holds `min_multiple` and no `min_upsell_pct`: it stays a rule by
   multiple, nothing is migrated, and everything above holds for it
   unchanged. Being part of the rule, the % is stored and returned with it,
   audited, a Super admin's alone and carried into next month. And as with
   the base and the method: a page loaded before the release sends the rule
   with its multiple and no %, and such a save must never put a month that is
   by upsell % back on a multiple. */
const PCT_RULE_KEYS = ['enabled', 'method', 'min_upsell_pct', 'amount_gold_plain', 'amount_antique', 'amount_diamond', 'mix', 'others_as'];
const pctRule = (over = {}) => ({ enabled: true, method: UPSELL, min_upsell_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
    mix: { ...BILL_RULE.mix }, others_as: 'ignore', ...over });

test('PG: RSO incentive - a rule by upsell % is stored and returned whole, with no multiple, share or base, and audited; a rule by multiple, or one without a method, is refused where the month, or the month it copies, is by upsell %; only a Super admin sets or changes it and an admin\'s save keeps it; a Super admin stores a month saved on a multiple or on the discount share as an upsell %, and no page from before moves it back', { skip }, async () => {
    const month = '2003-04', next = '2003-05';
    const storedRule = async (of) => (await snapshot(`SELECT t.kitty_bill FROM targets.incentive_settings t JOIN targets.schemes sc ON sc.id = t.scheme_id
        WHERE sc.period_month = $1::date`, [`${of}-01`]))[0]?.kitty_bill ?? null;
    const plan = (kittyBill) => ({
        settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
        slabs: { kitty: [{ threshold_pct: 0, rate: 3, rate_type: 'pct' }] }, tagBonuses: [], gates: [], specialTags: [],
        slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill,
    });
    /* Saved as the admin unless a Super admin is named. */
    const save = (kittyBill, of = month, user = admin) => call(saveIncentive, { user, body: { month: of, config: plan(kittyBill) } });
    const shown = async (of) => (await call(getIncentive, { query: { month: of } })).body;
    /* The rule as a page loaded before the release sends it: by multiple (the page of the midday of 10-Oct-2026), or
       without a method (the pages before that). */
    const OLD_PAGES = [upsellRule(), upsellRule({ min_multiple: 3 }), billRule({ base: MRP }), billRule()];

    /* An admin cannot create the rule; a Super admin can. Numbers arrive as typed; a multiple, a share and a base the form no longer has are not stored. */
    const refusedCreate = await save(pctRule());
    assert.deepEqual([refusedCreate.status, refusedCreate.body], [403, SUPER_ADMIN_ONLY]);
    assert.equal(await storedRule(month), null);
    const created = await save(pctRule({ min_upsell_pct: ' 50 ', amount_diamond: '100', min_multiple: 2, min_share_pct: 50, base: MRP, note: 'x' }), month, superAdmin);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.deepEqual(created.body.kittyBill, pctRule());
    const kept = await storedRule(month);
    assert.deepEqual(kept, pctRule());
    assert.deepEqual(Object.keys(kept).sort(), [...PCT_RULE_KEYS].sort(), 'no multiple, no share and no base');
    assert.deepEqual((await shown(month)).kittyBill, pctRule(), 'GET returns the rule as stored');

    /* An admin's page sends it back as shown: saved with the rest of the page, the rule kept. Any change to it is refused whole. */
    assert.equal((await save(pctRule())).status, 200);
    assert.deepEqual(await storedRule(month), kept);
    for (const changed of [pctRule({ min_upsell_pct: 60 }), pctRule({ min_upsell_pct: 49.99 }), pctRule({ enabled: false }), pctRule({ amount_diamond: 500 }), null]) {
        const reply = await save(changed);
        assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], JSON.stringify(changed));
    }
    assert.deepEqual(await storedRule(month), kept);

    /* A page loaded before the release: the rule by multiple, as it was or switched off, or with no method at all.
       Refused for a Super admin and an admin alike, inside the transaction, rolled back, nothing written. */
    const recorder = recordStatements();
    try {
        for (const user of [superAdmin, admin]) {
            for (const sent of [...OLD_PAGES, upsellRule({ enabled: false })]) {
                const reply = await save(sent, month, user);
                assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], `${user.role}: ${JSON.stringify(sent)}`);
            }
        }
        assert.deepEqual(recorder.statements.filter((sql) => /^\s*(DELETE|INSERT|UPDATE)\b/i.test(sql)), []);
        assert.equal(recorder.statements.filter((sql) => sql === 'ROLLBACK').length, 10);
        assert.equal(recorder.statements.includes('COMMIT'), false);
    } finally { recorder.restore(); }
    assert.deepEqual(await storedRule(month), kept);

    /* A Super admin changes the %: stored whole, returned as stored. */
    const raised = await save(pctRule({ min_upsell_pct: 60 }), month, superAdmin);
    assert.equal(raised.status, 200, JSON.stringify(raised.body));
    assert.deepEqual([raised.body.kittyBill, await storedRule(month)], [pctRule({ min_upsell_pct: 60 }), pctRule({ min_upsell_pct: 60 })]);

    /* Next month has nothing saved and shows this month's rule, its % included. */
    const copied = await shown(next);
    assert.deepEqual([copied.source, copied.kittyBill], ['last_month', pctRule({ min_upsell_pct: 60 })]);
    /* A page from before the release cannot undo it on the month's first save, whoever sends it... */
    for (const user of [superAdmin, admin]) for (const sent of OLD_PAGES) assert.deepEqual((await save(sent, next, user)).body, NOT_LOADED, `${user.role}: ${JSON.stringify(sent)}`);
    assert.equal(await storedRule(next), null);
    /* ...an admin cannot change it... */
    assert.deepEqual((await save(pctRule({ min_upsell_pct: 50 }), next)).body, SUPER_ADMIN_ONLY);
    assert.equal(await storedRule(next), null);
    /* ...and with the rule as it was shown, the admin's first save carries it into the month unchanged. */
    const carried = await save(copied.kittyBill, next);
    assert.equal(carried.status, 200, JSON.stringify(carried.body));
    assert.deepEqual([carried.body.source, carried.body.kittyBill, await storedRule(next)], ['saved', pctRule({ min_upsell_pct: 60 }), pctRule({ min_upsell_pct: 60 })]);

    /* Storing a month's rule as an upsell %, from each shape a month was saved in: a multiple of 2 (as the midday
       release saved one), another multiple, the discount share. An admin cannot, not even a multiple of 2 as 50%,
       which pay the same bills; a Super admin's save is taken, and what is stored is the new rule whole. After
       that no page from before moves the month back. */
    for (const [of, saved] of [['2003-07', upsellRule()], ['2003-09', upsellRule({ min_multiple: 3 })], ['2003-11', billRule({ base: MRP })]]) {
        assert.equal((await save(saved, of, superAdmin)).status, 200);
        assert.deepEqual(await storedRule(of), saved);
        assert.deepEqual((await save(pctRule(), of)).body, SUPER_ADMIN_ONLY, `${of}: an admin cannot store the month's rule as an upsell %`);
        assert.deepEqual(await storedRule(of), saved);
        const moved = await save(pctRule(), of, superAdmin);
        assert.equal(moved.status, 200, `${of}: ${JSON.stringify(moved.body)}`);
        assert.deepEqual([moved.body.kittyBill, await storedRule(of)], [pctRule(), pctRule()], of);
        for (const user of [superAdmin, admin]) assert.deepEqual((await save(saved, of, user)).body, NOT_LOADED, `${of}: ${user.role}`);
        assert.deepEqual(await storedRule(of), pctRule());
    }
    /* Clearing the rule is a choice that is made: a Super admin's null is taken. With no rule in effect a page of
       the midday is harmless again, and what it sends is a rule by multiple, stored as that release stored it. */
    assert.equal((await save(null, '2003-11', superAdmin)).status, 200);
    assert.equal(await storedRule('2003-11'), null);
    assert.equal((await save(upsellRule(), '2003-11', superAdmin)).status, 200);
    assert.deepEqual(await storedRule('2003-11'), upsellRule());

    /* The % is an edit on the month's history, with both states: created, then raised to 60. The saves that sent the
       rule back unchanged, and the refused ones, are not on it. */
    const trail = await snapshot(`SELECT e.before_state, e.after_state FROM audit.entity_change_events e JOIN targets.schemes sc ON sc.id = e.entity_id
        WHERE e.entity_type = 'incentive_config' AND sc.period_month = $1::date ORDER BY e.id`, [`${month}-01`]);
    assert.deepEqual(trail.map((event) => [event.before_state.settings?.kitty_bill ?? null, event.after_state.settings.kitty_bill]), [
        [null, pctRule()],
        [pctRule(), pctRule({ min_upsell_pct: 60 })],
    ]);
    /* And so is storing a multiple as an upsell %: the old rule whole before, the new rule whole after. */
    const movedTrail = await snapshot(`SELECT e.before_state, e.after_state FROM audit.entity_change_events e JOIN targets.schemes sc ON sc.id = e.entity_id
        WHERE e.entity_type = 'incentive_config' AND sc.period_month = '2003-07-01'::date ORDER BY e.id`);
    assert.deepEqual(movedTrail.map((event) => [event.before_state.settings?.kitty_bill ?? null, event.after_state.settings.kitty_bill]), [
        [null, upsellRule()],
        [upsellRule(), pctRule()],
    ]);
});

/* ───────────────────────── stubbed database ───────────────────────── */

test('config saves that do not carry the loaded configuration are 422 before any database call', async () => {
    const calls = await withoutDatabase(async () => {
        const month = '2001-09';
        for (const [controller, extra] of [[saveStaffIncentive, { staff_class: 'store_manager' }], [saveScoring, { staff_class: 'rso' }], [saveIncentive, {}]]) {
            for (const config of [undefined, null, [], 'config', 0]) {
                const reply = await call(controller, { body: { month, ...extra, ...(config === undefined ? {} : { config }) } });
                assert.equal(reply.status, 422);
                assert.deepEqual(reply.body, { message: 'Load the saved configuration before saving.', code: 'CONFIG_NOT_LOADED' });
            }
        }
        const staffSlabs = { sale: [], diamond: [], antique: [], kitty: [] };
        for (const [controller, body] of [
            [saveStaffIncentive, { staff_class: 'store_manager', config: { slabs: staffSlabs } }],                               // no staff_class
            [saveStaffIncentive, { staff_class: 'store_manager', config: { staff_class: 'store_manager', slabs: { sale: [] } } }], // heads missing
            [saveScoring, { staff_class: 'rso', config: { staff_class: 'rso', params: [], slabs: [], manual: {} } }],              // no showroom_off
            [saveIncentive, { config: { settings: {}, slabs: {}, tagBonuses: [], specialTags: [] } }],                            // no gates
        ]) {
            const reply = await call(controller, { body: { month, ...body } });
            assert.equal(reply.status, 422, JSON.stringify(reply.body));
            assert.equal(reply.body.code, 'CONFIG_NOT_LOADED');
        }
        const mismatch = await call(saveScoring, { body: { month, staff_class: 'floor_manager',
            config: { staff_class: 'store_manager', params: [], slabs: [], showroom_off: [], manual: {} } } });
        assert.equal(mismatch.status, 422);
        assert.equal(mismatch.body.code, 'STAFF_CLASS_MISMATCH');
    });
    assert.equal(calls, 0);
});

test('non-numeric target, incentive and scoring inputs are refused naming the row before any write', async () => {
    const query = pool.query, connect = pool.connect;
    let blocked = 0;
    try {
        pool.query = async (sql) => {
            // RSO identity maps are read-only lookups; nothing else may run.
            if (/FROM hr\.employees/.test(sql) || /FROM core\.branches/.test(sql)) return { rows: [] };
            blocked++; throw new Error('Database must not be used');
        };
        pool.connect = async () => { blocked++; throw new Error('No transaction may start'); };
        const expect400 = async (controller, body, expected) => {
            const reply = await call(controller, { body: { month: '2001-08', ...body } });
            assert.equal(reply.status, 400, JSON.stringify(reply.body));
            for (const [key, value] of Object.entries(expected)) assert.deepEqual(reply.body[key], value, key);
        };
        await expect400(saveStore, { rows: [{ branch_id: 1, head_slug: 'sale', param: 10 }, { branch_id: 1, head_slug: 'diamond', param: Number.NaN }] },
            { code: 'INVALID_TARGET_INPUT', row: 2, branch_id: 1, head_slug: 'diamond', field: 'param' });
        await expect400(saveStore, { rows: [{ branch_id: 1, head_slug: 'sale', param: 1e12 }] }, { message: 'Row 1 (showroom 1 · sale): target value is too large.' });
        await expect400(saveStore, { rows: ['sale'] }, { message: 'Row 1 is not a showroom target row.' });
        await expect400(saveRso, { rows: [{ emp_code: '301', salary: {} }] }, { row: 1, emp_code: '301', field: 'salary' });
        await expect400(saveRso, { rows: [{ emp_code: '301', salary: 1, heads: { sale: 6 } }] }, { field: 'heads' });
        await expect400(saveRso, { rows: [{ emp_code: '301', salary: 1, branch_id: 'B' }] }, { field: 'branch_id' });

        const staff = { staff_class: 'floor_manager', slabs: { sale: [], diamond: [], antique: [], kitty: [{ threshold_pct: '80%', rate: 1 }] } };
        await expect400(saveStaffIncentive, { staff_class: 'floor_manager', config: staff }, { list: 'slabs', head_slug: 'kitty', row: 1, field: 'threshold_pct' });
        await expect400(saveStaffIncentive, { staff_class: 'floor_manager', config: staff, expected_version: 42 }, { code: 'INVALID_CONFIG_VERSION' });
        // Below 10^6 but rounds to 1000000.00000000 in threshold_pct NUMERIC(14,8): a 400 naming the slab, not a 500.
        await expect400(saveStaffIncentive, { staff_class: 'floor_manager', config: { ...staff, slabs: { ...staff.slabs, kitty: [{ threshold_pct: 999999.999999999, rate: 1 }] } } },
            { message: 'Kitty slab 1: threshold is too large.', list: 'slabs', head_slug: 'kitty', row: 1, field: 'threshold_pct' });
        await expect400(saveRso, { rows: [{ emp_code: '301', salary: 999999999999.995 }] }, { message: 'Row 1 (emp code 301): salary is too large.', field: 'salary' });

        const scoring = { staff_class: 'rso', params: [{ label: 'Audit', param_key: 'audit', weightage: '5' }], slabs: [], showroom_off: [], manual: { audit: { 4: 'high' } } };
        await expect400(saveScoring, { staff_class: 'rso', config: scoring }, { list: 'manual', param_key: 'audit', branch_id: 4, field: 'value' });
        await expect400(saveScoring, { staff_class: 'rso', config: { ...scoring, manual: {}, showroom_off: ['north'] } }, { list: 'showroom_off', field: 'branch_id' });
        await expect400(saveScoring, { staff_class: 'rso', config: { ...scoring, manual: {}, params: [{ label: 'A', param_key: 'k' }, { label: 'B', param_key: 'k' }] } },
            { list: 'params', row: 2, field: 'param_key' });
        await expect400(saveScoring, { staff_class: 'rso', config: { ...scoring, manual: {}, slabs: [{ up_to_pct: 90, payout_pct: 'ninety' }] } },
            { list: 'slabs', row: 1, field: 'payout_pct' });

        const incentive = { settings: {}, slabs: { kitty: [] }, gates: [], specialTags: [],
            tagBonuses: [{ head_slug: 'diamond', tag_threshold: 40000, bonus_pct: 0.5, min_tier: 1.5 }] };
        await expect400(saveIncentive, { config: incentive }, { list: 'tagBonuses', row: 1, field: 'min_tier' });
        await expect400(saveIncentive, { config: { ...incentive, tagBonuses: [], settings: { kitty_negative_deduct_pct: 'ten' } } },
            { list: 'settings', field: 'kitty_negative_deduct_pct' });
        await expect400(saveIncentive, { config: { ...incentive, tagBonuses: [], gates: [{ head_slug: 'kitty', gate_metric: 'collection', threshold_pct: 'x' }] } },
            { list: 'gates', row: 1, field: 'threshold_pct' });
        assert.equal(blocked, 0);
    } finally { pool.query = query; pool.connect = connect; }
});

test('showroom targets keep OQ-16 math: negative and over-100% values save, blank counts as 0, skipped rows are listed', async () => {
    const query = pool.query, connect = pool.connect;
    const inserts = [];
    try {
        pool.query = async (sql) => {
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 7, status: 'draft' }] };
            if (/INSERT INTO targets\.heads/.test(sql)) return { rows: [] };
            if (/FROM targets\.store_targets st/.test(sql)) return { rows: [] };
            throw new Error('Unexpected showroom target query');
        };
        pool.connect = async () => ({
            query: async (sql, values = []) => {
                if (/INSERT INTO targets\.store_targets/.test(sql)) inserts.push(values);
                return { rows: [] };
            },
            release() {},
        });
        const reply = await call(saveStore, { user: { role: 'branch_manager', branch_ids: [1], sub: 2, account_type: 'employee' }, body: { month: '2001-05', rows: [
            { branch_id: 1, head_slug: 'sale', param: -100 },
            { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: 150 },
            { branch_id: 1, head_slug: 'kitty', param: '  ' },
            { branch_id: 2, head_slug: 'sale', param: 5 },
            { head_slug: 'sale', param: 5 },
            { branch_id: 1, head_slug: '', param: 5 },
        ] } });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(inserts, [
            [7, 1, 'sale', 1, 'absolute', -100, null],
            [7, 1, 'diamond', 1, 'ratio_of_total_sale', 150, null],
            [7, 1, 'kitty', 1, 'absolute', 0, null],
        ]);
        assert.deepEqual(reply.body.skipped, [
            { row: 4, branch_id: 2, head_slug: 'sale', reason: 'out_of_scope' },
            { row: 5, branch_id: null, head_slug: 'sale', reason: 'missing_showroom' },
            { row: 6, branch_id: 1, head_slug: null, reason: 'missing_head' },
        ]);
    } finally { pool.query = query; pool.connect = connect; }
});

test('Kitty cut-off saves need the loaded list, the fingerprint and whole numbers, before any database call', async () => {
    const fingerprint = 'f'.repeat(64);
    const calls = await withoutDatabase(async () => {
        const expectReply = async (body, status, expected) => {
            const reply = await call(saveConfig, { body: { month: '2001-10', ...body } });
            assert.equal(reply.status, status, JSON.stringify(reply.body));
            for (const [key, value] of Object.entries(expected)) assert.deepEqual(reply.body[key], value, key);
        };
        await expectReply({ month: '2001-13', same: 6, perScheme: [], expected_fingerprint: fingerprint }, 400, { code: 'INVALID_MONTH' });
        for (const body of [
            { same: 6, perScheme: { BDN: 8 }, expected_fingerprint: fingerprint },
            { same: 6, perScheme: [] },
            { same: 6, perScheme: [], expected_fingerprint: '  ' },
        ]) await expectReply(body, 422, { code: 'CUTOFFS_NOT_LOADED', message: 'Load the saved cut-offs before saving.' });
        for (const same of ['six', true, Number.NaN, Infinity, '6 instalments', [6]]) {
            await expectReply({ same, perScheme: [], expected_fingerprint: fingerprint }, 400, { field: 'same', message: '"Same for all" must be a number.' });
        }
        await expectReply({ same: 40000, perScheme: [], expected_fingerprint: fingerprint }, 400, { field: 'same', message: '"Same for all" is too large.' });
        await expectReply({ same: '6', perScheme: [{ scheme_name: 'YGS 12', prematured_inst_no: 'seven' }], expected_fingerprint: fingerprint }, 400,
            { row: 1, scheme_name: 'YGS 12', field: 'prematured_inst_no', message: 'YGS 12: pre-matured instalment no. must be a number.' });
        await expectReply({ same: 6, perScheme: [{ scheme_name: '*', prematured_inst_no: 6 }], expected_fingerprint: fingerprint }, 400, { row: 1, field: 'scheme_name' });
        await expectReply({ same: 6, perScheme: ['BDN'], expected_fingerprint: fingerprint }, 400, { row: 1, field: 'scheme_name' });
        await expectReply({ same: 6, perScheme: [{ scheme_name: 'BDN', prematured_inst_no: 8 }, { scheme_name: ' BDN ', prematured_inst_no: 9 }], expected_fingerprint: fingerprint }, 400,
            { row: 2, scheme_name: 'BDN', field: 'scheme_name' });
    });
    assert.equal(calls, 0);
});

test('a stale Kitty fingerprint answers 409 with the latest cut-offs and issues no delete (stubbed database)', async () => {
    const query = pool.query, connect = pool.connect;
    const statements = [];
    const rows = [{ scheme_name: '*', prematured_inst_no: 6 }, { scheme_name: 'BDN 20', prematured_inst_no: 8 }];
    try {
        pool.query = async (sql) => {
            if (/CREATE SCHEMA|CREATE TABLE/.test(sql)) return { rows: [] };
            if (/FROM kitty\.scheme_cutoffs WHERE period_month/.test(sql)) return { rows };
            throw new Error('Unexpected Kitty query');
        };
        pool.connect = async () => ({
            query: async (sql) => { statements.push(sql); return /SELECT scheme_name/.test(sql) ? { rows } : { rows: [] }; },
            release() {},
        });
        const reply = await call(saveConfig, { body: { month: '2001-06', same: 7, perScheme: [], expected_fingerprint: cutoffFingerprint('2001-06', []) } });
        assert.equal(reply.status, 409);
        assert.equal(reply.body.code, 'CUTOFFS_CHANGED');
        assert.deepEqual(reply.body.latest, { month: '2001-06', default: 6, perScheme: { 'BDN 20': 8 }, fingerprint: cutoffFingerprint('2001-06', rows) });
        assert.equal(statements.some((sql) => /\b(DELETE|INSERT)\b/.test(sql)), false);
        assert.ok(statements.includes('ROLLBACK'));
        assert.equal(cutoffFingerprint('2001-06', [...rows].reverse()), cutoffFingerprint('2001-06', rows), 'row order never changes the fingerprint');
        assert.notEqual(cutoffFingerprint('2001-07', rows), cutoffFingerprint('2001-06', rows));
    } finally { pool.query = query; pool.connect = connect; }
});

test('Kitty backfill validates the range before anything starts', async () => {
    const calls = await withoutDatabase(async () => {
        const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
        const [year, month] = now.split('-').map(Number);
        const next = month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
        for (const [body, message] of [
            [{ fromMonth: '2026-13', toMonth: '2026-01' }, 'Invalid month range — use YYYY-MM.'],
            [{ fromMonth: '0000-01', toMonth: '0000-02' }, 'Invalid month range — use YYYY-MM.'],
            [{ fromMonth: '2025-06', toMonth: '2025-05' }, 'The From month must be on or before the To month.'],
            [{ fromMonth: now, toMonth: next }, 'Backfill months cannot be in the future.'],
            [{ fromMonth: '2023-01', toMonth: '2025-01' }, 'Backfill at most 24 months at a time (this range is 25 months).'],
        ]) {
            const reply = await call(startBackfill, { body });
            assert.equal(reply.status, 400);
            assert.equal(reply.body.message, message);
        }
    });
    assert.equal(calls, 0);
});

test('Kitty controller answers database failures with a fixed message and logs only the code', async () => {
    const query = pool.query, error = console.error;
    const logs = [];
    try {
        console.error = (...args) => { logs.push(args.map(String).join(' ')); };
        pool.query = async () => { throw Object.assign(new Error('relation "kitty.fixture_private_table" does not exist'), { code: '42P01' }); };
        const reply = await call(getConfig, { query: { month: '2001-07' } });
        assert.equal(reply.status, 500);
        assert.deepEqual(reply.body, { message: 'Kitty operation failed. Try again.' });
        assert.ok(logs.some((line) => line.includes('42P01')));
        assert.equal(logs.some((line) => /fixture_private_table|relation/.test(line)), false);
    } finally { pool.query = query; console.error = error; }
});

test('"too large" follows Postgres rounding of the text node-pg sends; Kitty cut-offs keep today\'s clamp and list what changed', () => {
    const threshold = { precision: 14, scale: 8 };   // NUMERIC(14,8)
    for (const [value, fits] of [
        [999999.99999999, true], [-999999.99999999, true], [999999.999999994, true], [99999.999999999, true], [0, true], [1e-7, true],
        [999999.999999995, false], [999999.999999999, false], [-999999.999999999, false], [1000000, false], [1e21, false],
    ]) assert.equal(fitsColumn(value, threshold), fits, String(value));
    assert.equal(fitsColumn(32767, 32768), true);
    assert.equal(fitsColumn(32768, 32768), false);

    const input = normaliseCutoffInput({ same: '', expectedFingerprint: ' f ', perScheme: [
        { scheme_name: 'A', prematured_inst_no: 0 }, { scheme_name: 'B', prematured_inst_no: -2 },
        { scheme_name: 'C', prematured_inst_no: ' 7.9 ' }, { scheme_name: 'D', prematured_inst_no: null },
        { scheme_name: 'E', prematured_inst_no: 8 }, { scheme_name: 'F', prematured_inst_no: '1e1' }, { scheme_name: 'G', prematured_inst_no: 0.5 },
    ] });
    assert.equal(input.same, DEFAULT_CUTOFF);
    assert.equal(input.expectedFingerprint, 'f');
    assert.deepEqual(input.overrides.map((o) => [o.scheme_name, o.prematured_inst_no]),
        [['A', DEFAULT_CUTOFF], ['B', 1], ['C', 7], ['D', DEFAULT_CUTOFF], ['E', 8], ['F', 10], ['G', 1]]);
    assert.deepEqual(input.adjusted, [
        { field: 'same', sent: '', saved: DEFAULT_CUTOFF },
        { row: 1, scheme_name: 'A', field: 'prematured_inst_no', sent: 0, saved: DEFAULT_CUTOFF },
        { row: 2, scheme_name: 'B', field: 'prematured_inst_no', sent: -2, saved: 1 },
        { row: 3, scheme_name: 'C', field: 'prematured_inst_no', sent: ' 7.9 ', saved: 7 },
        { row: 4, scheme_name: 'D', field: 'prematured_inst_no', sent: null, saved: DEFAULT_CUTOFF },
        { row: 7, scheme_name: 'G', field: 'prematured_inst_no', sent: 0.5, saved: 1 },
    ]);
});

test('a new scoring parameter gets a key that no typed key, generated key or kept manual value uses', async () => {
    const query = pool.query, connect = pool.connect;
    const cards = [];
    try {
        pool.query = async (sql) => {
            if (/CREATE TABLE IF NOT EXISTS targets\.score_cards/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 11, status: 'draft' }] };
            if (/FROM targets\.score_(cards|payout_slabs|applicability|manual) WHERE/.test(sql)) return { rows: [] };
            if (/FROM core\.v_active_branches/.test(sql)) return { rows: [] };
            throw new Error('Unexpected scoring query');
        };
        pool.connect = async () => ({
            query: async (sql, values = []) => {
                if (/INSERT INTO targets\.score_cards/.test(sql)) cards.push(values[2]);
                return { rows: [] };
            },
            release() {},
        });
        const param = (param_key, label) => ({ param_key, label, section: 1, weightage: 10, target_value: 1 });
        const save = async (params, manual = {}) => {
            cards.length = 0;
            const reply = await call(saveScoring, { body: { month: '2001-11', staff_class: 'rso',
                config: { staff_class: 'rso', params, slabs: [], showroom_off: [], manual } } });
            return { status: reply.status, body: reply.body, keys: [...cards] };
        };

        // Saved [a, b, custom_3]; the admin removed 'a' and added a parameter, which the page sends with a blank key.
        const removedThenAdded = await save([param('b', 'B'), param('custom_3', 'Earlier custom'), param('', 'New custom')]);
        assert.equal(removedThenAdded.status, 200, JSON.stringify(removedThenAdded.body));
        assert.deepEqual(removedThenAdded.keys, ['b', 'custom_3', 'custom_1']);
        // A typed key further down the list is reserved as well, and generated keys never repeat.
        const typedLater = await save([param('', 'First new'), param('custom_1', 'Typed'), param('', 'Second new')]);
        assert.equal(typedLater.status, 200, JSON.stringify(typedLater.body));
        assert.deepEqual(typedLater.keys, ['custom_2', 'custom_1', 'custom_3']);
        // Manual values still sent under a removed parameter's key are never handed to a new parameter.
        const keptManual = await save([param('', 'New')], { custom_1: { 1: 50 } });
        assert.equal(keptManual.status, 200, JSON.stringify(keptManual.body));
        assert.deepEqual(keptManual.keys, ['custom_2']);
        // Only a key that was actually typed twice is refused.
        const repeated = await save([param('k', 'A'), param('', 'B'), param('k', 'C')]);
        assert.equal(repeated.status, 400);
        assert.deepEqual(repeated.body, { message: 'Parameter 3 (C): key k is already used by parameter 1.', code: 'INVALID_TARGET_INPUT',
            list: 'params', row: 3, section: 1, param_key: 'k', field: 'param_key' });
        assert.deepEqual(repeated.keys, []);
    } finally { pool.query = query; pool.connect = connect; }
});

test('a save whose ROLLBACK fails still answers and discards the connection instead of returning it to the pool', async () => {
    const query = pool.query, connect = pool.connect, error = console.error;
    const released = [];
    const stale = 'f'.repeat(64);
    let rollbackFails = true;
    try {
        console.error = () => {};
        pool.query = async (sql) => {
            if (/CREATE (SCHEMA|TABLE)/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 12, status: 'draft' }] };
            if (/INSERT INTO targets\.heads/.test(sql)) return { rows: [] };
            if (/FROM targets\.(incentive_slabs|incentive_gates|score_\w+|store_targets)\b/.test(sql)) return { rows: [] };
            if (/FROM (kitty\.scheme_cutoffs|core\.v_active_branches)/.test(sql)) return { rows: [] };
            throw new Error('Unexpected query');
        };
        pool.connect = async () => {
            let readOnly = false;
            return {
            query: async (sql) => {
                if (/^BEGIN.*READ ONLY/.test(sql)) readOnly = true;
                if (sql === 'ROLLBACK' && rollbackFails) throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' });
                if (/DELETE FROM targets\.store_targets/.test(sql)) throw Object.assign(new Error('private write failure'), { code: 'XX000' });
                if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 12, status: 'draft' }] };
                return { rows: [] };
            },
            release: (err) => { released.push({ err, readOnly }); },
            };
        };
        const cases = [
            // stale version / fingerprint: the ROLLBACK runs on the 409 path
            [saveStaffIncentive, { month: '2001-12', staff_class: 'store_manager',
                config: { staff_class: 'store_manager', slabs: { sale: [], diamond: [], antique: [], kitty: [] }, expected_version: stale } }, 409, 'CONFIG_CHANGED'],
            [saveScoring, { month: '2001-12', staff_class: 'rso',
                config: { staff_class: 'rso', params: [], slabs: [], showroom_off: [], manual: {}, expected_version: stale } }, 409, 'CONFIG_CHANGED'],
            [saveConfig, { month: '2001-12', same: 6, perScheme: [], expected_fingerprint: stale }, 409, 'CUTOFFS_CHANGED'],
            // a failing write: the ROLLBACK runs on the error path and the original failure is answered
            [saveStore, { month: '2001-12', rows: [{ branch_id: 1, head_slug: 'sale', param: 10 }] }, 500, undefined],
        ];
        for (const fails of [true, false]) {
            rollbackFails = fails;
            for (const [controller, body, status, code] of cases) {
                released.length = 0;
                const reply = await call(controller, { body });
                assert.equal(reply.status, status, JSON.stringify(reply.body));
                assert.equal(reply.body.code, code);
                if (status === 500) assert.deepEqual(reply.body, { message: 'Targets operation failed. Try again.' });
                const writes = released.filter((release) => !release.readOnly);
                assert.equal(writes.length, 1, 'the save transaction client is released exactly once');
                if (fails) assert.ok(writes[0].err instanceof Error, 'a connection that could not roll back is discarded');
                else assert.equal(writes[0].err, undefined, 'a connection that rolled back goes back to the pool');
                // Staff GET now uses a separate coherent read snapshot after
                // the refused save; that healthy read client is released too.
                for (const read of released.filter((release) => release.readOnly)) assert.equal(read.err, undefined);
            }
        }
    } finally { pool.query = query; pool.connect = connect; console.error = error; }
});

test('RSO rows for one emp code merge as before, and the earlier row lists exactly what the later row overwrote', async () => {
    const query = pool.query, connect = pool.connect;
    const upserts = [];
    try {
        pool.query = async (sql) => {
            if (/FROM hr\.employees/.test(sql) || /FROM core\.branches/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 13, status: 'draft' }] };
            if (/INSERT INTO targets\.heads/.test(sql)) return { rows: [] };
            throw new Error('Unexpected RSO target query');
        };
        pool.connect = async () => ({
            query: async (sql, values = []) => {
                const table = /INSERT INTO (targets\.rso_\w+)/.exec(sql)?.[1];
                if (table) upserts.push({ table, values });
                return { rows: [] };
            },
            release() {},
        });
        const reply = await call(saveRso, { body: { month: '2001-12', rows: [
            { emp_code: '401', rso_name: 'Fixture first', branch_id: 1, salary: 10000, heads: [{ head_slug: 'sale', multiple: 6 }, { head_slug: 'kitty', multiple: 2 }] },
            { emp_code: '402', rso_name: 'Fixture other', branch_id: 1, salary: 9000, heads: [] },
            { emp_code: '00401', rso_name: 'Fixture second', branch_id: 1, salary: 12000, heads: [{ head_slug: 'sale', multiple: 7 }] },
        ] } });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(reply.body, { ok: true, saved: 2, skipped: [{ row: 1, emp_code: '401', reason: 'merged_with_later_row', overwritten: [
            { field: 'salary', by_row: 3 }, { field: 'branch_id', by_row: 3 }, { field: 'rso_name', by_row: 3 }, { field: 'heads.sale', by_row: 3 },
        ] }] });
        assert.deepEqual(upserts.map((u) => u.table), ['targets.rso_salary', 'targets.rso_targets']);
        assert.deepEqual(upserts[0].values, [13, 1, 'E:401', 'Fixture second', '00401', 12000, 13, 1, 'E:402', 'Fixture other', '402', 9000]);
        // Row 1's kitty target is not named by row 3, so it still saves, exactly as it did before W1-08.
        assert.deepEqual(upserts[1].values, [13, 'E:401', 'sale', 'salary_multiple', 7, null, 84000, 13, 'E:401', 'kitty', 'salary_multiple', 2, null, 20000]);
    } finally { pool.query = query; pool.connect = connect; }
});

/* ── Owner 9-Oct-2026: "Slab picked by" and "Kitty on bill" (see the PG test above) ── */

test('RSO incentive: a "Slab picked by" or "Kitty on bill" value that is not valid is refused naming the field, before any database call', async () => {
    const base = { settings: {}, slabs: { diamond: [] }, tagBonuses: [], gates: [], specialTags: [] };
    const calls = await withoutDatabase(async () => {
        const expect400 = async (config, expected) => {
            const reply = await call(saveIncentive, { body: { month: '2001-08', config: { ...base, ...config } } });
            assert.equal(reply.status, 400, JSON.stringify(reply.body));
            assert.equal(reply.body.code, 'INVALID_TARGET_INPUT');
            for (const [key, value] of Object.entries(expected)) assert.deepEqual(reply.body[key], value, `${key} of ${JSON.stringify(config)}`);
        };
        /* Slab picked by: an object naming Diamond and / or Antique, each own_target or showroom_share. */
        for (const slabBasis of [null, ['showroom_share'], 'showroom_share', 1]) {
            await expect400({ slabBasis }, { list: 'slabBasis', message: 'Slab picked by is not a valid entry.' });
        }
        await expect400({ slabBasis: { kitty: 'showroom_share' } },
            { list: 'slabBasis', head_slug: 'kitty', field: 'head_slug', message: 'Slab picked by: only Diamond and Antique have this choice.' });
        await expect400({ slabBasis: { diamond: 'showroom_share', antique: 'store_share' } },
            { list: 'slabBasis', head_slug: 'antique', field: 'basis', message: 'Antique: slab picked by must be own_target or showroom_share.' });
        for (const diamond of [true, null, '', 'SHOWROOM_SHARE']) await expect400({ slabBasis: { diamond } }, { list: 'slabBasis', head_slug: 'diamond', field: 'basis' });

        /* Kitty on bill: null clears it; anything else must be the complete rule. */
        for (const kittyBill of [[], 'on', true, 50]) await expect400({ kittyBill }, { list: 'kittyBill', message: 'Kitty on bill is not a valid entry.' });
        for (const min_share_pct of ['', '  ', null, undefined, 'half', true, Number.NaN]) {
            await expect400({ kittyBill: billRule({ min_share_pct }) },
                { list: 'kittyBill', field: 'min_share_pct', message: 'Kitty on bill: minimum Kitty share % must be a number.' });
        }
        for (const min_share_pct of [0, '0', -5]) {
            await expect400({ kittyBill: billRule({ min_share_pct }) },
                { list: 'kittyBill', field: 'min_share_pct', message: 'Kitty on bill: minimum Kitty share % must be more than 0.' });
        }
        await expect400({ kittyBill: billRule({ min_share_pct: 1e6 }) }, { field: 'min_share_pct', message: 'Kitty on bill: minimum Kitty share % is too large.' });
        for (const [cls, label] of [['gold_plain', 'Gold Plain'], ['antique', 'Antique'], ['diamond', 'Diamond']]) {
            const field = `amount_${cls}`;
            for (const blank of ['', null, undefined, '25 rupees', {}]) {
                await expect400({ kittyBill: billRule({ [field]: blank }) }, { list: 'kittyBill', field, message: `Kitty on bill: ${label} bill amount must be a number.` });
            }
            await expect400({ kittyBill: billRule({ [field]: -1 }) }, { list: 'kittyBill', field, message: `Kitty on bill: ${label} bill amount cannot be negative.` });
            await expect400({ kittyBill: billRule({ [field]: 1e10 }) }, { list: 'kittyBill', field, message: `Kitty on bill: ${label} bill amount is too large.` });
        }
        for (const mix of [null, undefined, [], 'gold_plain']) {
            await expect400({ kittyBill: billRule({ mix }) }, { list: 'kittyBill', field: 'mix', message: 'Kitty on bill: the table of which rate a bill gets is missing.' });
        }
        const { 'gold_plain+diamond+antique': _all, ...sixMixes } = BILL_RULE.mix;
        await expect400({ kittyBill: billRule({ mix: sixMixes }) },
            { list: 'kittyBill', field: 'mix', mix: 'gold_plain+diamond+antique', message: 'Kitty on bill: choose the rate for a Gold Plain + Diamond + Antique bill.' });
        for (const rate of ['others', 'Diamond', '', null, 100]) {
            await expect400({ kittyBill: billRule({ mix: { ...BILL_RULE.mix, 'diamond+antique': rate } }) }, { list: 'kittyBill', field: 'mix', mix: 'diamond+antique' });
        }
        for (const others_as of ['count', '', null, undefined, true]) {
            await expect400({ kittyBill: billRule({ others_as }) }, { list: 'kittyBill', field: 'others_as', message: 'Kitty on bill: Others items must be ignore or gold_plain.' });
        }
        /* Switched off, the rule is still stored whole, so it is checked the same. */
        await expect400({ kittyBill: billRule({ enabled: false, amount_diamond: '' }) }, { list: 'kittyBill', field: 'amount_diamond' });
        /* The lists a save replaces are still checked first. */
        const reply = await call(saveIncentive, { body: { month: '2001-08', config: { settings: {}, slabs: {}, tagBonuses: [], specialTags: [], slabBasis: null, kittyBill: [] } } });
        assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED]);
    });
    assert.equal(calls, 0);
});

/** A scripted database for RSO incentive saves of month 2001-09 (scheme 30).
 *  `current` is that month's stored config as the locked before-state reads
 *  return it; `previous` is 2001-08's (scheme 29), or null for no such month. */
const incentiveDb = ({ current = {}, previous = null } = {}) => {
    const calls = [];
    const original = { query: pool.query, connect: pool.connect };
    const run = (via) => async (sql, params = []) => {
        const text = String(sql?.text ?? sql);
        calls.push({ via, sql: text, params });
        if (/FROM targets\.schemes WHERE period_month/.test(text)) {
            if (params[0] === '2001-09-01') return { rows: [{ id: 30, status: 'draft' }] };
            return { rows: previous && params[0] === '2001-08-01' ? [{ id: 29, status: 'draft' }] : [] };
        }
        if (!/^\s*SELECT/.test(text)) return { rows: [], rowCount: 0 };
        const state = (params[0] === 29 ? previous : current) || {};
        if (/FROM targets\.incentive_slabs/.test(text)) return { rows: state.slabs || [] };
        if (/FROM targets\.incentive_settings/.test(text)) return { rows: state.settings ? [state.settings] : [] };
        if (/FROM targets\.incentive_gates/.test(text)) return { rows: state.gates || [] };
        return { rows: [], rowCount: 0 };
    };
    pool.query = run('pool');
    pool.connect = async () => ({ query: run('client'), release: (error) => { calls.push({ via: 'release', sql: 'RELEASE', params: [error] }); } });
    const client = () => calls.filter((c) => c.via === 'client');
    return {
        calls, client,
        writes: () => client().filter((c) => /^\s*(DELETE|INSERT|UPDATE)\b/.test(c.sql)),
        slabInserts: () => client().filter((c) => /INSERT INTO targets\.incentive_slabs/.test(c.sql)).map((c) => [c.params[1], c.params[2], c.params.at(-1)]),
        storedRule: () => client().find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql)).params[7],
        restore: () => { pool.query = original.query; pool.connect = original.connect; },
    };
};
const SETTINGS_ROW = { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: '10.00000000', kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct', kitty_bill: null };
const slabRow = (head, tier, basis) => ({ head_slug: head, tier, threshold_pct: `${tier - 1}.00000000`, rate: '1.00000000', rate_type: 'pct', basis, note: null });
const OLD_PAYLOAD = {
    settings: { kitty_basis: 'gross' }, tagBonuses: [], gates: [], specialTags: [],
    slabs: { diamond: [{ threshold_pct: 0, rate: 1 }, { threshold_pct: 9, rate: 2 }], antique: [{ threshold_pct: 0, rate: 1 }], kitty: [{ threshold_pct: 0, rate: 3 }] },
};
const saveSeptember = (config, user = admin) => call(saveIncentive, { user, body: { month: '2001-09', config } });
const BASIS_OWN = Object.freeze({ diamond: 'own_target', antique: 'own_target' });
/** A month's stored config holding this bill rule (null = none). */
const withRule = (kitty_bill, slabs = [slabRow('diamond', 1, 'own_target')]) => ({ slabs, settings: { ...SETTINGS_ROW, kitty_bill } });

test('RSO incentive: a save without "Slab picked by" or the bill rule is refused inside the transaction, and rolled back, when the month\'s stored config uses them (scripted database)', async () => {
    for (const [label, current, config] of [
        ['a showroom-share Diamond ladder', { slabs: [slabRow('diamond', 1, 'showroom_share'), slabRow('diamond', 2, 'showroom_share')], settings: SETTINGS_ROW }, OLD_PAYLOAD],
        ['a showroom-share Antique ladder', { slabs: [slabRow('antique', 1, 'showroom_share')], settings: SETTINGS_ROW }, OLD_PAYLOAD],
        ['a saved bill rule', { slabs: [slabRow('diamond', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: billRule() } }, OLD_PAYLOAD],
        /* The month's plan is its list rows (owner 9-Oct-2026); one Kitty slab row is a plan, and the rule saved with it is the month's. */
        ['a saved bill rule that is switched off', withRule(billRule({ enabled: false }), [slabRow('kitty', 1, 'own_target')]), OLD_PAYLOAD],
        ['a bill rule, with only the basis sent', withRule(billRule(), [slabRow('kitty', 1, 'own_target')]), { ...OLD_PAYLOAD, slabBasis: { diamond: 'own_target', antique: 'own_target' } }],
        ['a bill rule beside a gate only', { gates: [{ head_slug: 'kitty', staff_class: 'rso', gate_metric: 'collection', gate_category: null, threshold_pct: '75.00000000', slabs_down: 1, direction: 'down', note: null }],
            settings: { ...SETTINGS_ROW, kitty_bill: billRule() } }, OLD_PAYLOAD],
        ['a showroom-share ladder, with only the rule sent', { slabs: [slabRow('antique', 1, 'showroom_share')], settings: SETTINGS_ROW }, { ...OLD_PAYLOAD, kittyBill: null }],
        ['a showroom-share Antique ladder, with only Diamond named', { slabs: [slabRow('antique', 1, 'showroom_share')], settings: SETTINGS_ROW },
            { ...OLD_PAYLOAD, slabBasis: { diamond: 'own_target' }, kittyBill: null }],
    ]) {
        const db = incentiveDb({ current, previous: { slabs: [slabRow('kitty', 1, 'own_target')] } });
        try {
            const reply = await saveSeptember(config);
            assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], label);
            const tx = db.client().map((c) => c.sql);
            assert.equal(tx[0], 'BEGIN', label);
            assert.equal(tx.at(-1), 'ROLLBACK', `${label}: rolled back`);
            assert.equal(tx.filter((sql) => /FOR UPDATE/.test(sql)).length, 5, `${label}: decided on the locked before-state`);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
            assert.deepEqual(db.calls.filter((c) => c.via === 'release').map((c) => c.params), [[undefined]], `${label}: the connection goes back to the pool`);
            assert.equal(db.calls.some((c) => c.params[0] === 29 || c.params[0] === '2001-08-01'), false, `${label}: a month with its own config never looks at last month`);
        } finally { db.restore(); }
    }
});

test('RSO incentive: with nothing stored for the month, a save without the two parts follows last month\'s config exactly as GET shows it (scripted database)', async () => {
    /* Last month's ladder is on showroom share, or it has a bill rule: GET showed
       that to the admin, so a save that never saw it is refused. The read of
       last month runs on the transaction's own connection. */
    for (const [label, previous] of [
        ['showroom share', { slabs: [slabRow('diamond', 1, 'showroom_share')], settings: SETTINGS_ROW }],
        ['a bill rule', { slabs: [slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: billRule() } }],
        ['a bill rule beside a gate only', { gates: [{ head_slug: 'kitty', gate_metric: 'collection', gate_category: null, threshold_pct: '75.00000000', slabs_down: 1, direction: 'down' }],
            settings: { ...SETTINGS_ROW, kitty_bill: billRule() } }],
    ]) {
        const db = incentiveDb({ previous });
        try {
            const reply = await saveSeptember(OLD_PAYLOAD);
            assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], label);
            assert.deepEqual(db.writes(), [], `${label}: nothing written`);
            assert.equal(db.client().at(-1).sql, 'ROLLBACK', label);
            const lastMonth = db.calls.filter((c) => c.params[0] === 29);
            assert.equal(lastMonth.length, 5, `${label}: last month's five lists were read`);
            assert.ok(lastMonth.every((c) => c.via === 'client' && !/FOR UPDATE/.test(c.sql)), `${label}: on the transaction's connection, without locking another month`);
        } finally { db.restore(); }
    }

    /* Last month on the defaults, last month with nothing but a Kitty settings
       row (GET does not copy that forward either), or no last month at all:
       the old payload saves, on own_target and with no rule. */
    for (const [label, previous] of [
        ['defaults', { slabs: [slabRow('diamond', 1, 'own_target'), slabRow('kitty', 1, 'own_target')], settings: SETTINGS_ROW }],
        ['settings only', { settings: { ...SETTINGS_ROW, kitty_bill: billRule() } }],
        ['no last month', null],
    ]) {
        const db = incentiveDb({ previous });
        try {
            const reply = await saveSeptember(OLD_PAYLOAD);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(db.slabInserts(), [['diamond', 1, 'own_target'], ['diamond', 2, 'own_target'], ['antique', 1, 'own_target'], ['kitty', 1, 'own_target']], label);
            assert.equal(db.storedRule(), null, `${label}: no rule is stored`);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
        } finally { db.restore(); }
    }
});

test('RSO incentive: what a Super admin\'s save carries is what is written - the basis on every slab row of its head, the bill rule whole - and a head it does not name is left on the default only when it is on the default (scripted database)', async () => {
    const stored = { slabs: [slabRow('diamond', 1, 'showroom_share'), slabRow('antique', 1, 'showroom_share')], settings: { ...SETTINGS_ROW, kitty_bill: billRule() } };
    const sent = { ...OLD_PAYLOAD, slabBasis: { diamond: 'showroom_share', antique: 'own_target' },
        kittyBill: billRule({ min_share_pct: '40', amount_gold_plain: '30', others_as: 'gold_plain', enabled: 'yes', mix: { ...BILL_RULE.mix, extra: 'diamond' } }) };
    let db = incentiveDb({ current: stored, previous: { slabs: [slabRow('diamond', 1, 'showroom_share')] } });
    try {
        const reply = await saveSeptember(sent, superAdmin);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(db.slabInserts(), [['diamond', 1, 'showroom_share'], ['diamond', 2, 'showroom_share'], ['antique', 1, 'own_target'], ['kitty', 1, 'own_target']],
            'Kitty and Collection have no such choice');
        assert.deepEqual(JSON.parse(db.storedRule()), billRule({ enabled: false, min_share_pct: 40, amount_gold_plain: 30, others_as: 'gold_plain', base: 'final_price_with_tax' }),
            'stored as the complete normalised rule; on only when literally true');
        const settingsInsert = db.client().find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql));
        assert.match(settingsInsert.sql, /kitty_bill=EXCLUDED\.kitty_bill/, 'a later save replaces or clears the stored rule');
        assert.equal(db.calls.some((c) => c.params[0] === 29 || c.params[0] === '2001-08-01'), false, 'a complete payload needs no look at last month');
        assert.equal(db.client().at(-1).sql, 'COMMIT');
    } finally { db.restore(); }

    /* null clears the rule. Diamond is not named, and is on the default here, so it stays there. */
    db = incentiveDb({ current: { slabs: [slabRow('diamond', 1, 'own_target'), slabRow('antique', 1, 'showroom_share')], settings: { ...SETTINGS_ROW, kitty_bill: billRule() } } });
    try {
        const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: { antique: 'showroom_share' }, kittyBill: null }, superAdmin);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(db.slabInserts(), [['diamond', 1, 'own_target'], ['diamond', 2, 'own_target'], ['antique', 1, 'showroom_share'], ['kitty', 1, 'own_target']]);
        assert.equal(db.storedRule(), null);
    } finally { db.restore(); }

    /* A Super admin also creates the rule where the month has none, with no look at last month. */
    db = incentiveDb({ current: { slabs: [slabRow('diamond', 1, 'own_target')], settings: SETTINGS_ROW }, previous: { slabs: [slabRow('kitty', 1, 'own_target')] } });
    try {
        const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill: billRule({ enabled: false }) }, superAdmin);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(JSON.parse(db.storedRule()), billRule({ enabled: false, base: 'final_price_with_tax' }));
        assert.equal(db.calls.some((c) => c.params[0] === 29 || c.params[0] === '2001-08-01'), false);
    } finally { db.restore(); }
});

/* ── Owner 9-Oct-2026: "Kitty on bill" is a Super admin's alone ──
   "25,50,100 ye amount bhi m dal pau Super admin only", then "the whole
   Kitty on bill section". An admin keeps every other right on the page. The
   rule an admin's save stores is the month's effective rule from before the
   save: the month's own when it has a config, else last month's when that
   fallback applies, else none. So an admin can never create, alter, switch
   or clear one, and a payload that tries is refused whole. */

test('RSO incentive: an admin\'s save that would create, change, switch off or clear the Kitty on bill rule is refused (403) inside the transaction and rolled back, with nothing written (scripted database)', async () => {
    const complete = (kittyBill) => ({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill });
    const lastMonth = { slabs: [slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: billRule() } };
    for (const [label, state, kittyBill] of [
        ['an amount changed', { current: withRule(billRule()) }, billRule({ amount_diamond: 500 })],
        ['an amount changed to 0', { current: withRule(billRule()) }, billRule({ amount_gold_plain: 0 })],
        ['the minimum share changed', { current: withRule(billRule()) }, billRule({ min_share_pct: '49.99' })],
        ['switched off', { current: withRule(billRule()) }, billRule({ enabled: false })],
        ['switched on', { current: withRule(billRule({ enabled: false })) }, billRule()],
        ['one mix mapped elsewhere', { current: withRule(billRule()) }, billRule({ mix: { ...BILL_RULE.mix, 'gold_plain+diamond': 'diamond' } })],
        ['Others items counted', { current: withRule(billRule()) }, billRule({ others_as: 'gold_plain' })],
        ['cleared', { current: withRule(billRule()) }, null],
        ['cleared while switched off', { current: withRule(billRule({ enabled: false })) }, null],
        ['created where the month has none', { current: withRule(null) }, billRule()],
        ['created switched off', { current: withRule(null) }, billRule({ enabled: false })],
        ['created in a month with nothing stored and no last month', {}, billRule()],
        ['last month\'s rule cleared on the first save of the month', { previous: lastMonth }, null],
        ['last month\'s rule changed on the first save of the month', { previous: lastMonth }, billRule({ amount_antique: 75 })],
        /* A Kitty settings row alone is not copied forward (GET shows no rule), so this is creating one. */
        ['created where last month has only a settings row', { previous: { settings: { ...SETTINGS_ROW, kitty_bill: billRule() } } }, billRule()],
    ]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(complete(kittyBill));
            assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], label);
            const tx = db.client().map((c) => c.sql);
            assert.equal(tx[0], 'BEGIN', label);
            assert.equal(tx.at(-1), 'ROLLBACK', `${label}: rolled back`);
            assert.equal(tx.includes('COMMIT'), false, label);
            assert.equal(tx.filter((sql) => /FOR UPDATE/.test(sql)).length, 5, `${label}: decided on the locked before-state`);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
            assert.deepEqual(db.calls.filter((c) => c.via === 'release').map((c) => c.params), [[undefined]], `${label}: the connection goes back to the pool`);
        } finally { db.restore(); }
    }
});

test('RSO incentive: an admin\'s save that sends the rule back as it was shown is saved with the rest of the page, and the stored rule is the one from before the save (scripted database)', async () => {
    const SHARE = { diamond: 'showroom_share', antique: 'own_target' };
    for (const [label, rule, sent] of [
        ['a rule that is on', billRule(), billRule()],
        /* As a page sends it: numbers as typed text, keys the server does not know. */
        ['numbers sent as text', billRule(), billRule({ min_share_pct: ' 50 ', amount_gold_plain: '25', amount_antique: '50.0', amount_diamond: '1e2', mix: { ...BILL_RULE.mix, extra: 'diamond' }, note: 'x' })],
        ['a rule that is off', billRule({ enabled: false, min_share_pct: 49.99, others_as: 'gold_plain' }), billRule({ enabled: false, min_share_pct: '49.99', others_as: 'gold_plain' })],
        ['no rule', null, null],
    ]) {
        const db = incentiveDb({ current: withRule(rule), previous: { slabs: [slabRow('diamond', 1, 'showroom_share')], settings: { ...SETTINGS_ROW, kitty_bill: billRule({ amount_diamond: 999 }) } } });
        try {
            /* The admin moves Diamond to showroom share in the same save: that part is theirs. */
            const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: SHARE, kittyBill: sent });
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(db.slabInserts(), [['diamond', 1, 'showroom_share'], ['diamond', 2, 'showroom_share'], ['antique', 1, 'own_target'], ['kitty', 1, 'own_target']], label);
            assert.deepEqual(db.storedRule() === null ? null : JSON.parse(db.storedRule()), rule, `${label}: the rule is kept`);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
            assert.equal(db.calls.some((c) => c.params[0] === 29 || c.params[0] === '2001-08-01'), false, `${label}: a month with its own config never looks at last month`);
        } finally { db.restore(); }
    }

    /* What is written is the stored rule itself, not the payload's copy of it:
       a stored rule holding a number as text reads as the same rule and stays
       exactly as it was. */
    const asText = { ...billRule(), min_share_pct: '50', amount_diamond: '100.00' };
    const db = incentiveDb({ current: withRule(asText) });
    try {
        const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill: billRule() });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(JSON.parse(db.storedRule()), asText);
    } finally { db.restore(); }
});

test('RSO incentive: an admin\'s first save of a month that has nothing stored carries last month\'s Kitty on bill rule into it unchanged; without that fallback there is no rule to carry (scripted database)', async () => {
    const lastRule = billRule({ min_share_pct: 60, amount_gold_plain: 30, others_as: 'gold_plain' });
    /* GET showed last month's config (source last_month), and the page sends the rule back as shown. */
    let db = incentiveDb({ previous: { slabs: [slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: lastRule } } });
    try {
        const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill: lastRule });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(JSON.parse(db.storedRule()), lastRule, 'last month\'s rule is written into the month');
        assert.equal(db.client().at(-1).sql, 'COMMIT');
        /* Inside the transaction (the answer the save returns reads the config again afterwards, on the pool). */
        const lastMonth = db.client().filter((c) => c.params[0] === 29);
        assert.equal(lastMonth.length, 5, 'last month\'s five lists were read on the transaction\'s connection');
        assert.ok(lastMonth.every((c) => !/FOR UPDATE/.test(c.sql)), 'without locking another month');
        assert.ok(db.client().findIndex((c) => c.params[0] === 29) < db.client().findIndex((c) => /^\s*DELETE/.test(c.sql)), 'before anything is deleted');
    } finally { db.restore(); }

    /* Last month's rule is switched off: it is still last month's rule, and still carried. */
    db = incentiveDb({ previous: { slabs: [slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: billRule({ enabled: false }) } } });
    try {
        assert.equal((await saveSeptember({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill: billRule({ enabled: false }) })).status, 200);
        assert.deepEqual(JSON.parse(db.storedRule()), billRule({ enabled: false }));
    } finally { db.restore(); }

    /* No rule to carry: last month has none, last month has only a Kitty
       settings row (GET does not copy that forward), or there is no last
       month. The admin sends null, as shown, and no rule is stored. */
    for (const [label, previous] of [
        ['last month without a rule', { slabs: [slabRow('diamond', 1, 'own_target')], settings: SETTINGS_ROW }],
        ['settings only', { settings: { ...SETTINGS_ROW, kitty_bill: billRule() } }],
        ['no last month', null],
    ]) {
        db = incentiveDb({ previous });
        try {
            const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill: null });
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.equal(db.storedRule(), null, `${label}: no rule is stored`);
        } finally { db.restore(); }
    }
});

const SETTING_KEYS = ['kitty_basis', 'kitty_from_instalment', 'premature_on_net', 'kitty_negative_deduct_pct', 'kitty_periods_count', 'kitty_negative_basis'];
/** GET the RSO incentive config of 2001-09 from a scripted database (see incentiveDb), with the shape every answer must have. */
const readSeptember = async (state) => {
    const db = incentiveDb(state);
    try {
        const reply = await call(getIncentive, { query: { month: '2001-09' } });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(Object.keys(reply.body.settings), SETTING_KEYS, 'settings keeps exactly its six keys');
        assert.deepEqual(Object.keys(reply.body.slabBasis).sort(), ['antique', 'diamond']);
        for (const row of Object.values(reply.body.slabs).flat()) assert.deepEqual(Object.keys(row), ['threshold_pct', 'rate', 'rate_type'], 'a slab row keeps its three fields');
        assert.equal(db.calls.every((c) => c.via === 'pool'), true, 'a read takes no transaction');
        return reply.body;
    } finally { db.restore(); }
};

test('RSO incentive: GET returns "Slab picked by" for both heads and the bill rule (or null) from whichever source it shows - saved, last month or the template - and never inside settings (scripted database)', async () => {
    const OWN = { diamond: 'own_target', antique: 'own_target' };
    const read = readSeptember;

    /* Saved: read from each head's tier-1 row; Kitty has no such choice. */
    const saved = await read({ current: { slabs: [slabRow('antique', 1, 'own_target'), slabRow('diamond', 1, 'showroom_share'), slabRow('diamond', 2, 'showroom_share'),
        slabRow('kitty', 1, 'showroom_share')], settings: { ...SETTINGS_ROW, kitty_bill: billRule() } } });
    assert.deepEqual([saved.source, saved.slabBasis, saved.kittyBill], ['saved', { diamond: 'showroom_share', antique: 'own_target' }, billRule()]);
    /* Saved with a plan row that is not a slab (a gate only): the month is saved, its rule is its own,
       and with no ladder of its own the template ladders are shown, which are the old plan. */
    const gateOnly = await read({ current: { gates: [{ head_slug: 'kitty', gate_metric: 'collection', gate_category: null, threshold_pct: '75.00000000', slabs_down: 1, direction: 'down' }],
        settings: { ...SETTINGS_ROW, kitty_bill: billRule({ enabled: false }) } }, previous: { slabs: [slabRow('diamond', 1, 'showroom_share')] } });
    assert.deepEqual([gateOnly.source, gateOnly.slabBasis, gateOnly.kittyBill], ['saved', OWN, billRule({ enabled: false })]);
    assert.deepEqual(gateOnly.slabs.diamond.map((row) => row.threshold_pct), [0, 50, 100], 'the template Diamond ladder is the old one');
    /* Nothing saved for the month: last month's choices travel with last month's lists. */
    const copied = await read({ previous: { slabs: [slabRow('diamond', 1, 'own_target'), slabRow('antique', 1, 'showroom_share')], settings: { ...SETTINGS_ROW, kitty_bill: billRule() } } });
    assert.deepEqual([copied.source, copied.slabBasis, copied.kittyBill], ['last_month', { diamond: 'own_target', antique: 'showroom_share' }, billRule()]);
    /* Nothing anywhere: the template, on the old basis and with no rule. */
    const template = await read({});
    assert.deepEqual([template.source, template.slabBasis, template.kittyBill], ['default', OWN, null]);
    assert.deepEqual(template.slabs.antique.map((row) => [row.threshold_pct, row.rate]), [[0, 0.1], [50, 0.2], [100, 0.35], [150, 0.5]], 'the template is not the October ladder');
});

/* ── Owner 9-Oct-2026 ("Dono kar do"): a month's plan is saved only when it has a list row of its own ──
   The RSO targets Excel import writes a settings row to carry the Kitty
   periods count, and Finalize used to insert a bare one. Such a month read as
   "saved" and ran on the template ladders with no gates, no tag bonus and no
   bill rule, with nobody having chosen that. It is now read like a month with
   nothing saved: last month's plan when last month has one, else the
   template, keeping ONE value of its own, the Kitty periods count (the value
   those writers set, and the one the Kitty sync reads for the month). */

test('RSO incentive: a month with nothing but a settings row is not saved - GET shows last month\'s plan, or the template, with the month\'s own Kitty periods count and nothing else from that row (scripted database)', async () => {
    const gate = { head_slug: 'diamond', gate_metric: 'store_total_sale', gate_category: null, threshold_pct: '80.00000000', slabs_down: 1, direction: 'down' };
    /* The month's own row: 3 Kitty periods, as typed in the import. Its other columns are not the month's plan, whatever they hold. */
    const ownRow = { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: '0.00000000', kitty_periods_count: 3,
        kitty_negative_basis: 'fixed_pct', kitty_bill: billRule({ amount_diamond: 999 }) };
    const lastMonth = { slabs: [slabRow('diamond', 1, 'showroom_share'), slabRow('diamond', 2, 'showroom_share'), slabRow('kitty', 1, 'own_target')], gates: [gate],
        settings: { kitty_basis: 'gross', kitty_from_instalment: 8, premature_on_net: false, kitty_negative_deduct_pct: '10.00000000', kitty_periods_count: 1,
            kitty_negative_basis: 'prev_period_slab', kitty_bill: billRule() } };

    const followed = await readSeptember({ current: { settings: ownRow }, previous: lastMonth });
    assert.equal(followed.source, 'last_month');
    assert.deepEqual(followed.settings, { kitty_basis: 'gross', kitty_from_instalment: 8, premature_on_net: false, kitty_negative_deduct_pct: '10.00000000', kitty_periods_count: 3,
        kitty_negative_basis: 'prev_period_slab' }, 'last month\'s settings, with the month\'s own periods count');
    assert.deepEqual([followed.slabBasis, followed.kittyBill], [{ diamond: 'showroom_share', antique: 'own_target' }, billRule()], 'last month\'s choices, not the rule on the month\'s own row');
    assert.deepEqual([Object.keys(followed.slabs), followed.gates], [['diamond', 'kitty'], [{ ...gate, threshold_pct: 80 }]], 'last month\'s lists');
    /* Exactly what a month with no row at all shows, but for that one value. */
    assert.deepEqual({ ...followed, settings: { ...followed.settings, kitty_periods_count: 1 } }, await readSeptember({ previous: lastMonth }));

    /* No plan last month (no last month, or only a settings row there as well): the whole template, with the month's own periods count. */
    for (const previous of [null, { settings: { ...SETTINGS_ROW, kitty_periods_count: 4, kitty_bill: billRule() } }]) {
        const template = await readSeptember({ current: { settings: ownRow }, previous });
        assert.equal(template.source, 'default');
        assert.deepEqual(template.settings, { kitty_basis: 'net_after_refund', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 3,
            kitty_negative_basis: 'fixed_pct' }, 'the template\'s settings (its 10% negative cut, not the row\'s 0), with the month\'s own periods count');
        assert.deepEqual([template.slabBasis, template.kittyBill], [{ diamond: 'own_target', antique: 'own_target' }, null]);
        assert.deepEqual([template.slabs.diamond.map((row) => row.threshold_pct), template.gates.length, template.tagBonuses.length], [[0, 50, 100], 4, 2],
            'its ladders, and its gates and tag bonuses too');
        assert.deepEqual({ ...template, settings: { ...template.settings, kitty_periods_count: 1 } }, await readSeptember({ previous }));
    }
});

/* ── Owner 16-Oct-2026: "Negative cut basis" has a third value ──
   'carry_next_period', "Carry to next cycle, cut on last": a negative Kitty
   cycle pays 0 and carries into the next cycle of the month, and only the
   last cycle's negative is cut at the Deduct % (owner 16-Oct-2026, 09:05). A save
   writes it, and 'prev_period_slab', as sent; anything else is the default
   'fixed_pct', as it always was. GET returns the stored value unchanged, from
   the month or from last month's plan. */
test('RSO incentive: "Negative cut basis" keeps its third value - a save writes carry_next_period and prev_period_slab as sent and anything else as fixed_pct; GET returns it as stored, from the month or from last month\'s plan with the month\'s own periods count (scripted database)', async () => {
    const written = async (value) => {
        const db = incentiveDb({ current: { slabs: [slabRow('diamond', 1, 'own_target')], settings: SETTINGS_ROW } });
        try {
            const settings = { kitty_basis: 'gross', kitty_periods_count: 3, ...(value === undefined ? {} : { kitty_negative_basis: value }) };
            const reply = await saveSeptember({ ...OLD_PAYLOAD, settings });
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.equal(db.client().at(-1).sql, 'COMMIT');
            return db.client().find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql)).params[6];
        } finally { db.restore(); }
    };
    assert.equal(await written('carry_next_period'), 'carry_next_period');
    assert.equal(await written('prev_period_slab'), 'prev_period_slab');
    for (const value of ['fixed_pct', undefined, null, '', 'carry', 'Carry_Next_Period', ' carry_next_period', 1, ['carry_next_period'], { v: 'carry_next_period' }]) {
        assert.equal(await written(value), 'fixed_pct', `${JSON.stringify(value) ?? 'not sent'} is the default`);
    }

    const carryRow = { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_negative_basis: 'carry_next_period' };
    const saved = await readSeptember({ current: { slabs: [slabRow('kitty', 1, 'own_target')], settings: carryRow } });
    assert.deepEqual([saved.source, saved.settings.kitty_negative_basis, saved.settings.kitty_negative_deduct_pct], ['saved', 'carry_next_period', '10.00000000'],
        'the Deduct % is kept beside it, for a switch back');
    const copied = await readSeptember({ current: { settings: { ...SETTINGS_ROW, kitty_periods_count: 2 } }, previous: { slabs: [slabRow('kitty', 1, 'own_target')], settings: carryRow } });
    assert.deepEqual([copied.source, copied.settings.kitty_negative_basis, copied.settings.kitty_periods_count], ['last_month', 'carry_next_period', 2]);
});

/* What a page that knows "Carry to next cycle, cut on last" sends with every save
   (owner 16-Oct-2026). OLD_PAYLOAD, a page from before, sends nothing of the
   kind, and such a page shows a month on carry as "Fixed % (below)". */
const KNOWS_CARRY = Object.freeze({ kittyNegativeBases: ['fixed_pct', 'prev_period_slab', 'carry_next_period'] });

test('RSO incentive: a page loaded before "Carry to next cycle, cut on last" existed - a tab left open over the publish, or the installed app - is refused (422) inside the transaction wherever the month\'s effective basis is carry_next_period, for a Super admin and an admin alike, whatever basis it sends; a page that lists the third basis moves the month off it, and a month on fixed_pct or prev_period_slab saves as before (scripted database)', async () => {
    const carrySettings = { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_negative_basis: 'carry_next_period' };
    const onCarry = { slabs: [slabRow('kitty', 1, 'own_target')], settings: carrySettings };
    const page = (basis, extra = {}) => ({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill: null, ...extra,
        settings: { kitty_basis: 'gross', kitty_periods_count: 3, ...(basis === undefined ? {} : { kitty_negative_basis: basis }) } });
    const basisWritten = (db) => db.client().find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql)).params[6];

    /* The month's own plan on carry, or last month's plan on carry as GET showed it (nothing saved in the month, or
       only the settings row the RSO targets import leaves): every negative cycle would be cut again. */
    for (const [label, state] of [
        ['the month\'s own plan', { current: onCarry, previous: { slabs: [slabRow('kitty', 1, 'own_target')], settings: SETTINGS_ROW } }],
        ['last month\'s plan, nothing saved in the month', { previous: onCarry }],
        ['last month\'s plan, only a settings row in the month', { current: { settings: { ...SETTINGS_ROW, kitty_periods_count: 3 } }, previous: onCarry }],
    ]) {
        for (const user of [admin, superAdmin]) {
            for (const basis of ['fixed_pct', undefined, 'prev_period_slab']) {
                const what = `${label}, ${user.role}, ${basis ?? 'no basis'} sent`;
                const db = incentiveDb(state);
                try {
                    const reply = await saveSeptember(page(basis), user);
                    assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], what);
                    assert.deepEqual(db.writes(), [], `${what}: nothing deleted or written`);
                    assert.equal(db.client().at(-1).sql, 'ROLLBACK', `${what}: rolled back`);
                    if (state.current?.slabs) assert.equal(db.calls.some((c) => c.params[0] === 29 || c.params[0] === '2001-08-01'), false, `${what}: a month with its own plan never looks at last month`);
                } finally { db.restore(); }
            }
        }
    }

    /* A page that lists the third basis saves the month on any of the three, and a payload that sends
       carry_next_period itself knows it, listed or not. */
    for (const [basis, extra] of [['fixed_pct', KNOWS_CARRY], ['prev_period_slab', KNOWS_CARRY], ['carry_next_period', KNOWS_CARRY], ['carry_next_period', {}]]) {
        for (const state of [{ current: onCarry }, { previous: onCarry }]) {
            const db = incentiveDb(state);
            try {
                const reply = await saveSeptember(page(basis, extra));
                assert.equal(reply.status, 200, JSON.stringify(reply.body));
                assert.equal(basisWritten(db), basis, `${basis} is written as sent`);
                assert.equal(db.client().at(-1).sql, 'COMMIT');
            } finally { db.restore(); }
        }
    }

    /* As before, without the list: wherever the month's effective basis is fixed_pct or prev_period_slab, the old
       page's save is taken. The month's own plan decides over last month's carry, and last month's carry beside no
       plan of its own is not what GET showed (the template's fixed_pct is). */
    for (const [label, state, basis] of [
        ['own plan on fixed_pct, last month on carry', { current: { slabs: [slabRow('kitty', 1, 'own_target')], settings: SETTINGS_ROW }, previous: onCarry }, 'fixed_pct'],
        ['own plan on prev_period_slab', { current: { slabs: [slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_negative_basis: 'prev_period_slab' } } }, 'prev_period_slab'],
        ['own plan with no settings row, last month on carry', { current: { slabs: [slabRow('kitty', 1, 'own_target')] }, previous: onCarry }, 'fixed_pct'],
        ['last month on carry in a settings row only', { previous: { settings: carrySettings } }, 'fixed_pct'],
        ['no last month', {}, 'fixed_pct'],
    ]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(page(basis));
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.equal(basisWritten(db), basis, label);
        } finally { db.restore(); }
    }
});

test('RSO incentive: on a database whose Negative cut basis CHECK still lists only the two older values (the 16-Oct-2026 migration not run), a save on "Carry to next cycle, cut on last" is rolled back and answered 409 STORAGE_NOT_CONFIGURED saying what is missing, not "Try again"; any other CHECK is still the fixed 500 (scripted database)', async () => {
    const violation = (constraint) => Object.assign(new Error(`new row for relation "incentive_settings" violates check constraint "${constraint}"`), { code: '23514', constraint });
    for (const [constraint, status, body] of [
        ['incentive_settings_kitty_negative_basis_check', 409,
            { message: '"Carry to next cycle, cut on last" cannot be saved yet: the database update for it has not been applied. Nothing was saved.', code: 'STORAGE_NOT_CONFIGURED' }],
        ['incentive_settings_kitty_basis_check', 500, { message: 'Targets operation failed. Try again.' }],
    ]) {
        const db = incentiveDb({ current: { slabs: [slabRow('kitty', 1, 'own_target')], settings: SETTINGS_ROW } });
        const scripted = pool.connect;
        pool.connect = async () => {
            const client = await scripted();
            return { ...client, query: async (sql, params) => {
                if (/INSERT INTO targets\.incentive_settings/.test(String(sql))) throw violation(constraint);
                return client.query(sql, params);
            } };
        };
        const logged = [];
        const log = console.error;
        console.error = (...args) => { logged.push(args.join(' ')); };
        try {
            const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill: null, ...KNOWS_CARRY,
                settings: { kitty_basis: 'gross', kitty_periods_count: 3, kitty_negative_basis: 'carry_next_period' } });
            assert.deepEqual([reply.status, reply.body], [status, body], constraint);
            assert.equal(db.client().at(-1).sql, 'ROLLBACK', `${constraint}: rolled back`);
            assert.equal(db.client().some((c) => c.sql === 'COMMIT'), false, `${constraint}: never committed`);
            assert.deepEqual(db.calls.filter((c) => c.via === 'release').map((c) => c.params), [[undefined]], `${constraint}: the connection goes back to the pool`);
            assert.deepEqual(logged.map((line) => line.split(' ').slice(0, 2).join(' ')), status === 500 ? ['[targets-controller] 23514'] : [],
                `${constraint}: only the 500 is logged, as tag and code`);
        } finally { console.error = log; db.restore(); }
    }
});

test('RSO incentive: the first save of a month that has only a settings row goes by last month\'s choices, as GET showed them - an admin carries last month\'s rule into the month and cannot drop it, and a save that never saw them is refused (scripted database)', async () => {
    const lastRule = billRule({ min_share_pct: 60, amount_gold_plain: 30 });
    const SHARE = { diamond: 'showroom_share', antique: 'own_target' };
    /* What the RSO targets import leaves in the month, and last month's saved plan. */
    const imported = { settings: { ...SETTINGS_ROW, kitty_periods_count: 3 } };
    const lastMonth = { slabs: [slabRow('diamond', 1, 'showroom_share'), slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: lastRule } };

    /* The page sends back what GET showed. An admin's save goes through, and last month's rule is written into the month. */
    let db = incentiveDb({ current: imported, previous: lastMonth });
    try {
        const reply = await saveSeptember({ ...OLD_PAYLOAD, settings: { kitty_basis: 'gross', kitty_periods_count: 3 }, slabBasis: SHARE, kittyBill: lastRule });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.deepEqual(JSON.parse(db.storedRule()), lastRule, 'last month\'s rule is carried into the month');
        assert.deepEqual(db.slabInserts(), [['diamond', 1, 'showroom_share'], ['diamond', 2, 'showroom_share'], ['antique', 1, 'own_target'], ['kitty', 1, 'own_target']]);
        assert.equal(db.client().find((c) => /INSERT INTO targets\.incentive_settings/.test(c.sql)).params[5], 3, 'with the periods count the page loaded');
        const lastMonthReads = db.client().filter((c) => c.params[0] === 29);
        assert.equal(lastMonthReads.length, 5, 'last month\'s five lists were read on the transaction\'s connection');
        assert.ok(lastMonthReads.every((c) => !/FOR UPDATE/.test(c.sql)), 'without locking another month');
        assert.ok(db.client().findIndex((c) => c.params[0] === 29) < db.client().findIndex((c) => /^\s*DELETE/.test(c.sql)), 'before anything is deleted');
        assert.equal(db.client().at(-1).sql, 'COMMIT');
    } finally { db.restore(); }

    /* An admin cannot drop or change the rule the month is on... */
    for (const [label, kittyBill] of [['dropped', null], ['changed', billRule()]]) {
        db = incentiveDb({ current: imported, previous: lastMonth });
        try {
            const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: SHARE, kittyBill });
            assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], label);
            assert.deepEqual(db.writes(), [], `${label}: nothing written`);
            assert.equal(db.client().at(-1).sql, 'ROLLBACK', label);
        } finally { db.restore(); }
    }
    /* ...and a save that does not carry last month's choices (a tab opened before the release) is refused,
       a Super admin's too: the showroom-share ladder or the rule would be lost with nobody having chosen to. */
    for (const [label, config] of [['neither part sent', OLD_PAYLOAD], ['only the basis sent', { ...OLD_PAYLOAD, slabBasis: SHARE }], ['only the rule sent', { ...OLD_PAYLOAD, kittyBill: lastRule }]]) {
        db = incentiveDb({ current: imported, previous: lastMonth });
        try {
            const reply = await saveSeptember(config, superAdmin);
            assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], label);
            assert.deepEqual(db.writes(), [], `${label}: nothing written`);
        } finally { db.restore(); }
    }

    /* With no plan last month the month is on the template: own_target and no rule, whatever its own settings row holds.
       The payload from before 9-Oct-2026 saves, and an admin's null is what GET showed, so it is stored. */
    const rowWithRule = { settings: { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_bill: billRule({ amount_diamond: 999 }) } };
    for (const [label, previous] of [['no last month', null], ['only a settings row last month too', { settings: { ...SETTINGS_ROW, kitty_bill: billRule() } }]]) {
        for (const config of [OLD_PAYLOAD, { ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill: null }]) {
            db = incentiveDb({ current: rowWithRule, previous });
            try {
                const reply = await saveSeptember(config);
                assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
                assert.equal(db.storedRule(), null, `${label}: no rule is stored`);
                assert.deepEqual(db.slabInserts().map((row) => row[2]), ['own_target', 'own_target', 'own_target', 'own_target'], label);
            } finally { db.restore(); }
        }
    }
});

/* ── Owner 10-Oct-2026: "Bill value from", the base of the bill rule (see the PG test above) ── */

/** A complete payload around this bill rule, as the page sends it: since
 *  16-Oct-2026 that includes the Negative cut bases it knows. */
const withBillRule = (kittyBill) => ({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN, kittyBill, ...KNOWS_CARRY });
/** Last month's saved plan (scheme 29) holding this bill rule. */
const lastMonthWithRule = (kitty_bill) => ({ slabs: [slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill } });

test('RSO incentive: a "Bill value from" that is not one of the two is refused naming the field, before any database call; a rule sent without one is the final sale price, and what a Super admin\'s save writes always says which (scripted database)', async () => {
    const base = { settings: {}, slabs: { diamond: [] }, tagBonuses: [], gates: [], specialTags: [] };
    const calls = await withoutDatabase(async () => {
        /* Not a near miss, not a blank, not a column name. Checked the same whether the rule is on or off, and whoever sends it. */
        for (const value of ['mrp', 'MRP_WITH_TAX', 'mrp_with_tax ', 'final', 'finalsalepricewithtax', '', null, true, false, 0, 1, [MRP], { is: MRP }]) {
            for (const [enabled, user] of [[true, superAdmin], [false, superAdmin], [true, admin]]) {
                const reply = await call(saveIncentive, { user, body: { month: '2001-08', config: { ...base, kittyBill: billRule({ enabled, base: value }) } } });
                assert.deepEqual([reply.status, reply.body], [400, { list: 'kittyBill', field: 'base', code: 'INVALID_TARGET_INPUT',
                    message: 'Kitty on bill: Bill value from must be final_price_with_tax or mrp_with_tax.' }], `${JSON.stringify(value)}, rule ${enabled ? 'on' : 'off'}, ${user.role}`);
            }
        }
    });
    assert.equal(calls, 0);

    /* What is written. `sent` is the rule as a page sends it; the month has no rule yet. */
    for (const [label, sent, written] of [
        ['no base sent (a page loaded before 10-Oct-2026)', billRule(), billRule({ base: FINAL_PRICE })],
        ['the final sale price', billRule({ base: FINAL_PRICE }), billRule({ base: FINAL_PRICE })],
        ['MRP', billRule({ base: MRP }), billRule({ base: MRP })],
        ['MRP on a rule that is off, numbers as typed', billRule({ base: MRP, enabled: false, min_share_pct: ' 40 ', note: 'x' }), billRule({ base: MRP, enabled: false, min_share_pct: 40 })],
    ]) {
        const db = incentiveDb({ current: withRule(null) });
        try {
            const reply = await saveSeptember(withBillRule(sent), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(JSON.parse(db.storedRule()), written, label);
            assert.deepEqual(Object.keys(JSON.parse(db.storedRule())), BILL_RULE_KEYS, `${label}: the complete rule, its base last`);
        } finally { db.restore(); }
    }
});

test('RSO incentive: a rule sent without "Bill value from" - a page loaded before the option existed - is refused (422) inside the transaction wherever the month\'s effective rule is on MRP, for a Super admin and an admin alike; where the month is on the final sale price already it is saved (scripted database)', async () => {
    const onMrp = billRule({ base: MRP });
    /* Refused. `sent` never names a base. Effective = the month's own rule when the month has a plan, else last month's. */
    for (const [label, state, sent] of [
        ['the month\'s own rule is on MRP', { current: withRule(onMrp) }, billRule()],
        ['its own rule is on MRP and switched off', { current: withRule(billRule({ base: MRP, enabled: false })) }, billRule({ enabled: false })],
        ['its own rule is on MRP, and the payload changes an amount too', { current: withRule(onMrp) }, billRule({ amount_diamond: 500 })],
        ['its own rule is on MRP, whatever last month is on', { current: withRule(onMrp), previous: lastMonthWithRule(billRule({ base: FINAL_PRICE })) }, billRule()],
        ['nothing stored for the month, last month on MRP', { previous: lastMonthWithRule(onMrp) }, billRule()],
        /* The RSO targets import leaves a settings row; a rule on that row is not the month's plan (owner 9-Oct-2026). */
        ['only a settings row in the month, last month on MRP',
            { current: { settings: { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_bill: billRule({ base: FINAL_PRICE }) } }, previous: lastMonthWithRule(onMrp) }, billRule()],
    ]) {
        for (const user of [superAdmin, admin]) {
            const db = incentiveDb(state);
            try {
                const reply = await saveSeptember(withBillRule(sent), user);
                assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], `${label} (${user.role})`);
                const tx = db.client().map((c) => c.sql);
                assert.equal(tx[0], 'BEGIN', label);
                assert.equal(tx.at(-1), 'ROLLBACK', `${label}: rolled back`);
                assert.equal(tx.includes('COMMIT'), false, label);
                assert.equal(tx.filter((sql) => /FOR UPDATE/.test(sql)).length, 5, `${label}: decided on the locked before-state`);
                assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
                assert.deepEqual(db.calls.filter((c) => c.via === 'release').map((c) => c.params), [[undefined]], `${label}: the connection goes back to the pool`);
            } finally { db.restore(); }
        }
    }

    /* Saved: the month is on the final sale price already, named or not, so leaving the base out changes nothing.
       `effective` is the rule the month is on, as stored. A Super admin's save writes the complete rule; an
       admin's keeps the stored rule exactly as it stands. */
    for (const [label, state, effective] of [
        ['its own rule names the final sale price', { current: withRule(billRule({ base: FINAL_PRICE })) }, billRule({ base: FINAL_PRICE })],
        ['its own rule is from before the option', { current: withRule(billRule()) }, billRule()],
        ['its own rule is from before the option while last month is on MRP', { current: withRule(billRule()), previous: lastMonthWithRule(onMrp) }, billRule()],
        ['nothing stored, last month\'s rule from before the option', { previous: lastMonthWithRule(billRule()) }, billRule()],
        ['nothing stored, last month names the final sale price', { previous: lastMonthWithRule(billRule({ base: FINAL_PRICE })) }, billRule({ base: FINAL_PRICE })],
    ]) {
        for (const [user, written] of [[superAdmin, billRule({ base: FINAL_PRICE })], [admin, effective]]) {
            const db = incentiveDb(state);
            try {
                const reply = await saveSeptember(withBillRule(billRule()), user);
                assert.equal(reply.status, 200, `${label} (${user.role}): ${JSON.stringify(reply.body)}`);
                assert.deepEqual(JSON.parse(db.storedRule()), written, `${label} (${user.role})`);
                assert.equal(db.client().at(-1).sql, 'COMMIT', label);
                if (state.current) assert.equal(db.client().some((c) => c.params[0] === 29), false, `${label}: a month with its own plan never looks at last month`);
            } finally { db.restore(); }
        }
    }
    /* No rule is in effect: a Super admin's old page creates one, on the final sale price. (An admin cannot create a rule at all.) */
    for (const [label, state] of [
        ['the month has a plan and no rule', { current: withRule(null), previous: lastMonthWithRule(onMrp) }],
        ['nothing stored anywhere', {}],
        ['only a settings row, holding an MRP rule, and no plan last month', { current: { settings: { ...SETTINGS_ROW, kitty_bill: onMrp } }, previous: { settings: { ...SETTINGS_ROW, kitty_bill: onMrp } } }],
    ]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(billRule()), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(JSON.parse(db.storedRule()), billRule({ base: FINAL_PRICE }), label);
        } finally { db.restore(); }
    }

    /* A payload that NAMES its base was loaded after that release and is never refused for this: a Super admin
       puts an MRP month back on the final sale price. A month with a plan of its own takes no look at last month
       for it. A month with nothing stored does since 10-Oct-2026 midday (it did not before): the rule comes
       without a method, and only last month's plan says whether the month is on a rule by upsell, which a save
       that never saw it must not undo. */
    for (const state of [{ current: withRule(onMrp) }, { previous: lastMonthWithRule(onMrp) }]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(billRule({ base: FINAL_PRICE })), superAdmin);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.deepEqual(JSON.parse(db.storedRule()), billRule({ base: FINAL_PRICE }));
            const lastMonth = db.client().filter((c) => c.params[0] === 29 || c.params[0] === '2001-08-01');
            if (state.current) assert.deepEqual(lastMonth, [], 'a month with a plan of its own needs no look at last month');
            else assert.deepEqual([lastMonth.length, lastMonth.some((c) => /FOR UPDATE/.test(c.sql))], [6, false], 'last month\'s header and its five lists, without locking another month');
        } finally { db.restore(); }
    }

    /* No rule at all is not "a rule sent without its base": a null has no base to leave out, on any page. On a month
       whose effective rule is on MRP a Super admin's null still clears the rule, and an admin's null is still the
       change only a Super admin may make (403), never a page to load again (422). */
    for (const [label, state] of [
        ['the month\'s own rule is on MRP', { current: withRule(onMrp) }],
        ['nothing stored for the month, last month on MRP', { previous: lastMonthWithRule(onMrp) }],
    ]) {
        let db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(null), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.equal(db.storedRule(), null, `${label}: the rule is cleared`);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
        } finally { db.restore(); }
        db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(null));
            assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], label);
            assert.equal(db.client().at(-1).sql, 'ROLLBACK', `${label}: rolled back`);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
        } finally { db.restore(); }
    }
});

test('RSO incentive: "Bill value from" is part of the rule, so only a Super admin changes it - an admin\'s save that names another base is refused (403) with nothing written, and one that sends the rule back as it was shown keeps the stored rule exactly, the key neither added nor dropped (scripted database)', async () => {
    /* Refused: the base an admin sends is not the one the month is on. */
    for (const [label, state, sent] of [
        ['a rule from before the option, to MRP', { current: withRule(billRule()) }, billRule({ base: MRP })],
        ['from the final sale price to MRP', { current: withRule(billRule({ base: FINAL_PRICE })) }, billRule({ base: MRP })],
        ['from MRP to the final sale price', { current: withRule(billRule({ base: MRP })) }, billRule({ base: FINAL_PRICE })],
        ['a rule that is off, to MRP', { current: withRule(billRule({ enabled: false })) }, billRule({ enabled: false, base: MRP })],
        ['last month\'s MRP changed on the first save of the month', { previous: lastMonthWithRule(billRule({ base: MRP })) }, billRule({ base: FINAL_PRICE })],
        ['last month\'s rule from before the option moved to MRP on the first save', { previous: lastMonthWithRule(billRule()) }, billRule({ base: MRP })],
        /* A stored base that is neither of the two cannot have come from a save: it equals nothing an admin can send. */
        ['a stored base that is not a base, sent as the final sale price', { current: withRule(billRule({ base: 'MRP' })) }, billRule({ base: FINAL_PRICE })],
        ['a stored base that is not a base, sent as MRP', { current: withRule(billRule({ base: 'MRP' })) }, billRule({ base: MRP })],
        ['a stored base of null, sent without one', { current: withRule(billRule({ base: null })) }, billRule()],
    ]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(sent));
            assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], label);
            const tx = db.client().map((c) => c.sql);
            assert.equal(tx.at(-1), 'ROLLBACK', `${label}: rolled back`);
            assert.equal(tx.filter((sql) => /FOR UPDATE/.test(sql)).length, 5, `${label}: decided on the locked before-state`);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
        } finally { db.restore(); }
    }

    /* Kept: the admin's page sends the rule back as GET showed it. What is written is the stored rule itself. */
    for (const [label, stored, sent] of [
        ['stored without the key, sent back naming the final sale price (the page after the release)', billRule(), billRule({ base: FINAL_PRICE })],
        ['stored without the key, sent back without it (a page from before)', billRule(), billRule()],
        ['stored naming the final sale price, sent back the same', billRule({ base: FINAL_PRICE }), billRule({ base: FINAL_PRICE })],
        ['stored naming the final sale price, sent back without the key', billRule({ base: FINAL_PRICE }), billRule()],
        ['stored on MRP, sent back on MRP as typed text', billRule({ base: MRP }), billRule({ base: MRP, min_share_pct: ' 50 ', amount_diamond: '100', note: 'x' })],
        ['stored on MRP and switched off', billRule({ base: MRP, enabled: false }), billRule({ base: MRP, enabled: false })],
    ]) {
        const db = incentiveDb({ current: withRule(stored), previous: lastMonthWithRule(billRule({ base: MRP, amount_diamond: 999 })) });
        try {
            const reply = await saveSeptember(withBillRule(sent));
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            const written = JSON.parse(db.storedRule());
            assert.deepEqual(written, stored, `${label}: the rule is kept`);
            assert.equal('base' in written, 'base' in stored, `${label}: the key is neither added nor dropped`);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
        } finally { db.restore(); }
    }

    /* A Super admin changes it either way, and that is all the save changes on the rule. */
    for (const [stored, sent] of [
        [billRule(), billRule({ base: MRP })], [billRule({ base: FINAL_PRICE }), billRule({ base: MRP })], [billRule({ base: MRP }), billRule({ base: FINAL_PRICE })],
        /* A stored base that is not a base is put right by a Super admin's save, never by an admin's. */
        [billRule({ base: 'MRP' }), billRule({ base: MRP })],
    ]) {
        const db = incentiveDb({ current: withRule(stored) });
        try {
            const reply = await saveSeptember(withBillRule(sent), superAdmin);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.deepEqual(JSON.parse(db.storedRule()), sent);
        } finally { db.restore(); }
    }
});

test('RSO incentive: last month\'s "Bill value from" travels with last month\'s rule - GET shows it for a month with nothing saved or with only a settings row, an admin\'s first save carries it into the month unchanged, and a rule stored without the key comes back without it (scripted database)', async () => {
    const onMrp = billRule({ base: MRP, min_share_pct: 60 });
    const lastMonth = { slabs: [slabRow('diamond', 1, 'own_target'), slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: onMrp } };
    const importedRow = { settings: { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_bill: billRule({ base: FINAL_PRICE }) } };

    const copied = await readSeptember({ previous: lastMonth });
    assert.deepEqual([copied.source, copied.kittyBill], ['last_month', onMrp]);
    const followed = await readSeptember({ current: importedRow, previous: lastMonth });
    assert.deepEqual([followed.source, followed.kittyBill], ['last_month', onMrp], 'last month\'s rule, not the one on the month\'s own settings row');
    /* GET returns a rule as it is stored: no key is made up for a rule saved before the option existed. */
    for (const stored of [billRule(), billRule({ base: FINAL_PRICE }), onMrp]) {
        const saved = await readSeptember({ current: withRule(stored), previous: lastMonth });
        assert.deepEqual([saved.source, saved.kittyBill, 'base' in saved.kittyBill], ['saved', stored, 'base' in stored]);
    }

    /* The admin's page sends back what GET showed, and last month's rule, its base included, is written into the month. */
    for (const current of [{}, importedRow]) {
        const db = incentiveDb({ current, previous: lastMonth });
        try {
            const reply = await saveSeptember(withBillRule(copied.kittyBill));
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.deepEqual(JSON.parse(db.storedRule()), onMrp);
            assert.equal(db.client().at(-1).sql, 'COMMIT');
        } finally { db.restore(); }
    }
});

/* ── Owner 10-Oct-2026 midday: Kitty on bill by upsell, the rule's method (see the PG test above) ── */

test('RSO incentive: a method that is not the one there is, or a minimum multiple that is not a number above 0, is refused naming the field, before any database call; what a Super admin\'s save writes for a rule by upsell is the complete rule, with no share and no base (scripted database)', async () => {
    const base = { settings: {}, slabs: { diamond: [] }, tagBonuses: [], gates: [], specialTags: [] };
    const calls = await withoutDatabase(async () => {
        const expect400 = async (kittyBill, user, field, message) => {
            const reply = await call(saveIncentive, { user, body: { month: '2001-08', config: { ...base, kittyBill } } });
            assert.deepEqual([reply.status, reply.body], [400, { list: 'kittyBill', field, code: 'INVALID_TARGET_INPUT', message }], `${JSON.stringify(kittyBill)}, ${user.role}`);
        };
        /* Not a near miss, not a blank, not the name of another thing. Checked the same whether the rule is on or off,
           whoever sends it, and whatever else the payload holds: a rule that names a method is never read as a
           discount-share rule. */
        for (const method of ['SLS_UPSELL', 'sls_upsell ', 'upsell', 'discount_share', 'mrp_with_tax', '', null, true, false, 0, 1, [UPSELL], { is: UPSELL }]) {
            for (const [enabled, user] of [[true, superAdmin], [false, superAdmin], [true, admin]]) {
                await expect400(upsellRule({ enabled, method }), user, 'method', 'Kitty on bill: the method must be sls_upsell.');
                await expect400(billRule({ enabled, base: MRP, method }), user, 'method', 'Kitty on bill: the method must be sls_upsell.');
            }
        }
        /* The multiple: blank is refused like every other figure of the rule, and it must be above 0. */
        for (const user of [superAdmin, admin]) {
            for (const min_multiple of ['', '  ', null, undefined, 'two', true, Number.NaN, {}]) {
                await expect400(upsellRule({ min_multiple }), user, 'min_multiple', 'Kitty on bill: minimum bill ÷ SLS must be a number.');
            }
            for (const min_multiple of [0, '0', -2]) await expect400(upsellRule({ min_multiple }), user, 'min_multiple', 'Kitty on bill: minimum bill ÷ SLS must be more than 0.');
            await expect400(upsellRule({ min_multiple: 1e6 }), user, 'min_multiple', 'Kitty on bill: minimum bill ÷ SLS is too large.');
            /* Switched off, the rule is still stored whole, so it is checked the same. */
            await expect400(upsellRule({ enabled: false, min_multiple: '' }), user, 'min_multiple', 'Kitty on bill: minimum bill ÷ SLS must be a number.');
            /* The amounts, the table and the Others choice are checked as on the discount share. */
            await expect400(upsellRule({ amount_antique: '' }), user, 'amount_antique', 'Kitty on bill: Antique bill amount must be a number.');
            await expect400(upsellRule({ amount_gold_plain: -1 }), user, 'amount_gold_plain', 'Kitty on bill: Gold Plain bill amount cannot be negative.');
            await expect400(upsellRule({ mix: 'gold_plain' }), user, 'mix', 'Kitty on bill: the table of which rate a bill gets is missing.');
            await expect400(upsellRule({ others_as: 'count' }), user, 'others_as', 'Kitty on bill: Others items must be ignore or gold_plain.');
        }
        /* A rule without a method is still asked for its share: the multiple does not stand in for it. */
        const { min_share_pct: _share, ...noShare } = billRule();
        await expect400({ ...noShare, min_multiple: 2 }, superAdmin, 'min_share_pct', 'Kitty on bill: minimum Kitty share % must be a number.');
    });
    assert.equal(calls, 0);

    /* What is written. `sent` is the rule as a page sends it; the month has a plan and no rule yet. */
    for (const [label, sent, written] of [
        ['as the page sends it', upsellRule(), upsellRule()],
        ['numbers as typed, with a share and a base left over from the old form', upsellRule({ min_multiple: ' 2.5 ', amount_gold_plain: '30', min_share_pct: 50, base: MRP, note: 'x', mix: { ...BILL_RULE.mix, extra: 'diamond' } }),
            upsellRule({ min_multiple: 2.5, amount_gold_plain: 30 })],
        ['a share and a base that would be refused on a discount-share rule', upsellRule({ min_share_pct: '', base: 'MRP' }), upsellRule()],
        ['a rule that is off; on only when literally true', upsellRule({ enabled: 'yes', min_multiple: 3 }), upsellRule({ enabled: false, min_multiple: 3 })],
    ]) {
        const db = incentiveDb({ current: withRule(null) });
        try {
            const reply = await saveSeptember(withBillRule(sent), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(JSON.parse(db.storedRule()), written, label);
            assert.deepEqual(Object.keys(JSON.parse(db.storedRule())), UPSELL_RULE_KEYS, `${label}: the eight keys of the contract, in its order`);
        } finally { db.restore(); }
    }
    /* A complete payload whose rule is by multiple. A month with a plan of its own takes no look at last month for
       it. A month with nothing stored does since 10-Oct-2026 afternoon (it did not before): a rule by multiple is
       what a page loaded before that release sends, and only last month's plan says whether the month is on a rule
       by upsell %, which a save that never saw it must not undo. With none in effect the save is taken as it was. */
    for (const state of [{ current: withRule(null), previous: lastMonthWithRule(billRule({ base: MRP })) }, { previous: lastMonthWithRule(billRule({ base: MRP })) }, { previous: lastMonthWithRule(upsellRule({ min_multiple: 5 })) }]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(upsellRule()), superAdmin);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.deepEqual(JSON.parse(db.storedRule()), upsellRule());
            const lastMonth = db.client().filter((c) => c.params[0] === 29 || c.params[0] === '2001-08-01');
            if (state.current) assert.deepEqual(lastMonth, [], 'a month with a plan of its own needs no look at last month');
            else assert.deepEqual([lastMonth.length, lastMonth.some((c) => /FOR UPDATE/.test(c.sql))], [6, false], 'last month\'s header and its five lists, without locking another month');
            assert.equal(db.client().at(-1).sql, 'COMMIT');
        } finally { db.restore(); }
    }
});

test('RSO incentive: a rule sent without a method - a page loaded before 10-Oct-2026 midday - is refused (422) inside the transaction wherever the month\'s effective rule is by upsell, for a Super admin and an admin alike and before the 403; where no rule by upsell is in effect it is taken as the discount-share rule it is (scripted database)', async () => {
    const byUpsell = upsellRule();
    /* Refused. `sent` never names a method: with its base (the page of the morning of 10-Oct-2026) or without (the
       page of 9-Oct-2026). Effective = the month's own rule when the month has a plan, else last month's. */
    for (const [label, state, sent] of [
        ['the month\'s own rule is by upsell, the page names the final sale price', { current: withRule(byUpsell) }, billRule({ base: FINAL_PRICE })],
        ['its own rule is by upsell, the page names MRP', { current: withRule(byUpsell) }, billRule({ base: MRP })],
        ['its own rule is by upsell, the page names no base', { current: withRule(byUpsell) }, billRule()],
        ['its own rule is by upsell and switched off', { current: withRule(upsellRule({ enabled: false })) }, billRule({ base: MRP, enabled: false })],
        ['its own rule is by upsell, and the payload changes an amount too', { current: withRule(byUpsell) }, billRule({ base: MRP, amount_diamond: 500 })],
        ['its own rule is by upsell, whatever last month is on', { current: withRule(byUpsell), previous: lastMonthWithRule(billRule({ base: MRP })) }, billRule({ base: MRP })],
        ['nothing stored for the month, last month by upsell', { previous: lastMonthWithRule(byUpsell) }, billRule({ base: MRP })],
        ['nothing stored for the month, last month by upsell and switched off', { previous: lastMonthWithRule(upsellRule({ enabled: false })) }, billRule({ base: FINAL_PRICE })],
        /* The RSO targets import leaves a settings row; a rule on that row is not the month's plan (owner 9-Oct-2026). */
        ['only a settings row in the month, last month by upsell',
            { current: { settings: { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_bill: billRule({ base: MRP }) } }, previous: lastMonthWithRule(byUpsell) }, billRule({ base: MRP })],
    ]) {
        for (const user of [superAdmin, admin]) {
            const db = incentiveDb(state);
            try {
                const reply = await saveSeptember(withBillRule(sent), user);
                assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], `${label} (${user.role})`);
                const tx = db.client().map((c) => c.sql);
                assert.equal(tx[0], 'BEGIN', label);
                assert.equal(tx.at(-1), 'ROLLBACK', `${label}: rolled back`);
                assert.equal(tx.includes('COMMIT'), false, label);
                assert.equal(tx.filter((sql) => /FOR UPDATE/.test(sql)).length, 5, `${label}: decided on the locked before-state`);
                assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
                assert.deepEqual(db.calls.filter((c) => c.via === 'release').map((c) => c.params), [[undefined]], `${label}: the connection goes back to the pool`);
            } finally { db.restore(); }
        }
    }

    /* Taken. No rule by upsell is in effect, so a rule without a method changes no method: it is the discount-share
       rule it always was, and a Super admin's save writes it as before. A rule on a month's settings row alone, or on
       last month's, is not in effect (owner 9-Oct-2026): GET showed none. */
    for (const [label, state] of [
        ['the month has a plan and no rule, last month by upsell', { current: withRule(null), previous: lastMonthWithRule(byUpsell) }],
        ['the month has a discount-share rule of its own, last month by upsell', { current: withRule(billRule({ base: MRP })), previous: lastMonthWithRule(byUpsell) }],
        ['nothing stored anywhere', {}],
        ['only a settings row, holding a rule by upsell, and no plan last month', { current: { settings: { ...SETTINGS_ROW, kitty_bill: byUpsell } }, previous: { settings: { ...SETTINGS_ROW, kitty_bill: byUpsell } } }],
    ]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(billRule({ base: MRP })), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(JSON.parse(db.storedRule()), billRule({ base: MRP }), label);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
        } finally { db.restore(); }
    }

    /* No rule at all is not "a rule sent without its method": a null has none to leave out, on any page. On a month
       whose effective rule is by upsell a Super admin's null still clears the rule, and an admin's null is still the
       change only a Super admin may make (403), never a page to load again (422). */
    for (const [label, state] of [
        ['the month\'s own rule is by upsell', { current: withRule(byUpsell) }],
        ['nothing stored for the month, last month by upsell', { previous: lastMonthWithRule(byUpsell) }],
    ]) {
        let db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(null), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.equal(db.storedRule(), null, `${label}: the rule is cleared`);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
        } finally { db.restore(); }
        db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(null));
            assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], label);
            assert.equal(db.client().at(-1).sql, 'ROLLBACK', `${label}: rolled back`);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
        } finally { db.restore(); }
        /* And the payload that does not carry the rule at all is refused as it always was. */
        db = incentiveDb(state);
        try {
            const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN }, superAdmin);
            assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], label);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
        } finally { db.restore(); }
    }

    /* A stored method that is not the one there is cannot have come from a save. It is no rule by upsell, so a page
       from before is not sent away to reload: a Super admin's save puts the rule right, an admin's is refused (403). */
    for (const [user, status] of [[superAdmin, 200], [admin, 403]]) {
        const db = incentiveDb({ current: withRule(upsellRule({ method: 'upsell' })) });
        try {
            const reply = await saveSeptember(withBillRule(billRule({ base: MRP })), user);
            assert.equal(reply.status, status, `${user.role}: ${JSON.stringify(reply.body)}`);
            if (status === 200) assert.deepEqual(JSON.parse(db.storedRule()), billRule({ base: MRP }));
            else assert.deepEqual([reply.body, db.writes()], [SUPER_ADMIN_ONLY, []]);
        } finally { db.restore(); }
    }
});

test('RSO incentive: the method and the minimum multiple are part of the rule, so only a Super admin sets or changes them - an admin\'s save that would is refused (403) with nothing written, moving a discount-share month to upsell included; one that sends the rule back as it was shown keeps the stored rule exactly, on either method (scripted database)', async () => {
    const byUpsell = upsellRule();
    /* Refused: what an admin sends is not the rule the month is on. */
    for (const [label, state, sent] of [
        ['the multiple raised', { current: withRule(byUpsell) }, upsellRule({ min_multiple: 3 })],
        ['the multiple lowered, as typed text', { current: withRule(byUpsell) }, upsellRule({ min_multiple: '1.5' })],
        ['switched off', { current: withRule(byUpsell) }, upsellRule({ enabled: false })],
        ['switched on', { current: withRule(upsellRule({ enabled: false })) }, upsellRule()],
        ['an amount changed', { current: withRule(byUpsell) }, upsellRule({ amount_diamond: 500 })],
        ['one mix mapped elsewhere', { current: withRule(byUpsell) }, upsellRule({ mix: { ...BILL_RULE.mix, 'gold_plain+diamond': 'diamond' } })],
        ['Others items counted', { current: withRule(byUpsell) }, upsellRule({ others_as: 'gold_plain' })],
        ['cleared', { current: withRule(byUpsell) }, null],
        ['created where the month has none', { current: withRule(null) }, upsellRule()],
        ['created in a month with nothing stored and no last month', {}, upsellRule()],
        /* Moving a month off the discount share is changing its rule, whichever base it is on. */
        ['a rule from before the base option, moved to upsell', { current: withRule(billRule()) }, upsellRule()],
        ['a rule on the final sale price, moved to upsell', { current: withRule(billRule({ base: FINAL_PRICE })) }, upsellRule()],
        ['a rule on MRP, moved to upsell', { current: withRule(billRule({ base: MRP })) }, upsellRule()],
        ['a rule on MRP that is off, moved to upsell', { current: withRule(billRule({ base: MRP, enabled: false })) }, upsellRule({ enabled: false })],
        ['last month\'s discount-share rule moved to upsell on the first save of the month', { previous: lastMonthWithRule(billRule({ base: MRP })) }, upsellRule()],
        ['last month\'s multiple changed on the first save of the month', { previous: lastMonthWithRule(upsellRule({ min_multiple: 3 })) }, upsellRule()],
        ['last month\'s rule by upsell cleared on the first save of the month', { previous: lastMonthWithRule(byUpsell) }, null],
        /* A stored method that is not the one there is, or a stored multiple that is not a number, equals nothing an admin can send. */
        ['a stored method that is not a method', { current: withRule(upsellRule({ method: 'upsell' })) }, upsellRule()],
        ['a stored method that is not a method, on a rule that is otherwise the discount-share rule sent', { current: withRule({ ...billRule({ base: MRP }), method: 'upsell' }) }, billRule({ base: MRP })],
        ['a stored method of null', { current: withRule(upsellRule({ method: null })) }, upsellRule()],
        ['a stored multiple that is blank', { current: withRule(upsellRule({ min_multiple: '' })) }, upsellRule()],
        ['a stored rule by upsell with no multiple', { current: withRule({ ...billRule(), method: UPSELL }) }, upsellRule()],
    ]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(sent));
            assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], label);
            const tx = db.client().map((c) => c.sql);
            assert.equal(tx[0], 'BEGIN', label);
            assert.equal(tx.at(-1), 'ROLLBACK', `${label}: rolled back`);
            assert.equal(tx.includes('COMMIT'), false, label);
            assert.equal(tx.filter((sql) => /FOR UPDATE/.test(sql)).length, 5, `${label}: decided on the locked before-state`);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
            assert.deepEqual(db.calls.filter((c) => c.via === 'release').map((c) => c.params), [[undefined]], `${label}: the connection goes back to the pool`);
        } finally { db.restore(); }
    }

    /* Kept: the admin's page sends the rule back as GET showed it. What is written is the stored rule itself, not the
       payload's copy of it. The page of an admin never moves a discount-share rule: it sends that back as it is. */
    for (const [label, stored, sent] of [
        ['a rule by upsell that is on', byUpsell, upsellRule()],
        ['sent back as typed text, with keys the server does not know', byUpsell, upsellRule({ min_multiple: ' 2 ', amount_gold_plain: '25', amount_diamond: '1e2', note: 'x', mix: { ...BILL_RULE.mix, extra: 'diamond' } })],
        ['sent back with a share and a base left over', byUpsell, upsellRule({ min_share_pct: 50, base: MRP })],
        ['a rule by upsell that is off, on another multiple', upsellRule({ enabled: false, min_multiple: 2.5, others_as: 'gold_plain' }), upsellRule({ enabled: false, min_multiple: '2.5', others_as: 'gold_plain' })],
        ['stored with its numbers as text', { ...upsellRule(), min_multiple: '2', amount_diamond: '100.00' }, upsellRule()],
        ['a discount-share rule on MRP, sent back as it is', billRule({ base: MRP }), billRule({ base: MRP })],
        ['a discount-share rule from before the base option, sent back naming the final sale price', billRule(), billRule({ base: FINAL_PRICE })],
    ]) {
        const db = incentiveDb({ current: withRule(stored), previous: lastMonthWithRule(upsellRule({ min_multiple: 9, amount_diamond: 999 })) });
        try {
            /* The admin moves Diamond to showroom share in the same save: that part is theirs. */
            const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: { diamond: 'showroom_share', antique: 'own_target' }, kittyBill: sent });
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            const written = JSON.parse(db.storedRule());
            assert.deepEqual(written, stored, `${label}: the rule is kept`);
            assert.deepEqual(Object.keys(written), Object.keys(stored), `${label}: no key is added or dropped`);
            assert.deepEqual(db.slabInserts().map((row) => row[2]), ['showroom_share', 'showroom_share', 'own_target', 'own_target'], label);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
            assert.equal(db.calls.some((c) => c.params[0] === 29 || c.params[0] === '2001-08-01'), false, `${label}: a month with its own plan never looks at last month`);
        } finally { db.restore(); }
    }

    /* A Super admin sets it, changes it and moves a month to it, from every form a discount-share rule was stored in.
       What is written is the rule that was sent, whole: nothing of the old rule's share or base stays behind. */
    for (const [label, stored, sent] of [
        ['the multiple raised', byUpsell, upsellRule({ min_multiple: 3 })],
        ['switched off', byUpsell, upsellRule({ enabled: false })],
        ['from a rule saved before the base option', billRule(), upsellRule()],
        ['from the final sale price', billRule({ base: FINAL_PRICE }), upsellRule()],
        ['from MRP, as October 2026 was saved', billRule({ base: MRP }), upsellRule()],
        ['from MRP, switched off on the way', billRule({ base: MRP }), upsellRule({ enabled: false })],
        /* A stored method that is not a method is put right by a Super admin's save, never by an admin's. */
        ['a stored method that is not a method', upsellRule({ method: 'upsell' }), upsellRule()],
    ]) {
        const db = incentiveDb({ current: withRule(stored) });
        try {
            const reply = await saveSeptember(withBillRule(sent), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(JSON.parse(db.storedRule()), sent, label);
            assert.deepEqual(Object.keys(JSON.parse(db.storedRule())), UPSELL_RULE_KEYS, label);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
        } finally { db.restore(); }
    }
});

test('RSO incentive: last month\'s rule by upsell travels whole with last month\'s plan - GET shows it for a month with nothing saved or with only a settings row, an admin\'s first save carries it into the month unchanged, and GET returns a rule as it is stored on either method (scripted database)', async () => {
    const lastRule = upsellRule({ min_multiple: 2.5, amount_gold_plain: 30, others_as: 'gold_plain' });
    const lastMonth = { slabs: [slabRow('diamond', 1, 'own_target'), slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: lastRule } };
    /* What the RSO targets import leaves in the month: a settings row. A rule on it is not the month's plan. */
    const importedRow = { settings: { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_bill: billRule({ base: MRP }) } };

    const copied = await readSeptember({ previous: lastMonth });
    assert.deepEqual([copied.source, copied.kittyBill], ['last_month', lastRule]);
    assert.deepEqual(Object.keys(copied.kittyBill), UPSELL_RULE_KEYS);
    const followed = await readSeptember({ current: importedRow, previous: lastMonth });
    assert.deepEqual([followed.source, followed.kittyBill], ['last_month', lastRule], 'last month\'s rule, not the one on the month\'s own settings row');
    /* GET returns a rule as it is stored: a rule by upsell with its eight keys, a discount-share rule with its own,
       and no key is made up for either. */
    for (const stored of [upsellRule(), upsellRule({ enabled: false, min_multiple: 3 }), billRule(), billRule({ base: MRP })]) {
        const saved = await readSeptember({ current: withRule(stored), previous: lastMonth });
        assert.deepEqual([saved.source, saved.kittyBill, Object.keys(saved.kittyBill)], ['saved', stored, Object.keys(stored)]);
    }
    /* Last month with only a settings row is no plan: nothing is copied forward from it, the rule by upsell included. */
    const template = await readSeptember({ previous: { settings: { ...SETTINGS_ROW, kitty_bill: lastRule } } });
    assert.deepEqual([template.source, template.kittyBill], ['default', null]);

    /* The admin's page sends back what GET showed, and last month's rule is written into the month whole. */
    for (const current of [{}, importedRow]) {
        const db = incentiveDb({ current, previous: lastMonth });
        try {
            const reply = await saveSeptember(withBillRule(copied.kittyBill));
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.deepEqual(JSON.parse(db.storedRule()), lastRule);
            const lastMonthReads = db.client().filter((c) => c.params[0] === 29);
            assert.equal(lastMonthReads.length, 5, 'last month\'s five lists were read on the transaction\'s connection');
            assert.ok(db.client().findIndex((c) => c.params[0] === 29) < db.client().findIndex((c) => /^\s*DELETE/.test(c.sql)), 'before anything is deleted');
            assert.equal(db.client().at(-1).sql, 'COMMIT');
        } finally { db.restore(); }
    }
});

/* ── Owner 10-Oct-2026 afternoon: Kitty on bill by upsell %, the rule in the owner's own formula (see the PG test above) ── */

test('RSO incentive: a minimum upsell % that is not a number, not above 0 or not below 100 is refused naming the field, before any database call; what a Super admin\'s save writes for a rule by upsell % is the complete rule in the contract\'s key order, with no multiple, share or base, and such a payload needs no look at last month (scripted database)', async () => {
    const base = { settings: {}, slabs: { diamond: [] }, tagBonuses: [], gates: [], specialTags: [] };
    const calls = await withoutDatabase(async () => {
        const expect400 = async (kittyBill, user, field, message) => {
            const reply = await call(saveIncentive, { user, body: { month: '2001-08', config: { ...base, kittyBill } } });
            assert.deepEqual([reply.status, reply.body], [400, { list: 'kittyBill', field, code: 'INVALID_TARGET_INPUT', message }], `${JSON.stringify(kittyBill)}, ${user.role}`);
        };
        for (const user of [superAdmin, admin]) {
            /* The %: blank and null are refused like every other figure of the rule. */
            for (const min_upsell_pct of ['', '  ', null, 'half', '50%', true, Number.NaN, {}]) {
                await expect400(pctRule({ min_upsell_pct }), user, 'min_upsell_pct', 'Kitty on bill: minimum upsell % must be a number.');
            }
            for (const min_upsell_pct of [0, '0', -5]) await expect400(pctRule({ min_upsell_pct }), user, 'min_upsell_pct', 'Kitty on bill: minimum upsell % must be more than 0.');
            /* An upsell of 100% cannot happen on a bill that has an SLS amount. */
            for (const min_upsell_pct of [100, '100', 100.01, 150]) await expect400(pctRule({ min_upsell_pct }), user, 'min_upsell_pct', 'Kitty on bill: minimum upsell % must be less than 100.');
            await expect400(pctRule({ min_upsell_pct: 1e6 }), user, 'min_upsell_pct', 'Kitty on bill: minimum upsell % is too large.');
            /* Switched off, the rule is still stored whole, so it is checked the same. */
            await expect400(pctRule({ enabled: false, min_upsell_pct: '' }), user, 'min_upsell_pct', 'Kitty on bill: minimum upsell % must be a number.');
            await expect400(pctRule({ enabled: false, min_upsell_pct: 100 }), user, 'min_upsell_pct', 'Kitty on bill: minimum upsell % must be less than 100.');
            /* The key is there, so the rule is one by upsell %: a blank in it is refused on the %, with a valid
               multiple beside it too, and the rule is never read as one by multiple. */
            await expect400(pctRule({ min_upsell_pct: null, min_multiple: 2 }), user, 'min_upsell_pct', 'Kitty on bill: minimum upsell % must be a number.');
            await expect400(upsellRule({ min_upsell_pct: '' }), user, 'min_upsell_pct', 'Kitty on bill: minimum upsell % must be a number.');
            /* The method is still checked first, and the amounts, the table and the Others choice as on every rule. */
            await expect400(pctRule({ method: 'upsell', min_upsell_pct: '' }), user, 'method', 'Kitty on bill: the method must be sls_upsell.');
            await expect400(pctRule({ amount_antique: '' }), user, 'amount_antique', 'Kitty on bill: Antique bill amount must be a number.');
            await expect400(pctRule({ amount_gold_plain: -1 }), user, 'amount_gold_plain', 'Kitty on bill: Gold Plain bill amount cannot be negative.');
            await expect400(pctRule({ mix: 'gold_plain' }), user, 'mix', 'Kitty on bill: the table of which rate a bill gets is missing.');
            await expect400(pctRule({ others_as: 'count' }), user, 'others_as', 'Kitty on bill: Others items must be ignore or gold_plain.');
        }
    });
    assert.equal(calls, 0);

    /* What is written. `sent` is the rule as a page sends it; the month has a plan and no rule yet. */
    for (const [label, sent, written] of [
        ['as the page sends it', pctRule(), pctRule()],
        ['numbers as typed, with a multiple, a share and a base left over from the old forms',
            pctRule({ min_upsell_pct: ' 33.33 ', amount_gold_plain: '30', min_multiple: 2, min_share_pct: 50, base: MRP, note: 'x', mix: { ...BILL_RULE.mix, extra: 'diamond' } }),
            pctRule({ min_upsell_pct: 33.33, amount_gold_plain: 30 })],
        ['a multiple, a share and a base that would be refused on their own rules', pctRule({ min_multiple: '', min_share_pct: '', base: 'MRP' }), pctRule()],
        ['a rule that is off; on only when literally true', pctRule({ enabled: 'yes', min_upsell_pct: 60 }), pctRule({ enabled: false, min_upsell_pct: 60 })],
    ]) {
        const db = incentiveDb({ current: withRule(null) });
        try {
            const reply = await saveSeptember(withBillRule(sent), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(JSON.parse(db.storedRule()), written, label);
            assert.deepEqual(Object.keys(JSON.parse(db.storedRule())), PCT_RULE_KEYS, `${label}: the eight keys of the contract, in its order`);
        } finally { db.restore(); }
    }
    /* A complete payload whose rule is by upsell % needs no look at last month, with or without a plan of its own in
       the month: there is nothing in it that a page could have failed to load. */
    for (const state of [{ current: withRule(null), previous: lastMonthWithRule(pctRule({ min_upsell_pct: 60 })) }, { previous: lastMonthWithRule(pctRule({ min_upsell_pct: 60 })) },
        { previous: lastMonthWithRule(upsellRule({ min_multiple: 5 })) }, { previous: lastMonthWithRule(billRule({ base: MRP })) }]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(pctRule()), superAdmin);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.deepEqual(JSON.parse(db.storedRule()), pctRule());
            assert.equal(db.client().some((c) => c.params[0] === 29 || c.params[0] === '2001-08-01'), false);
            assert.equal(db.client().at(-1).sql, 'COMMIT');
        } finally { db.restore(); }
    }
});

test('RSO incentive: a rule by multiple - a page loaded before 10-Oct-2026 afternoon - is refused (422) inside the transaction wherever the month\'s effective rule is by upsell %, for a Super admin and an admin alike and before the 403, and so, as before, is a rule without a method; where no rule by upsell % is in effect a rule by multiple is taken as it was (scripted database)', async () => {
    const byPct = pctRule();
    /* Refused. Effective = the month's own rule when the month has a plan, else last month's. */
    for (const [label, state, sent] of [
        ['the month\'s own rule is by upsell %, the page sends the multiple of 2 that pays the same bills', { current: withRule(byPct) }, upsellRule()],
        ['its own rule is by upsell %, the page sends another multiple', { current: withRule(byPct) }, upsellRule({ min_multiple: 3 })],
        ['its own rule is by upsell % and switched off', { current: withRule(pctRule({ enabled: false })) }, upsellRule({ enabled: false })],
        ['its own rule is by upsell %, and the payload changes an amount too', { current: withRule(byPct) }, upsellRule({ amount_diamond: 500 })],
        ['its own rule is by upsell %, whatever last month is on', { current: withRule(byPct), previous: lastMonthWithRule(upsellRule()) }, upsellRule()],
        ['its own rule holds both figures, which is a rule by upsell %', { current: withRule({ ...byPct, min_multiple: 2 }) }, upsellRule()],
        /* A % that is there but could not have come from a save still makes the rule one by upsell %. */
        ['its own rule is by upsell % with a % of null', { current: withRule(pctRule({ min_upsell_pct: null })) }, upsellRule()],
        ['nothing stored for the month, last month by upsell %', { previous: lastMonthWithRule(byPct) }, upsellRule()],
        ['nothing stored for the month, last month by upsell % and switched off', { previous: lastMonthWithRule(pctRule({ enabled: false })) }, upsellRule()],
        /* The RSO targets import leaves a settings row; a rule on that row is not the month's plan (owner 9-Oct-2026). */
        ['only a settings row in the month, last month by upsell %',
            { current: { settings: { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_bill: upsellRule() } }, previous: lastMonthWithRule(byPct) }, upsellRule()],
        /* The pages from before the midday release send no method: refused as they were, an effective rule by upsell being of either shape. */
        ['its own rule is by upsell %, the page names MRP', { current: withRule(byPct) }, billRule({ base: MRP })],
        ['its own rule is by upsell %, the page names no base', { current: withRule(byPct) }, billRule()],
        ['nothing stored for the month, last month by upsell %, the page names the final sale price', { previous: lastMonthWithRule(byPct) }, billRule({ base: FINAL_PRICE })],
    ]) {
        for (const user of [superAdmin, admin]) {
            const db = incentiveDb(state);
            try {
                const reply = await saveSeptember(withBillRule(sent), user);
                assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], `${label} (${user.role})`);
                const tx = db.client().map((c) => c.sql);
                assert.equal(tx[0], 'BEGIN', label);
                assert.equal(tx.at(-1), 'ROLLBACK', `${label}: rolled back`);
                assert.equal(tx.includes('COMMIT'), false, label);
                assert.equal(tx.filter((sql) => /FOR UPDATE/.test(sql)).length, 5, `${label}: decided on the locked before-state`);
                assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
                assert.deepEqual(db.calls.filter((c) => c.via === 'release').map((c) => c.params), [[undefined]], `${label}: the connection goes back to the pool`);
            } finally { db.restore(); }
        }
    }

    /* Taken. No rule by upsell % is in effect, so a rule by multiple undoes none: it is the rule the midday release
       stored, and a Super admin's save writes it as that release did. A rule on a month's settings row alone, or on
       last month's, is not in effect (owner 9-Oct-2026): GET showed none. */
    for (const [label, state] of [
        ['the month has a plan and no rule, last month by upsell %', { current: withRule(null), previous: lastMonthWithRule(byPct) }],
        ['the month has a rule by multiple of its own, last month by upsell %', { current: withRule(upsellRule({ min_multiple: 3 })), previous: lastMonthWithRule(byPct) }],
        ['the month has a discount-share rule of its own, last month by upsell %', { current: withRule(billRule({ base: MRP })), previous: lastMonthWithRule(byPct) }],
        ['nothing stored anywhere', {}],
        ['nothing stored for the month, last month on a multiple', { previous: lastMonthWithRule(upsellRule({ min_multiple: 3 })) }],
        ['nothing stored for the month, last month on the discount share', { previous: lastMonthWithRule(billRule({ base: MRP })) }],
        ['only a settings row, holding a rule by upsell %, and no plan last month', { current: { settings: { ...SETTINGS_ROW, kitty_bill: byPct } }, previous: { settings: { ...SETTINGS_ROW, kitty_bill: byPct } } }],
    ]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(upsellRule()), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(JSON.parse(db.storedRule()), upsellRule(), label);
            assert.deepEqual(Object.keys(JSON.parse(db.storedRule())), UPSELL_RULE_KEYS, `${label}: the eight keys of the midday release, in its order`);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
            if (state.current?.slabs) assert.equal(db.client().some((c) => c.params[0] === 29), false, `${label}: a month with its own plan never looks at last month`);
        } finally { db.restore(); }
    }

    /* No rule at all is not "a rule sent without its upsell %": a null has none to leave out, on any page. On a month
       whose effective rule is by upsell % a Super admin's null still clears the rule, and an admin's null is still the
       change only a Super admin may make (403), never a page to load again (422). */
    for (const [label, state] of [
        ['the month\'s own rule is by upsell %', { current: withRule(byPct) }],
        ['nothing stored for the month, last month by upsell %', { previous: lastMonthWithRule(byPct) }],
    ]) {
        let db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(null), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.equal(db.storedRule(), null, `${label}: the rule is cleared`);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
        } finally { db.restore(); }
        db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(null));
            assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], label);
            assert.equal(db.client().at(-1).sql, 'ROLLBACK', `${label}: rolled back`);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
        } finally { db.restore(); }
        /* And the payload that does not carry the rule at all is refused as it always was. */
        db = incentiveDb(state);
        try {
            const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: BASIS_OWN }, superAdmin);
            assert.deepEqual([reply.status, reply.body], [422, NOT_LOADED], label);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
        } finally { db.restore(); }
    }

    /* A stored method that is not the one there is cannot have come from a save. It is no rule by upsell, whatever
       else it holds, so a page from before is not sent away to reload: a Super admin's save puts the rule right, an
       admin's is refused (403). */
    for (const [user, status] of [[superAdmin, 200], [admin, 403]]) {
        const db = incentiveDb({ current: withRule(pctRule({ method: 'upsell' })) });
        try {
            const reply = await saveSeptember(withBillRule(upsellRule()), user);
            assert.equal(reply.status, status, `${user.role}: ${JSON.stringify(reply.body)}`);
            if (status === 200) assert.deepEqual(JSON.parse(db.storedRule()), upsellRule());
            else assert.deepEqual([reply.body, db.writes()], [SUPER_ADMIN_ONLY, []]);
        } finally { db.restore(); }
    }
});

test('RSO incentive: the minimum upsell % is part of the rule, so only a Super admin sets or changes it - an admin\'s save that would is refused (403) with nothing written, storing a month\'s multiple as an upsell % included, for a rule by upsell % never equals one by multiple; one that sends the rule back as it was shown keeps the stored rule exactly, on every shape (scripted database)', async () => {
    const byPct = pctRule();
    /* Refused: what an admin sends is not the rule the month is on. */
    for (const [label, state, sent] of [
        ['the % raised', { current: withRule(byPct) }, pctRule({ min_upsell_pct: 60 })],
        ['the % lowered, as typed text', { current: withRule(byPct) }, pctRule({ min_upsell_pct: '49.99' })],
        ['switched off', { current: withRule(byPct) }, pctRule({ enabled: false })],
        ['switched on', { current: withRule(pctRule({ enabled: false })) }, pctRule()],
        ['an amount changed', { current: withRule(byPct) }, pctRule({ amount_diamond: 500 })],
        ['one mix mapped elsewhere', { current: withRule(byPct) }, pctRule({ mix: { ...BILL_RULE.mix, 'gold_plain+diamond': 'diamond' } })],
        ['Others items counted', { current: withRule(byPct) }, pctRule({ others_as: 'gold_plain' })],
        ['cleared', { current: withRule(byPct) }, null],
        ['created where the month has none', { current: withRule(null) }, pctRule()],
        ['created in a month with nothing stored and no last month', {}, pctRule()],
        /* A rule by upsell % never equals one by multiple: not even 50% against a multiple of 2, which pay the same bills. */
        ['a multiple of 2 stored as 50%', { current: withRule(upsellRule()) }, pctRule()],
        ['a multiple of 3 stored as an upsell %', { current: withRule(upsellRule({ min_multiple: 3 })) }, pctRule({ min_upsell_pct: 66.67 })],
        ['a rule on a multiple that is off, stored as an upsell %', { current: withRule(upsellRule({ enabled: false })) }, pctRule({ enabled: false })],
        ['a multiple whose number is the % sent', { current: withRule(upsellRule({ min_multiple: 50 })) }, pctRule()],
        /* Moving a month off the discount share is changing its rule, whichever base it is on. */
        ['a rule on MRP, moved to upsell %', { current: withRule(billRule({ base: MRP })) }, pctRule()],
        ['a rule from before the base option, moved to upsell %', { current: withRule(billRule()) }, pctRule()],
        ['last month\'s multiple stored as an upsell % on the first save of the month', { previous: lastMonthWithRule(upsellRule()) }, pctRule()],
        ['last month\'s % changed on the first save of the month', { previous: lastMonthWithRule(pctRule({ min_upsell_pct: 60 })) }, pctRule()],
        ['last month\'s rule by upsell % cleared on the first save of the month', { previous: lastMonthWithRule(byPct) }, null],
        /* A stored % that is not a number, or a stored method that is not the one there is, equals nothing an admin can send. */
        ['a stored % that is blank', { current: withRule(pctRule({ min_upsell_pct: '' })) }, pctRule()],
        ['a stored % of null', { current: withRule(pctRule({ min_upsell_pct: null })) }, pctRule()],
        ['a stored % that is not a number', { current: withRule(pctRule({ min_upsell_pct: 'half' })) }, pctRule()],
        ['a stored method that is not a method', { current: withRule(pctRule({ method: 'upsell' })) }, pctRule()],
        /* A stored rule that holds both figures is one by upsell %, compared on its %: its multiple does not make it equal. */
        ['a stored rule that holds both figures, on another %', { current: withRule({ ...pctRule({ min_upsell_pct: 60 }), min_multiple: 2 }) }, pctRule()],
    ]) {
        const db = incentiveDb(state);
        try {
            const reply = await saveSeptember(withBillRule(sent));
            assert.deepEqual([reply.status, reply.body], [403, SUPER_ADMIN_ONLY], label);
            const tx = db.client().map((c) => c.sql);
            assert.equal(tx[0], 'BEGIN', label);
            assert.equal(tx.at(-1), 'ROLLBACK', `${label}: rolled back`);
            assert.equal(tx.includes('COMMIT'), false, label);
            assert.equal(tx.filter((sql) => /FOR UPDATE/.test(sql)).length, 5, `${label}: decided on the locked before-state`);
            assert.deepEqual(db.writes(), [], `${label}: nothing deleted or written`);
            assert.deepEqual(db.calls.filter((c) => c.via === 'release').map((c) => c.params), [[undefined]], `${label}: the connection goes back to the pool`);
        } finally { db.restore(); }
    }

    /* Kept: the admin's page sends the rule back as GET showed it, whatever shape it was saved in. What is written is
       the stored rule itself, not the payload's copy of it: the page of an admin never stores a rule as an upsell %. */
    for (const [label, stored, sent] of [
        ['a rule by upsell % that is on', byPct, pctRule()],
        ['sent back as typed text, with keys the server does not know', byPct, pctRule({ min_upsell_pct: ' 50.0 ', amount_gold_plain: '25', amount_diamond: '1e2', note: 'x', mix: { ...BILL_RULE.mix, extra: 'diamond' } })],
        ['sent back with a multiple, a share and a base left over', byPct, pctRule({ min_multiple: 2, min_share_pct: 50, base: MRP })],
        ['a rule by upsell % that is off, on another %', pctRule({ enabled: false, min_upsell_pct: 33.33, others_as: 'gold_plain' }), pctRule({ enabled: false, min_upsell_pct: '33.33', others_as: 'gold_plain' })],
        ['stored with its numbers as text', { ...pctRule(), min_upsell_pct: '50', amount_diamond: '100.00' }, pctRule()],
        ['stored holding both figures, sent back as it was shown', { ...pctRule(), min_multiple: 3 }, { ...pctRule(), min_multiple: 3 }],
        ['a rule by multiple, sent back as it is', upsellRule({ min_multiple: 3 }), upsellRule({ min_multiple: 3 })],
        ['a discount-share rule on MRP, sent back as it is', billRule({ base: MRP }), billRule({ base: MRP })],
        ['a discount-share rule from before the base option, sent back naming the final sale price', billRule(), billRule({ base: FINAL_PRICE })],
    ]) {
        const db = incentiveDb({ current: withRule(stored), previous: lastMonthWithRule(pctRule({ min_upsell_pct: 99, amount_diamond: 999 })) });
        try {
            /* The admin moves Diamond to showroom share in the same save: that part is theirs. */
            const reply = await saveSeptember({ ...OLD_PAYLOAD, slabBasis: { diamond: 'showroom_share', antique: 'own_target' }, kittyBill: sent });
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            const written = JSON.parse(db.storedRule());
            assert.deepEqual(written, stored, `${label}: the rule is kept`);
            assert.deepEqual(Object.keys(written), Object.keys(stored), `${label}: no key is added or dropped`);
            assert.deepEqual(db.slabInserts().map((row) => row[2]), ['showroom_share', 'showroom_share', 'own_target', 'own_target'], label);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
            assert.equal(db.calls.some((c) => c.params[0] === 29 || c.params[0] === '2001-08-01'), false, `${label}: a month with its own plan never looks at last month`);
        } finally { db.restore(); }
    }

    /* A Super admin sets it, changes it and stores a month's rule as an upsell %, from every shape a rule was stored
       in. What is written is the rule that was sent, whole: nothing of the old rule's multiple, share or base stays behind. */
    for (const [label, stored, sent] of [
        ['the % raised', byPct, pctRule({ min_upsell_pct: 60 })],
        ['switched off', byPct, pctRule({ enabled: false })],
        ['from a multiple of 2, as the midday release saved October 2026', upsellRule(), pctRule()],
        ['from a multiple of 3, the % typed', upsellRule({ min_multiple: 3 }), pctRule({ min_upsell_pct: 66.67 })],
        ['from the discount share on MRP', billRule({ base: MRP }), pctRule()],
        ['from a rule saved before the base option', billRule(), pctRule()],
        ['a stored rule that holds both figures', { ...pctRule(), min_multiple: 3 }, pctRule()],
        /* A stored % that is not a number is put right by a Super admin's save, never by an admin's. */
        ['a stored % that is not a number', pctRule({ min_upsell_pct: 'half' }), pctRule()],
    ]) {
        const db = incentiveDb({ current: withRule(stored) });
        try {
            const reply = await saveSeptember(withBillRule(sent), superAdmin);
            assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
            assert.deepEqual(JSON.parse(db.storedRule()), sent, label);
            assert.deepEqual(Object.keys(JSON.parse(db.storedRule())), PCT_RULE_KEYS, label);
            assert.equal(db.client().at(-1).sql, 'COMMIT', label);
        } finally { db.restore(); }
    }
});

test('RSO incentive: last month\'s rule by upsell % travels whole with last month\'s plan - GET shows it for a month with nothing saved or with only a settings row, an admin\'s first save carries it into the month unchanged, and GET returns a rule as it is stored, whichever of the three shapes it was saved in (scripted database)', async () => {
    const lastRule = pctRule({ min_upsell_pct: 33.33, amount_gold_plain: 30, others_as: 'gold_plain' });
    const lastMonth = { slabs: [slabRow('diamond', 1, 'own_target'), slabRow('kitty', 1, 'own_target')], settings: { ...SETTINGS_ROW, kitty_bill: lastRule } };
    /* What the RSO targets import leaves in the month: a settings row. A rule on it is not the month's plan. */
    const importedRow = { settings: { ...SETTINGS_ROW, kitty_periods_count: 3, kitty_bill: upsellRule() } };

    const copied = await readSeptember({ previous: lastMonth });
    assert.deepEqual([copied.source, copied.kittyBill], ['last_month', lastRule]);
    assert.deepEqual(Object.keys(copied.kittyBill), PCT_RULE_KEYS);
    const followed = await readSeptember({ current: importedRow, previous: lastMonth });
    assert.deepEqual([followed.source, followed.kittyBill], ['last_month', lastRule], 'last month\'s rule, not the one on the month\'s own settings row');
    /* GET returns a rule as it is stored: a rule by upsell % with its eight keys, one by multiple with its own, a
       discount-share rule with its own, and no key is made up or dropped for any of them. */
    for (const stored of [pctRule(), pctRule({ enabled: false, min_upsell_pct: 60 }), { ...pctRule(), min_multiple: 2 }, upsellRule(), upsellRule({ min_multiple: 3 }), billRule(), billRule({ base: MRP })]) {
        const saved = await readSeptember({ current: withRule(stored), previous: lastMonth });
        assert.deepEqual([saved.source, saved.kittyBill, Object.keys(saved.kittyBill)], ['saved', stored, Object.keys(stored)]);
    }
    /* Last month with only a settings row is no plan: nothing is copied forward from it, the rule by upsell % included. */
    const template = await readSeptember({ previous: { settings: { ...SETTINGS_ROW, kitty_bill: lastRule } } });
    assert.deepEqual([template.source, template.kittyBill], ['default', null]);

    /* The admin's page sends back what GET showed, and last month's rule is written into the month whole. */
    for (const current of [{}, importedRow]) {
        const db = incentiveDb({ current, previous: lastMonth });
        try {
            const reply = await saveSeptember(withBillRule(copied.kittyBill));
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            assert.deepEqual(JSON.parse(db.storedRule()), lastRule);
            assert.deepEqual(Object.keys(JSON.parse(db.storedRule())), PCT_RULE_KEYS);
            const lastMonthReads = db.client().filter((c) => c.params[0] === 29);
            assert.equal(lastMonthReads.length, 5, 'last month\'s five lists were read on the transaction\'s connection');
            assert.ok(db.client().findIndex((c) => c.params[0] === 29) < db.client().findIndex((c) => /^\s*DELETE/.test(c.sql)), 'before anything is deleted');
            assert.equal(db.client().at(-1).sql, 'COMMIT');
        } finally { db.restore(); }
    }
});
