/* W1-08 â€” Targets and Kitty config guards.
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
    saveStore, saveRso, getStaffIncentive, saveStaffIncentive, getScoring, saveScoring, saveIncentive,
} from '../src/controllers/targets.controller.js';
import { getConfig, saveConfig, startBackfill } from '../src/controllers/kitty.controller.js';
import { cutoffFingerprint, normaliseCutoffInput, DEFAULT_CUTOFF } from '../src/services/kittyStorage.service.js';
import { fitsColumn } from '../src/services/targets.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('TARGET_CONFIG_GUARDS_TEST_URL',
    /^sunaar_target_config_guards_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin', id: 1, sub: 1, account_type: 'admin', full_name: 'Synthetic admin' };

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

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ PostgreSQL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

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
    assert.deepEqual(invalid.body, { message: 'Row 2 (showroom 1 Â· diamond): target value must be a number.', code: 'INVALID_TARGET_INPUT',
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

    // OQ-16: numeric values keep today's clamp (blank or 0 â†’ default, below 1 â†’ 1, 7.5 â†’ 7), and the reply lists each one.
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

/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ stubbed database â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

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
        await expect400(saveStore, { rows: [{ branch_id: 1, head_slug: 'sale', param: 1e12 }] }, { message: 'Row 1 (showroom 1 Â· sale): target value is too large.' });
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
            [{ fromMonth: '2026-13', toMonth: '2026-01' }, 'Invalid month range â€” use YYYY-MM.'],
            [{ fromMonth: '0000-01', toMonth: '0000-02' }, 'Invalid month range â€” use YYYY-MM.'],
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
            if (/FROM targets\.(incentive_slabs|score_\w+|store_targets)\b/.test(sql)) return { rows: [] };
            if (/FROM (kitty\.scheme_cutoffs|core\.v_active_branches)/.test(sql)) return { rows: [] };
            throw new Error('Unexpected query');
        };
        pool.connect = async () => ({
            query: async (sql) => {
                if (sql === 'ROLLBACK' && rollbackFails) throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' });
                if (/DELETE FROM targets\.store_targets/.test(sql)) throw Object.assign(new Error('private write failure'), { code: 'XX000' });
                return { rows: [] };
            },
            release: (err) => { released.push(err); },
        });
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
                assert.equal(released.length, 1, 'the client is released exactly once');
                if (fails) assert.ok(released[0] instanceof Error, 'a connection that could not roll back is discarded');
                else assert.equal(released[0], undefined, 'a connection that rolled back goes back to the pool');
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
