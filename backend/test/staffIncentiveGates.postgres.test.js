/* Staff gate rules, 2-Nov-2026: the real save/config and payout paths over
 * disposable PostgreSQL rows. Never reads the project .env or a real source.
 * Every run requires a NEW empty loopback STAFF_INCENTIVE_GATES_TEST_URL.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { getStaffIncentive, saveStaffIncentive, saveStore } from '../src/controllers/targets.controller.js';
import {
    computeStaffPayout, finalizeStaffPayout, getIncentiveConfig, getScoringConfig,
    getStaffIncentiveConfig, loadStaffPayout, saveIncentiveConfig, setLock,
} from '../src/services/targets.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('STAFF_INCENTIVE_GATES_TEST_URL',
    /^sunaar_staff_incentive_gates_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const CLASSES = ['store_manager', 'floor_manager', 'other_staff'];
const admin = { role: 'super_admin', id: 1, sub: 1, account_type: 'admin', full_name: 'Synthetic administrator' };
const gate = (head_slug, gate_metric = 'store_total_sale', threshold_pct = 80, direction = 'down', slabs_down = 1, gate_category = null) =>
    ({ head_slug, gate_metric, gate_category, threshold_pct, slabs_down, direction });
const legacyGates = () => [gate('diamond'), gate('antique')];
const plainGates = (gates) => gates.map((g) => ({ head_slug: g.head_slug, gate_metric: g.gate_metric,
    gate_category: g.gate_category || null, threshold_pct: Number(g.threshold_pct), slabs_down: Number(g.slabs_down), direction: g.direction || 'down' }));
const flat = (...rates) => rates.map((rate, index) => ({ threshold_pct: index * 10, rate, rate_type: 'flat' }));
const ladders = () => ({
    sale: [{ threshold_pct: 0, rate: 100, rate_type: 'flat' }, { threshold_pct: 80, rate: 200, rate_type: 'flat' }, { threshold_pct: 100, rate: 300, rate_type: 'flat' }],
    diamond: flat(10, 20, 30, 40), antique: flat(1, 2, 3, 4),
    kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 50, rate: 2, rate_type: 'pct' }, { threshold_pct: 100, rate: 3, rate_type: 'pct' }],
});
const emptyLadders = () => ({ sale: [], diamond: [], antique: [], kitty: [] });
const call = async (controller, req = {}) => {
    const state = { status: 200, body: null };
    const res = { status(n) { state.status = n; return res; }, json(body) { state.body = body; return body; } };
    await controller({ user: admin, query: {}, body: {}, ...req }, res);
    return state;
};
const ok = (reply) => { assert.equal(reply.status, 200, JSON.stringify(reply.body)); return reply.body; };
const read = async (month, staffClass = 'store_manager') => ok(await call(getStaffIncentive, { query: { month, staff_class: staffClass } }));
const save = async (month, staffClass, patch = {}, loaded = null) => {
    const current = loaded || await read(month, staffClass);
    return call(saveStaffIncentive, { body: { month, staff_class: staffClass,
        config: { ...current, ...patch, expected_version: current.config_version } } });
};
const rawState = async (month) => {
    const scheme = (await pool.query('SELECT id,staff_incentive_gates_configured FROM targets.schemes WHERE period_month=$1::date', [`${month}-01`])).rows[0];
    if (!scheme) return null;
    return { scheme,
        gates: (await pool.query('SELECT staff_class,head_slug,gate_metric,gate_category,threshold_pct,slabs_down,direction FROM targets.incentive_gates WHERE scheme_id=$1 ORDER BY staff_class,id', [scheme.id])).rows,
        slabs: (await pool.query('SELECT staff_class,head_slug,tier,threshold_pct,rate,rate_type FROM targets.incentive_slabs WHERE scheme_id=$1 ORDER BY staff_class,head_slug,tier', [scheme.id])).rows,
        audit: (await pool.query("SELECT action,before_state,after_state FROM audit.entity_change_events WHERE entity_type='incentive_config' AND entity_id=$1 ORDER BY id", [scheme.id])).rows };
};

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    const schema = await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await pool.query('CREATE SCHEMA core; CREATE SCHEMA hr;');
    for (const name of ['core.branches', 'hr.employees', 'hr.staff']) {
        const definition = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(definition, `Current ${name} definition is required`);
        await pool.query(definition[0]);
    }
    await pool.query(`ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS active_since date;
        CREATE VIEW core.v_active_branches AS SELECT id,code,name,is_active,active_since,TRUE AS sells FROM core.branches;`);
    for (const file of ['targets-schema.sql', 'kitty-schema.sql', 'collections-schema.sql', 'sales-schema.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE SCHEMA audit');
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
    await pool.query(`CREATE TABLE sales.transactions_staff_gates_fixture PARTITION OF sales.transactions DEFAULT;
        CREATE TABLE kitty.monthly_performance_staff_gates_fixture PARTITION OF kitty.monthly_performance DEFAULT;
        CREATE TABLE collections.daily_performance_staff_gates_fixture PARTITION OF collections.daily_performance DEFAULT;
        INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES
        (1,'QA1','Synthetic showroom one',TRUE,'1999-01-01'),(2,'QA2','Synthetic showroom two',TRUE,'1999-01-01');`);
    for (const [index, role] of ['manager', 'floor_manager', 'other_staff'].entries()) {
        for (const branch of [1, 2]) await pool.query(`INSERT INTO hr.employees(emp_code,full_name,email,password_hash,role,branch_id)
            VALUES ($1,$2,$3,'fixture',$4,$5)`, [`${index + 7}0${branch}`, `Synthetic ${role} ${branch}`, `${role}${branch}@example.invalid`, role, branch]);
    }
    await getScoringConfig({ month: '2000-01', staffClass: 'store_manager', user: admin });
    await read('2000-01'); // current on-demand migrations, including the marker
});
after(async () => { await pool.end(); await disposable.close(); });

/* Optional unrelated scoring sources do not exist in this fixture. Only a
 * genuine absent-schema error in those namespaces is answered empty; sales,
 * Kitty, collection and targets always reach real PostgreSQL. */
const OPTIONAL_SCHEMA = /\b(payments|crm|customer_reference|google_reviews|analytics|inventory|orders|training|vendors|integrations)\./;
const withSources = async (fn) => {
    const original = pool.query;
    pool.query = async function(sql, ...args) {
        try { return await original.call(pool, sql, ...args); }
        catch (error) {
            if (!['42P01', '3F000', '42883'].includes(error?.code) || !OPTIONAL_SCHEMA.test(String(sql?.text ?? sql))) throw error;
            return { rows: [], rowCount: 0 };
        }
    };
    try { return await fn(); } finally { pool.query = original; }
};
const setupMath = async (month, rules, staffClass = 'store_manager', { saleTarget = 200000, kittyTarget = 100000, collectionTarget = 100000 } = {}) => {
    const targets = [
        ['sale', saleTarget], ['kitty', kittyTarget], ['collection', collectionTarget], ['diamond', 20000], ['antique', 30000],
    ].filter(([, value]) => value !== null).map(([head_slug, param]) => ({ branch_id: 1, head_slug, method: 'absolute', param }));
    ok(await call(saveStore, { body: { month, rows: targets } }));
    const config = { slabs: ladders() };
    if (rules !== undefined) config.gates = rules;
    const loaded = await read(month, staffClass);
    if (rules === undefined) delete loaded.gates; // legacy client carries no new list
    ok(await save(month, staffClass, config, loaded));
    const schemeId = (await pool.query('SELECT id FROM targets.schemes WHERE period_month=$1::date', [`${month}-01`])).rows[0].id;
    for (const staff of CLASSES) await pool.query(`INSERT INTO targets.score_cards
        (scheme_id,staff_class,param_key,label,section,measure,source,target_value,target_method,weightage,is_active,sort_order)
        VALUES ($1,$2,'neutral','Synthetic neutral',2,'count','manual',0,'flat',0,FALSE,1) ON CONFLICT DO NOTHING`, [schemeId, staff]);
    for (const branch of [1, 2]) {
        for (const [category, amount] of [['gold-plain', 50000], ['diamond-jewellery', 20000], ['pjws', 30000]]) {
            await pool.query(`INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,rsoname,_main_category,cat,nw,dmdwt,totaldiscount,taxamount)
                VALUES ($1,$2,$3,$4,1,$5,$6,'Synthetic RSO 101',$7,'Synthetic',0,0,0,0)`,
            [`${month}-05`, `QA${branch}`, `SYN-${month}-${branch}-${category}`, `T-${category}`, amount, branch, category]);
        }
        await pool.query(`INSERT INTO kitty.monthly_performance(period_month,store_code,code,rso_name_raw,rso_name,emp_code,rso_key,_branch_id,new_value_total,net_value_total)
            VALUES ($1,$2,$2,'Synthetic RSO 101','Synthetic RSO','101','E:101',$3,50000,40000)`, [`${month}-01`, `QA${branch}`, branch]);
        await pool.query(`INSERT INTO collections.daily_performance(collection_date,store_code,code,rso_name_raw,rso_name,emp_code,rso_key,_branch_id,collection_value)
            VALUES ($1,$2,$2,'Synthetic RSO 101','Synthetic RSO','101','E:101',$3,75000)`, [`${month}-05`, `QA${branch}`, branch]);
    }
};
const payout = async (month, staffClass = 'store_manager', extras = {}) => withSources(() => computeStaffPayout({ month, staffClass, user: admin, today: `${month}-15`, ...extras }));
const branchOne = (result) => result.rows.find((row) => Number(row.branch_id) === 1);

test('legacy and new staff configs expose the two existing demotions for all three classes', { skip }, async () => {
    for (const staffClass of CLASSES) {
        const config = await read('2001-01', staffClass);
        assert.deepEqual(plainGates(config.gates), legacyGates());
        const oldClient = { ...config }; delete oldClient.gates;
        const saved = ok(await save('2001-01', staffClass, { slabs: ladders() }, oldClient));
        assert.deepEqual(plainGates(saved.gates), legacyGates());
    }
});

test('saving each staff class and RSO cannot change another class gate rules or version', { skip }, async () => {
    const month = '2001-03';
    const rso = await getIncentiveConfig({ month });
    await saveIncentiveConfig({ month, user: admin, payload: { ...rso, gates: [gate('diamond', 'store_total_sale', 99, 'up')] } });
    const savedVersions = new Map();
    for (const [index, staffClass] of CLASSES.entries()) {
        const saved = ok(await save(month, staffClass, { gates: [gate('kitty', 'store_total_sale', 71 + index, index === 1 ? 'up' : 'down')], slabs: ladders() }));
        savedVersions.set(staffClass, saved.config_version);
    }
    for (const [index, staffClass] of CLASSES.entries()) {
        const config = await read(month, staffClass);
        assert.deepEqual(plainGates(config.gates), [gate('kitty', 'store_total_sale', 71 + index, index === 1 ? 'up' : 'down')]);
        assert.equal(config.config_version, savedVersions.get(staffClass));
    }
    assert.deepEqual(plainGates((await getIncentiveConfig({ month })).gates), [gate('diamond', 'store_total_sale', 99, 'up')]);
    const rsoNow = await getIncentiveConfig({ month });
    await saveIncentiveConfig({ month, user: admin, payload: { ...rsoNow, gates: [] } });
    for (const staffClass of CLASSES) assert.equal((await read(month, staffClass)).config_version, savedVersions.get(staffClass), 'RSO save must not delete staff rules');
});

test('explicit empty rules survive reload, last-month fallback and save with all slab lists empty', { skip }, async () => {
    const month = '2001-05';
    for (const staffClass of CLASSES) {
        const saved = ok(await save(month, staffClass, { gates: [], slabs: emptyLadders() }));
        assert.deepEqual(saved.gates, []);
        assert.deepEqual(saved.slabs, emptyLadders());
        const next = await read('2001-06', staffClass);
        assert.deepEqual(next.gates, []);
        assert.deepEqual(next.slabs, emptyLadders());
        ok(await save('2001-06', staffClass, {}, next));
        assert.deepEqual((await read('2001-06', staffClass)).gates, []);
    }
    const state = await rawState(month);
    assert.deepEqual([...state.scheme.staff_incentive_gates_configured].sort(), [...CLASSES].sort());
});

test('a gate-only save changes version and audit; stale save cannot change rows or create audit', { skip }, async () => {
    const month = '2001-08';
    const first = ok(await save(month, 'store_manager', { slabs: ladders(), gates: legacyGates() }));
    const changed = ok(await save(month, 'store_manager', { gates: [gate('sale', 'store_total_sale', 50, 'up')] }, first));
    assert.notEqual(first.config_version, changed.config_version);
    const before = await rawState(month);
    const lastAudit = before.audit.at(-1);
    assert.deepEqual(plainGates(lastAudit.before_state.gates), legacyGates());
    assert.deepEqual(plainGates(lastAudit.after_state.gates), [gate('sale', 'store_total_sale', 50, 'up')]);
    assert.equal(lastAudit.after_state.gates_configured, true);
    const stale = await save(month, 'store_manager', { gates: [] }, first);
    assert.equal(stale.status, 409);
    assert.deepEqual(await rawState(month), before);
});

test('a legacy slab-only client preserves the current effective custom gates', { skip }, async () => {
    const month = '2001-10';
    const first = ok(await save(month, 'floor_manager', { slabs: ladders(), gates: [gate('kitty', 'collection', 90, 'up')] }));
    const oldClient = { ...first }; delete oldClient.gates;
    oldClient.slabs.sale[0].rate = 999;
    const saved = ok(await save(month, 'floor_manager', {}, oldClient));
    assert.deepEqual(plainGates(saved.gates), [gate('kitty', 'collection', 90, 'up')]);
    assert.equal(Number(saved.slabs.sale[0].rate), 999);
});

test('legacy slab-only clear retains old default fallback; explicit empty gate choice makes an empty plan intentional', { skip }, async () => {
    const month = '2003-10', staffClass = 'floor_manager';
    const defaults = await read(month, staffClass);
    delete defaults.gates;
    const first = ok(await save(month, staffClass, { slabs: ladders() }, defaults));
    delete first.gates;
    const cleared = ok(await save(month, staffClass, { slabs: emptyLadders() }, first));
    assert.equal(cleared.source, 'default');
    assert.ok(cleared.slabs.sale.length > 0);
    assert.deepEqual(plainGates(cleared.gates), legacyGates());
    const intentional = ok(await save(month, staffClass, { slabs: emptyLadders(), gates: [] }, cleared));
    assert.equal(intentional.source, 'saved');
    assert.deepEqual(intentional.slabs, emptyLadders());
    assert.deepEqual(intentional.gates, []);
});

test('a GET straddling a save returns one coherent old snapshot and version, then the next GET returns the new plan', { skip }, async () => {
    const month = '2003-12', staffClass = 'other_staff';
    const before = ok(await save(month, staffClass, { slabs: ladders(), gates: legacyGates() }));
    const originalConnect = pool.connect;
    let markPaused, resume, held = false, pendingRead, timeout;
    const paused = new Promise((resolve) => { markPaused = resolve; });
    const resumed = new Promise((resolve) => { resume = resolve; });
    pool.connect = function(callback) {
        if (typeof callback === 'function') return originalConnect.call(pool, callback);
        return originalConnect.call(pool).then((client) => {
            let readOnly = false;
            return {
                query: async (sql, ...args) => {
                    const text = String(sql?.text ?? sql);
                    if (/^BEGIN.*READ ONLY/.test(text)) readOnly = true;
                    const result = await client.query(sql, ...args);
                    if (readOnly && !held && /FROM targets\.schemes WHERE period_month/.test(text)) {
                        held = true; markPaused(); await resumed;
                    }
                    return result;
                },
                release: (...args) => client.release(...args),
            };
        });
    };
    try {
        pendingRead = read(month, staffClass);
        await Promise.race([paused, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('GET did not open a coherent read snapshot')), 3000); })]);
        clearTimeout(timeout);
        const newSlabs = ladders(); newSlabs.sale[0].rate = 999;
        const changed = ok(await save(month, staffClass, { slabs: newSlabs, gates: [] }, before));
        resume();
        const overlapping = await pendingRead;
        assert.deepEqual(overlapping.slabs, before.slabs);
        assert.deepEqual(overlapping.gates, before.gates);
        assert.equal(overlapping.config_version, before.config_version);
        const latest = await read(month, staffClass);
        assert.deepEqual(latest.slabs, changed.slabs);
        assert.deepEqual(latest.gates, []);
        assert.equal(latest.config_version, changed.config_version);
        assert.notEqual(latest.config_version, before.config_version);
    } finally {
        clearTimeout(timeout); resume(); pool.connect = originalConnect;
        if (pendingRead) await pendingRead.catch(() => {});
    }
});

test('invalid gates are refused before any rows, marker or audit change', { skip }, async () => {
    const month = '2001-12';
    const first = ok(await save(month, 'other_staff', { slabs: ladders(), gates: legacyGates() }));
    const before = await rawState(month);
    const invalid = [
        null, {}, [null], [{}], [{ ...gate('diamond'), head_slug: 'collection' }],
        [{ ...gate('diamond'), gate_metric: 'not_a_metric' }], [{ ...gate('diamond'), direction: 'sideways' }],
        [{ ...gate('diamond'), threshold_pct: 'not a number' }], [{ ...gate('diamond'), slabs_down: 1.5 }],
        [{ ...gate('diamond'), slabs_down: 0 }], [{ ...gate('diamond'), slabs_down: 32768 }],
        [{ ...gate('diamond'), gate_category: 'unrecognised-category', gate_metric: 'store_category_sale' }],
        [{ ...gate('diamond'), gate_category: '__proto__', gate_metric: 'store_category_sale' }],
        [{ ...gate('diamond'), gate_category: 'constructor', gate_metric: 'store_category_sale' }],
        ...['head_slug', 'gate_metric', 'direction', 'threshold_pct', 'slabs_down'].flatMap((field) => [
            [{ ...gate('diamond'), [field]: null }], [{ ...gate('diamond'), [field]: '' }],
            [Object.fromEntries(Object.entries(gate('diamond')).filter(([key]) => key !== field))],
        ]),
    ];
    for (const gates of invalid) {
        const reply = await save(month, 'other_staff', { gates }, first);
        assert.ok([400, 422].includes(reply.status), `Invalid gate accepted: ${JSON.stringify(gates)} -> ${JSON.stringify(reply)}`);
        assert.deepEqual(await rawState(month), before);
    }
});

test('legacy payout remains unchanged: only Diamond and Antique demote; no target means no gate', { skip }, async () => {
    const month = '2002-02';
    await setupMath(month, undefined);
    const result = await payout(month);
    const one = branchOne(result), two = result.rows.find((r) => r.branch_id === 2);
    assert.equal(one.heads.sale.total, 100);
    assert.equal(one.heads.diamond.total, 20);
    assert.equal(one.heads.antique.total, 3);
    assert.equal(one.heads.kitty.total, 800);
    assert.equal(one.base_incentive, 923);
    assert.deepEqual(one.heads.diamond.gates, ['store sale < 80%']);
    assert.deepEqual(one.heads.kitty.gates, []);
    assert.equal(two.heads.diamond.total, 30);
    assert.equal(two.heads.antique.total, 4);
    assert.equal(two.heads.diamond.slab_down, 0);
});

test('saved custom rules affect the payout of all three staff classes; saved empty gates disable legacy demotion', { skip }, async () => {
    for (const [index, staffClass] of CLASSES.entries()) {
        const month = `2002-${String(4 + index * 2).padStart(2, '0')}`;
        await setupMath(month, [gate('sale', 'store_total_sale', 50, 'up'), gate('kitty', 'collection', 80)], staffClass);
        const row = branchOne(await payout(month, staffClass));
        assert.equal(row.heads.sale.total, 200, staffClass);
        assert.equal(row.heads.kitty.total, 400, staffClass);
        assert.equal(row.heads.diamond.total, 30, staffClass);
        ok(await save(month, staffClass, { gates: [] }));
        const cleared = branchOne(await payout(month, staffClass));
        assert.equal(cleared.heads.sale.total, 100);
        assert.equal(cleared.heads.kitty.total, 800);
        assert.equal(cleared.heads.diamond.total, 30);
        assert.deepEqual(cleared.heads.diamond.gates, []);
    }
});

test('down is strict below, up includes equality, strongest shifts combine and stay inside ladder bounds', { skip }, async () => {
    const month = '2002-10';
    await setupMath(month, [
        gate('sale', 'store_total_sale', 50, 'down'), gate('sale', 'store_total_sale', 50, 'up', 2),
        gate('diamond', 'store_total_sale', 80, 'down', 2), gate('diamond', 'kitty_vs_store_kitty', 80, 'down', 1),
        gate('diamond', 'collection', 75, 'up', 1), gate('antique', 'store_total_sale', 80, 'down', 10),
        gate('kitty', 'collection', 75, 'up', 20),
    ]);
    const row = branchOne(await payout(month));
    assert.equal(row.heads.sale.total, 300, 'exact 50% does not fire down, and up caps at top');
    assert.equal(row.heads.diamond.total, 20, 'index2 - strongestDown2 + strongestUp1 = index1, not sum of all penalties');
    assert.equal(row.heads.antique.total, 1, 'down shift caps at floor rung');
    assert.equal(row.heads.kitty.total, 1200, 'up caps at top; payout rate remains on 40,000 NET');
    assert.equal(row.heads.kitty.actual, 50000, 'achievement remains on GROSS');
    assert.equal(row.base_incentive, 1521);
});

test('category, collection and Kitty gate metrics use their showroom targets and skip missing targets', { skip }, async () => {
    const month = '2002-12';
    await setupMath(month, [
        gate('diamond', 'store_category_sale', 100, 'up', 1, 'diamond-jewellery'),
        gate('antique', 'collection', 75, 'up'), gate('kitty', 'kitty_vs_store_kitty', 51, 'down'),
    ]);
    const result = await payout(month), one = branchOne(result), two = result.rows.find((r) => r.branch_id === 2);
    assert.equal(one.heads.diamond.total, 40);
    assert.equal(one.heads.antique.total, 4);
    assert.equal(one.heads.kitty.total, 400);
    assert.equal(two.heads.diamond.total, 30, 'same sales, absent category target: no promotion');
    assert.deepEqual(two.heads.diamond.gates, []);
    assert.deepEqual(two.heads.antique.gates, []);
});

test('failed collection read refuses payout and finalize without saving', { skip }, async () => {
    const month = '2003-02';
    await setupMath(month, [gate('kitty', 'collection', 80)]);
    const original = pool.query;
    pool.query = async function(sql, ...args) {
        if (/FROM collections\.daily_performance/.test(String(sql?.text ?? sql))) throw Object.assign(new Error('Synthetic unavailable collection source'), { code: '57P01' });
        return original.call(pool, sql, ...args);
    };
    try {
        await assert.rejects(() => payout(month), (error) => error.status === 409 && /unavailable|read/i.test(error.message));
        await assert.rejects(() => withSources(() => finalizeStaffPayout({ month, staffClass: 'store_manager', user: admin })), (error) => error.status === 409);
    } finally { pool.query = original; }
    assert.equal((await pool.query(`SELECT COUNT(*)::int AS n FROM targets.staff_payouts p JOIN targets.schemes s ON s.id=p.scheme_id WHERE s.period_month=$1::date`, [`${month}-01`])).rows[0].n, 0);
});

test('a collection target without source rows is unknown and does not trigger a down gate', { skip }, async () => {
    const month = '2003-08';
    await setupMath(month, [gate('kitty', 'collection', 80)]);
    await pool.query('DELETE FROM collections.daily_performance WHERE collection_date=$1::date AND _branch_id=1', [`${month}-05`]);
    const row = branchOne(await payout(month));
    assert.equal(row.heads.kitty.total, 800);
    assert.deepEqual(row.heads.kitty.gates, []);
});

test('custom gates keep what-if available without changing payout and finalized snapshots retain the original gates', { skip }, async () => {
    const month = '2003-04';
    await setupMath(month, [gate('kitty', 'collection', 80), gate('sale', 'store_total_sale', 100, 'up')]);
    const live = await payout(month), row = branchOne(live);
    assert.ok(row.what_if, 'mini-engine must reproduce the configured-gate payout');
    assert.ok(row.what_if.gates.some((g) => g.metric === 'collection'));
    const noWhatIf = branchOne(await payout(month, 'store_manager', { whatIf: false }));
    const { what_if: ignored, ...without } = row;
    assert.deepEqual(without, noWhatIf, 'what-if cannot mutate payout figures');
    await withSources(() => finalizeStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    ok(await save(month, 'store_manager', { gates: [] }));
    const frozen = await withSources(() => loadStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    assert.equal(frozen.finalized, true);
    assert.equal(branchOne(frozen).heads.kitty.total, row.heads.kitty.total);
    assert.deepEqual(branchOne(frozen).heads.kitty.gates, row.heads.kitty.gates);
    assert.equal('what_if' in branchOne(frozen), false);
    const current = await withSources(() => loadStaffPayout({ month, staffClass: 'store_manager', user: admin, live: true, whatIf: false }));
    assert.equal(branchOne(current).heads.kitty.total, 800);
});

test('locked-month rejection keeps gates unchanged for non-admin; admin amendment remains supported', { skip }, async () => {
    const month = '2003-06';
    const first = ok(await save(month, 'store_manager', { slabs: ladders(), gates: legacyGates() }));
    await setLock(month, true, admin);
    const before = await rawState(month);
    const denied = await call(saveStaffIncentive, { user: { role: 'manager', emp_code: '701', branch_id: 1 }, body: {
        month, staff_class: 'store_manager', config: { ...first, gates: [], expected_version: first.config_version },
    } });
    assert.equal(denied.status, 409);
    assert.deepEqual(await rawState(month), before);
    assert.deepEqual(ok(await save(month, 'store_manager', { gates: [] }, first)).gates, []);
});
