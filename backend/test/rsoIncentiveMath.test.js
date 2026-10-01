/* GAP-03 — the rupees actually paid: worked examples for the incentive and
   manager-payout maths.

   Before this file, computeIncentive (slab pick, direction-aware gates, the
   K>=2 Kitty period engine and its negative-window claw-back) and
   computeStaffPayout (the "store sale below 80% loses a slab" demotion) had no
   test that asserted a single figure: the only coverage ran with every actual
   at 0, so no slab, gate, split or claw-back was ever executed. A wrong slab, a
   penalty that quietly stopped applying, a wrong period split or a wrong
   claw-back would pay the wrong amount and look completely normal on screen.

   Nothing in the payroll service is refactored for this file. The pure period
   splitter is reached the way targetDashboardIntegrity.test.js reaches its
   private helpers: the source is re-read, its relative imports are rewritten to
   absolute URLs (so the same local pool is used) and it is re-imported from a
   data: URL with one appended export line.

   The PostgreSQL half runs only against a newly created empty loopback
   database named by RSO_INCENTIVE_MATH_TEST_URL (DB_* must point at the same
   database). The splitter half needs no database and always runs. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { pool } from '../src/config/db.js';
import { getScoring, saveStore, saveRso, saveIncentive, saveScoring, saveStaffIncentive } from '../src/controllers/targets.controller.js';
import {
    clearScoreOverride, computeIncentive, computeStaffPayout, getRsoGrid, getScoreOverrides, getScoringConfig, saveScoreOverride,
} from '../src/services/targets.service.js';
import { computePeriodWindows } from '../src/services/kitty.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* The private pure splitter, from the real source in memory. */
const serviceUrl = new URL('../src/services/targets.service.js', import.meta.url);
const require = createRequire(serviceUrl);
const source = (await fs.readFile(serviceUrl, 'utf8')).replace(/^(import[^\n]+from )'([^']+)'/gm,
    (_, prefix, specifier) => `${prefix}'${specifier.startsWith('.') ? new URL(specifier, serviceUrl).href : pathToFileURL(require.resolve(specifier)).href}'`);
const service = await import(`data:text/javascript;base64,${Buffer.from(`${source}\nexport { kittyPeriodWindows, pooledShowrooms, showroomMean, scoredTotal };`).toString('base64')}`);
const { kittyPeriodWindows, pooledShowrooms, showroomMean, scoredTotal } = service;

/* ═════════════════ 1. The Kitty period splitter, both copies ═════════════════
   targets.service.js and kitty.service.js each hold one, and their own comments
   say the two MUST stay identical: the incentive engine divides the month with
   its copy while the sync pipeline fills kitty.period_performance with the
   other. A day that drifts between them silently moves Kitty value from one
   window to another, which moves the slab, which moves the payout. */

const SPLIT_MATRIX = [
    ['2026-07', 3], ['2026-07', 1], ['2026-07', 0], ['2026-07', null], ['2026-07', 2], ['2026-07', 31], ['2026-07', 40],
    ['2026-02', 3], ['2026-02', 28], ['2026-02', 40], ['2024-02', 3],
    ['2026-04', 3], ['2026-04', 7], ['2026-09', 4], ['2026-12', 5],
];
const daysIn = (yyyyMM) => { const [y, m] = yyyyMM.split('-').map(Number); return new Date(y, m, 0).getDate(); };

test('the July K=3 split is exactly 1-10, 11-20, 21-31, with the remainder on the LAST window', () => {
    assert.deepEqual(kittyPeriodWindows('2026-07-01', 3), [
        { no: 1, from: 1,  to: 10, days: 10, start: '2026-07-01', end: '2026-07-10' },
        { no: 2, from: 11, to: 20, days: 10, start: '2026-07-11', end: '2026-07-20' },
        { no: 3, from: 21, to: 31, days: 11, start: '2026-07-21', end: '2026-07-31' },
    ]);
});

test('K = 0, null and K greater than the month length are clamped, never left to divide by zero', () => {
    const whole = [{ no: 1, from: 1, to: 31, days: 31, start: '2026-07-01', end: '2026-07-31' }];
    for (const k of [0, null, undefined, 1, -4, 0.7, 'x']) assert.deepEqual(kittyPeriodWindows('2026-07-01', k), whole, `K=${String(k)} is one whole-month window`);
    const february = kittyPeriodWindows('2026-02-01', 40);
    assert.equal(february.length, 28, 'K is clamped to the number of days');
    assert.deepEqual(february.map((w) => w.days), Array(28).fill(1));
    assert.equal(february.at(-1).end, '2026-02-28');
});

test('every split is contiguous, covers the whole month once, and BOTH copies of the splitter agree', () => {
    for (const [yyyyMM, k] of SPLIT_MATRIX) {
        const windows = kittyPeriodWindows(`${yyyyMM}-01`, k);
        const total = daysIn(yyyyMM);
        assert.equal(windows[0].from, 1, `${yyyyMM} K=${k} starts on day 1`);
        assert.equal(windows.at(-1).to, total, `${yyyyMM} K=${k} ends on the last day`);
        assert.equal(windows.reduce((sum, w) => sum + w.days, 0), total, `${yyyyMM} K=${k} covers every day exactly once`);
        for (let i = 1; i < windows.length; i += 1) {
            assert.equal(windows[i].from, windows[i - 1].to + 1, `${yyyyMM} K=${k} window ${i + 1} follows window ${i}`);
            assert.ok(windows[i].days >= windows[i - 1].days, `${yyyyMM} K=${k}: the remainder day lands on the LAST windows, never an earlier one`);
        }
        assert.deepEqual(windows, computePeriodWindows(yyyyMM, k),
            `${yyyyMM} K=${k}: targets.service.js and kitty.service.js must split the month identically`);
    }
});

/* ═════ 1b. Owner 1-Oct-2026: an RSO who moved showroom, a negative incentive ═════
   An RSO's own sales, Kitty and collection already add up on the emp code. An
   RSO who SOLD in two or more showrooms in the month is also measured on all of
   them for the showroom-level checks (store gates, the scorecard's store target
   and manual scores). And the scorecard's payout % never scales a negative
   incentive: "jo actual value hai negative me wo hi aaye". */

test('one showroom reads exactly as before; two showrooms are pooled, and a showroom with no target is left out of both sides', () => {
    const sale = { 1: 90000, 2: 50000, 3: 7000 };
    const target = { 1: 100000, 2: 100000, 3: 0 };
    const pooled = (ids) => pooledShowrooms(ids, (id) => sale[id], (id) => target[id]);
    assert.deepEqual(pooled([1]), { actual: 90000, target: 100000 });
    assert.deepEqual(pooled([3]), { actual: 7000, target: 0 }, 'one showroom with no target reads its sale against 0, as before');
    assert.deepEqual(pooled([1, 2]), { actual: 140000, target: 200000 });
    assert.deepEqual(pooled([1, 2, 3]), { actual: 140000, target: 200000 }, 'a showroom with no target does not inflate the pooled sale');
    assert.deepEqual(pooled([]), { actual: 0, target: 0 });
    assert.deepEqual(pooledShowrooms([1], () => undefined, () => undefined), { actual: 0, target: 0 });
});

test('a manual score (Mystery Audit) is averaged over the showrooms that have one; with none entered it reads 0, as before', () => {
    const typed = { 1: 70, 2: 61, 3: null };
    const mean = (ids) => showroomMean(ids, (id) => typed[id]);
    assert.equal(mean([1]), 70);
    assert.equal(mean([1, 2]), 65.5);
    assert.equal(mean([1, 3]), 70, 'a showroom with nothing entered is skipped, not counted as 0');
    assert.equal(mean([3]), 0);
    assert.equal(mean([4]), 0);
});

test('the payout % scales a positive incentive only: a negative one is recovered in full', () => {
    assert.equal(scoredTotal(1000, 90), 900);
    assert.equal(scoredTotal(1000, 110), 1100);
    assert.equal(scoredTotal(0, 90), 0);
    assert.equal(scoredTotal(-46.6, 90), -46.6, 'September 2026, emp code 5: -46.6 stays -46.6, not -41.94');
    assert.equal(scoredTotal(-500, 110), -500, 'a payout above 100% must not deepen a claw-back either');
    assert.equal(scoredTotal(-1915.523, 90), -1915.52);
});

/* ═══════════════════ 2. The payout maths, on real rows ═══════════════════ */

const disposable = await requireDisposableUrl('RSO_INCENTIVE_MATH_TEST_URL',
    /^sunaar_rso_incentive_math_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin', id: 1, sub: 1, account_type: 'admin', full_name: 'Synthetic admin', email: 'admin@example.invalid' };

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
const ok = async (controller, req) => {
    const state = await call(controller, req);
    assert.equal(state.status, 200, JSON.stringify(state.body));
    return state.body;
};

/* Schemas this fixture does not create answer with no rows; sales, kitty,
   collections and targets are real and must reach the database. */
const ABSENT_SCHEMA = /\b(payments|crm|customer_reference|google_reviews|analytics|inventory|orders|training|vendors|integrations)\./;
const withEngines = async (fn) => {
    const query = pool.query;
    const emptied = [];
    pool.query = async function engineQuery(sql, ...rest) {
        try { return await query.call(pool, sql, ...rest); } catch (error) {
            if (!['42P01', '3F000', '42883'].includes(error?.code)) throw error;
            emptied.push(String(sql?.text ?? sql));
            return { rows: [], rowCount: 0 };
        }
    };
    try { return await fn(); } finally {
        pool.query = query;
        assert.deepEqual(emptied.filter((sql) => !ABSENT_SCHEMA.test(sql)), [], 'only queries over absent schemas were answered empty');
    }
};

const sale = (branch, date, rsoname, category, amount, tag = 'T-1') => pool.query(
    `INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, rsoname, _main_category, cat, nw, dmdwt, totaldiscount, taxamount)
     VALUES ($1,'FIXTURE',$2,$3,1,$4,$5,$6,$7,'Fixture',0,0,0,0)`,
    [date, `INV-${date}-${branch}-${category}`, tag, amount, branch, rsoname, category]);

const kittyMonth = (month, rso, branch, gross, net) => pool.query(
    `INSERT INTO kitty.monthly_performance (period_month, store_code, code, rso_name_raw, rso_name, emp_code, rso_key, _branch_id, new_value_total, net_value_total)
     VALUES ($1::date,$2,$2,$3,$3,$4,$5,$6,$7,$8)`,
    [`${month}-01`, `S${branch}`, `SYNTH-${rso}`, String(rso), `E:${rso}`, branch, gross, net]);

const kittyPeriod = (month, no, start, end, rso, branch, gross, net) => pool.query(
    `INSERT INTO kitty.period_performance (period_month, period_no, period_start, period_end, store_code, code, rso_name_raw, rso_name, emp_code, rso_key, _branch_id, new_value_total, net_value_total)
     VALUES ($1::date,$2,$3::date,$4::date,$5,$5,$6,$6,$7,$8,$9,$10,$11)`,
    [`${month}-01`, no, start, end, `S${branch}`, `SYNTH-${rso}`, String(rso), `E:${rso}`, branch, gross, net]);

const SETTINGS = { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 0, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' };
const incentive = (month, { settings = {}, slabs = {}, gates = [] }) => ok(saveIncentive, { body: { month, config: {
    settings: { ...SETTINGS, ...settings }, slabs, gates, tagBonuses: [], specialTags: [],
} } });

/* A scorecard that READS fine, scores nothing and therefore pays 100%, so every
   figure below is the incentive maths alone and not a scoring multiplier. Each
   month needs its own rows, or scoringConfigFor falls back to the owner's
   default scorecard and quietly applies a 90% payout slab. */
const neutralScoring = async (month) => {
    const { rows } = await pool.query('SELECT id FROM targets.schemes WHERE period_month=$1::date', [`${month}-01`]);
    for (const staffClass of ['rso', 'store_manager']) {
        await pool.query(`INSERT INTO targets.score_cards
            (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order)
            VALUES ($1,$2,'reference','Reference',2,'count','manual',NULL,0,'flat',0,FALSE,1)
            ON CONFLICT DO NOTHING`, [rows[0].id, staffClass]);
    }
};

/** Every head's own total must add up to the row's pre-scoring incentive. */
const headsReconcile = (row, label) => {
    const sum = Object.values(row.heads).reduce((a, h) => a + Number(h.total || 0), 0);
    assert.ok(Math.abs(sum - Number(row.base_incentive)) < 0.005, `${label}: heads ${sum} reconcile to the row total ${row.base_incentive}`);
};

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    const schema = await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await pool.query('CREATE SCHEMA IF NOT EXISTS core; CREATE SCHEMA IF NOT EXISTS hr;');
    for (const name of ['core.branches', 'hr.employees']) {
        const statement = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(statement, `Current ${name} definition is required`);
        await pool.query(statement[0]);
    }
    await pool.query(`ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS active_since date;
        CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed`);
    for (const file of ['targets-schema.sql', 'kitty-schema.sql', 'collections-schema.sql', 'sales-schema.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE SCHEMA IF NOT EXISTS audit');
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
    /* The month-partitioned sources have no partition of their own here. */
    await pool.query('CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS kitty.monthly_performance_fixture PARTITION OF kitty.monthly_performance DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS collections.daily_performance_fixture PARTITION OF collections.daily_performance DEFAULT');
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES
        (1,'A','Showroom one',TRUE,'2000-01-01'),(2,'B','Showroom two',TRUE,'2000-01-01')`);
    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
        ('901','Synthetic manager one','sm901@example.invalid','x','manager',1),
        ('902','Synthetic manager two','sm902@example.invalid','x','manager',2)`);
    await getScoringConfig({ month: '2001-07', staffClass: 'rso', user: admin });   // creates the scoring tables on demand
});

after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

test('PG: the highest slab met is paid, below the lowest threshold pays nothing, a down-gate drops exactly one slab and a gate whose metric has no target does not apply', { skip }, async () => {
    const month = '2001-07';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 1000000 }] } });
    await ok(saveRso, { body: { month, rows: [{ emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 10000, heads: [
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 10 },
        { head_slug: 'antique', method: 'salary_multiple', multiple: 10 },
    ] }] } });
    await incentive(month, {
        slabs: {
            diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 50, rate: 2, rate_type: 'pct' },
                { threshold_pct: 100, rate: 3, rate_type: 'pct' }, { threshold_pct: 150, rate: 4, rate_type: 'pct' }],
            antique: [{ threshold_pct: 50, rate: 10, rate_type: 'pct' }],
        },
        gates: [
            { head_slug: 'diamond', gate_metric: 'store_total_sale', threshold_pct: 80, slabs_down: 1, direction: 'down' },
            /* No showroom Diamond target is saved, so this one has nothing to
               measure and must NOT penalise anybody. */
            { head_slug: 'diamond', gate_metric: 'store_category_sale', threshold_pct: 80, slabs_down: 2, direction: 'down' },
        ],
    });
    await neutralScoring(month);
    await sale(1, '2001-07-05', 'SYNTH-101', 'diamond-jewellery', 100000);
    await sale(1, '2001-07-06', 'SYNTH-101', 'pjws', 10000);

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const row = payout.rows.find((r) => r.rso_key === 'E:101');
    assert.ok(row, 'the RSO is on the payout');

    /* Diamond: 100,000 of a 100,000 target = 100%, which is the 3% rung; the
       showroom sold 110,000 of a 1,000,000 target (11%), so the below-80% gate
       drops exactly one rung to 2% — not two, because the category gate has no
       target to measure. 100,000 x 2% = 2,000. */
    assert.equal(row.heads.diamond.achievement_pct, 100);
    assert.equal(row.heads.diamond.slab_down, 1);
    assert.equal(row.heads.diamond.slab_rate, 2);
    assert.deepEqual(row.heads.diamond.gates, ['store_total_sale < 80%']);
    assert.equal(row.heads.diamond.slab_pay, 2000);
    assert.equal(row.heads.diamond.total, 2000);
    /* Antique: 10,000 of a 100,000 target = 10%, below the lowest rung (50%),
       so nothing is earned — and no gate note, because no slab was reached. */
    assert.equal(row.heads.antique.achievement_pct, 10);
    assert.equal(row.heads.antique.slab_rate, 0);
    assert.equal(row.heads.antique.slab_down, 0);
    assert.deepEqual(row.heads.antique.gates, []);
    assert.equal(row.heads.antique.total, 0);

    assert.equal(row.base_incentive, 2000);
    assert.equal(row.payout_pct, 100, 'the neutral scorecard pays in full, so these are the incentive figures alone');
    assert.equal(row.total, 2000);
    assert.equal(payout.grandTotal, 2000);
    headsReconcile(row, 'E:101');
});

test('PG: two down-gates take the STRONGEST single penalty rather than adding, never drop below the floor rung, and an up-gate never passes the top rung', { skip }, async () => {
    const month = '2001-08';
    await ok(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 1000000 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 100000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 10000 },
    ] } });
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 10000, heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 1, salary: 10000, heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] },
        { emp_code: '103', rso_name: 'Synthetic RSO C', branch_id: 2, salary: 5000,  heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] },
    ] } });
    await incentive(month, {
        slabs: { diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 25, rate: 2, rate_type: 'pct' },
            { threshold_pct: 50, rate: 3, rate_type: 'pct' }, { threshold_pct: 75, rate: 4, rate_type: 'pct' },
            { threshold_pct: 100, rate: 5, rate_type: 'pct' }] },
        gates: [
            { head_slug: 'diamond', gate_metric: 'store_total_sale',     threshold_pct: 80,  slabs_down: 1, direction: 'down' },
            { head_slug: 'diamond', gate_metric: 'kitty_vs_store_kitty', threshold_pct: 80,  slabs_down: 2, direction: 'down' },
            { head_slug: 'diamond', gate_metric: 'store_total_sale',     threshold_pct: 100, slabs_down: 1, direction: 'up'   },
        ],
    });
    await neutralScoring(month);
    await sale(1, '2001-08-05', 'SYNTH-101', 'diamond-jewellery', 100000);
    await sale(1, '2001-08-06', 'SYNTH-102', 'diamond-jewellery', 10000);
    await sale(2, '2001-08-07', 'SYNTH-103', 'diamond-jewellery', 50000);

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));

    /* Showroom one misses both gates: sale 110,000 of 1,000,000 (11%) and Kitty
       0 of 100,000 (0%). The penalty is the strongest single rule, 2 rungs —
       NOT 1 + 2. Top rung (5%) minus two = 3%: 100,000 x 3% = 3,000. */
    const a = by.get('E:101');
    assert.equal(a.heads.diamond.achievement_pct, 100);
    assert.equal(a.heads.diamond.slab_down, 2);
    assert.equal('slab_up' in a.heads.diamond, false);
    assert.equal(a.heads.diamond.slab_rate, 3);
    assert.equal(a.heads.diamond.total, 3000);
    assert.deepEqual(a.heads.diamond.gates, ['store_total_sale < 80%', 'kitty_vs_store_kitty < 80%']);
    headsReconcile(a, 'E:101');

    /* The same two rungs off a person who was already on the bottom rung must
       floor at the bottom rung, never below it: 10,000 x 1% = 100. */
    const b = by.get('E:102');
    assert.equal(b.heads.diamond.achievement_pct, 10);
    assert.equal(b.heads.diamond.slab_down, 2);
    assert.equal(b.heads.diamond.slab_rate, 1);
    assert.equal(b.heads.diamond.total, 100);

    /* Showroom two beat its sale target, so the up-gate applies to someone
       already on the TOP rung — it must stay there, at 5%: 50,000 x 5% = 2,500. */
    const c = by.get('E:103');
    assert.equal(c.heads.diamond.achievement_pct, 100);
    assert.equal(c.heads.diamond.slab_up, 1);
    assert.equal(c.heads.diamond.slab_down, 0);
    assert.equal(c.heads.diamond.slab_rate, 5);
    assert.equal(c.heads.diamond.total, 2500);
    assert.deepEqual(c.heads.diamond.gates, ['store_total_sale ≥ 100% ↑1']);

    assert.equal(payout.grandTotal, 3000 + 100 + 2500);
});

test('PG: the staff below-80% demotion takes a rung off Diamond and Antique ONLY - never Sale, never Kitty - and does NOT fire when no showroom sale target is saved', { skip }, async () => {
    const month = '2001-09';
    /* Showroom one has a sale target it misses (so the gate fires) and a Kitty
       target it beats; showroom two has neither saved. */
    await ok(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale',  method: 'absolute', param: 100000 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 50000 },
    ] } });
    await ok(saveStaffIncentive, { query: { staff_class: 'store_manager' }, body: { month, config: {
        staff_class: 'store_manager',
        slabs: {
            sale:    [{ threshold_pct: 0, rate: 1000, rate_type: 'flat' }, { threshold_pct: 80, rate: 2000, rate_type: 'flat' }],
            diamond: [{ threshold_pct: 0, rate: 100, rate_type: 'flat' }, { threshold_pct: 10, rate: 200, rate_type: 'flat' }, { threshold_pct: 20, rate: 300, rate_type: 'flat' }],
            antique: [{ threshold_pct: 0, rate: 50, rate_type: 'flat' }, { threshold_pct: 20, rate: 150, rate_type: 'flat' }, { threshold_pct: 30, rate: 250, rate_type: 'flat' }],
            /* A REAL Kitty ladder, so the Kitty head is actually computed in a
               gated showroom. With an empty ladder headPay returns null and the
               exclusion is never exercised: a refactor that started passing the
               gate to Kitty would silently cut the payout and stay green. */
            kitty:   [{ threshold_pct: 0, rate: 100, rate_type: 'flat' }, { threshold_pct: 20, rate: 300, rate_type: 'flat' }],
        },
    } } });
    await neutralScoring(month);
    for (const branch of [1, 2]) {
        await sale(branch, '2001-09-05', `SYNTH-10${branch}`, 'gold-plain', 25000);
        await sale(branch, '2001-09-06', `SYNTH-10${branch}`, 'diamond-jewellery', 10000);
        await sale(branch, '2001-09-07', `SYNTH-10${branch}`, 'pjws', 15000);
    }
    /* Showroom one only: gross 15,000 of the 50,000 Kitty target = 30%. */
    await kittyMonth(month, 901, 1, 15000, 9000);

    const payout = await withEngines(() => computeStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    const by = new Map(payout.rows.map((r) => [r.emp_code, r]));

    /* Showroom one: 50,000 of a 100,000 sale target = 50%, so the gate fires.
       Diamond is 10,000 of 50,000 = 20% (the 300 rung) and drops one rung to
       200; Antique is 15,000 of 50,000 = 30% (the 250 rung) and drops to 150.
       Sale itself is never gated: 50% is the 1,000 rung. Kitty is not gated
       either: 30% keeps its own 300 rung, not the 100 rung below it.
       1,000+200+150+300 = 1,650. */
    const one = by.get('901');
    assert.equal(one.heads.sale.achievement_pct, 50);
    assert.equal(one.heads.sale.slab_down, 0, 'the Sale head is never demoted by its own gate');
    assert.equal(one.heads.sale.slab_pay, 1000);
    assert.equal(one.heads.diamond.achievement_pct, 20);
    assert.equal(one.heads.diamond.slab_down, 1);
    assert.equal(one.heads.diamond.slab_pay, 200);
    assert.deepEqual(one.heads.diamond.gates, ['store sale < 80%']);
    assert.equal(one.heads.antique.achievement_pct, 30);
    assert.equal(one.heads.antique.slab_down, 1);
    assert.equal(one.heads.antique.slab_pay, 150);
    /* The Kitty head is computed in the SAME gated showroom and is untouched by
       the gate: targets.service.js passes gate=false for Kitty. Demoting it
       would pay 100 instead of 300 and cut this manager by 200 a month. */
    assert.equal(one.heads.kitty.actual, 15000, 'the Kitty rung is picked on GROSS new value');
    assert.equal(one.heads.kitty.net_value, 9000);
    assert.equal(one.heads.kitty.achievement_pct, 30);
    assert.equal(one.heads.kitty.slab_down, 0, 'the store-sale gate never touches the Kitty head');
    assert.deepEqual(one.heads.kitty.gates, []);
    assert.equal(one.heads.kitty.slab_pay, 300);
    assert.equal(one.heads.kitty.total, 300);
    assert.equal(one.total, 1650);
    headsReconcile(one, '901');

    /* Showroom two sold exactly the same, but has NO sale target saved. The
       achievement is unknown, not 0, so the penalty must not fire at all:
       Diamond keeps 300 and Antique keeps 250. The Sale head itself earns
       nothing, because there is no achievement to place on its ladder. */
    const two = by.get('902');
    assert.equal(two.heads.sale.target, 0);
    assert.equal(two.heads.sale.target_blank, true);
    assert.equal(two.heads.sale.slab_pay, 0);
    assert.equal(two.heads.diamond.slab_down, 0, 'no saved sale target means no measurable gate, so no demotion');
    assert.equal(two.heads.diamond.slab_pay, 300);
    assert.deepEqual(two.heads.diamond.gates, []);
    assert.equal(two.heads.antique.slab_down, 0);
    assert.equal(two.heads.antique.slab_pay, 250);
    /* No Kitty target and no Kitty row here: the achievement is unknown, not 0,
       so the head earns nothing rather than dropping onto the lowest rung. */
    assert.equal(two.heads.kitty.target, 0);
    assert.equal(two.heads.kitty.target_blank, true);
    assert.equal(two.heads.kitty.slab_pay, 0);
    assert.equal(two.heads.kitty.slab_down, 0);
    assert.equal(two.total, 550);
    headsReconcile(two, '902');

    assert.equal(payout.grandTotal, 2200);
});

test('PG: Kitty picks its slab on GROSS new value and pays on NET', { skip }, async () => {
    const month = '2001-10';
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 100000 }] },
    ] } });
    await incentive(month, { slabs: { kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 100, rate: 2, rate_type: 'pct' }] } });
    await neutralScoring(month);
    await kittyMonth(month, 101, 1, 100000, 60000);

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const row = payout.rows.find((r) => r.rso_key === 'E:101');
    /* Gross 100,000 of a 100,000 target = 100%, which is the 2% rung. The rung
       is chosen on gross, but the money is paid on net: 60,000 x 2% = 1,200.
       Paying on gross would be 2,000; choosing the rung on net (60%) would be
       600. Both are wrong. */
    assert.equal(row.heads.kitty.actual, 100000);
    assert.equal(row.heads.kitty.net_value, 60000);
    assert.equal(row.heads.kitty.achievement_pct, 100);
    assert.equal(row.heads.kitty.pay, 1200);
    assert.equal(row.heads.kitty.negative_cut, 0);
    assert.equal(row.heads.kitty.total, 1200);
    assert.equal(row.total, 1200);
    headsReconcile(row, 'E:101');
});

test('PG: with K=3 the window targets sum to the month exactly, and a negative window claws back at the previous PAID window rate', { skip }, async () => {
    const month = '2001-12';                         // 31 days -> 1-10, 11-20, 21-31
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 1000000 }] } });
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 10000 }] },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 2, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 10000 }] },
        { emp_code: '103', rso_name: 'Synthetic RSO C', branch_id: 2, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 10000 }] },
    ] } });
    await incentive(month, {
        settings: { kitty_periods_count: 3, kitty_negative_basis: 'prev_period_slab', kitty_negative_deduct_pct: 20 },
        slabs: { kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 100, rate: 5, rate_type: 'pct' }] },
        gates: [{ head_slug: 'kitty', gate_metric: 'store_total_sale', threshold_pct: 80, slabs_down: 1, direction: 'down' }],
    });
    await neutralScoring(month);
    const WINDOWS = [[1, '2001-12-01', '2001-12-10'], [2, '2001-12-11', '2001-12-20'], [3, '2001-12-21', '2001-12-31']];
    for (const [rso, branch, data] of [
        [101, 1, [[3333.33, 2000], [0, 0], [0, -1000]]],
        [102, 2, [[3333.33, 2000], [0, 0], [0, -1000]]],
        [103, 2, [[0, -500], [0, 0], [0, 0]]],
    ]) {
        for (const [no, start, end] of WINDOWS) await kittyPeriod(month, no, start, end, rso, branch, data[no - 1][0], data[no - 1][1]);
        await kittyMonth(month, rso, branch, data.reduce((s, d) => s + d[0], 0), data.reduce((s, d) => s + d[1], 0));
    }

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));

    /* A 10,000 monthly target over three windows: 3,333.33 + 3,333.33 + 3,333.34.
       The paise remainder lands on the LAST window and the three add up to the
       month exactly — a window short by a paisa moves the slab. */
    const a = by.get('E:101');
    assert.equal(a.heads.kitty.periods_count, 3);
    assert.equal('periods_stale' in a.heads.kitty, false, 'the stored windows match the computed split');
    assert.equal('reconcile' in a.heads.kitty, false, 'the window nets add up to the month net');
    assert.deepEqual(a.heads.kitty.periods.map((p) => [p.no, p.from, p.to, p.days, p.target]), [
        [1, '2001-12-01', '2001-12-10', 10, 3333.33],
        [2, '2001-12-11', '2001-12-20', 10, 3333.33],
        [3, '2001-12-21', '2001-12-31', 11, 3333.34],
    ]);
    assert.equal(a.heads.kitty.periods.reduce((s, p) => s + p.target, 0), 10000);

    /* Showroom one misses its sale target, so every window drops one rung.
       Window 1 makes its target (100%) but is paid at the gated 1%, not 5%:
       2,000 x 1% = 20. Window 2 is flat zero, so it is NOT an achieved slab and
       carries nothing forward. Window 3 is -1,000 and is clawed back at window
       1's PAID rate, 1% = 10, not at the configured 20% (which would be 200)
       and not at the ungated 5% (which would be 50). 20 - 10 = 10. */
    assert.equal(a.heads.kitty.slab_down, 1);
    assert.deepEqual(a.heads.kitty.periods.map((p) => [p.slab_rate, p.pay, p.negative_cut]), [[1, 20, 0], [1, 0, 0], [null, 0, 10]]);
    assert.equal(a.heads.kitty.periods[2].cut_rate, 1);
    assert.equal(a.heads.kitty.periods[2].cut_from_period, 1, 'the claw-back names the window whose slab it takes back');
    assert.equal(a.heads.kitty.pay, 20);
    assert.equal(a.heads.kitty.negative_cut, 10);
    assert.equal(a.heads.kitty.total, 10);
    assert.equal(a.total, 10);
    headsReconcile(a, 'E:101');

    /* The same three windows in a showroom with NO sale target: the gate cannot
       be measured, so nothing is demoted. Window 1 pays 2,000 x 5% = 100 and
       window 3 claws back 1,000 x 5% = 50. */
    const b = by.get('E:102');
    assert.equal(b.heads.kitty.slab_down, 0);
    assert.deepEqual(b.heads.kitty.periods.map((p) => [p.slab_rate, p.pay, p.negative_cut]), [[5, 100, 0], [1, 0, 0], [null, 0, 50]]);
    assert.equal(b.heads.kitty.periods[2].cut_rate, 5);
    assert.equal(b.heads.kitty.total, 50);

    /* Nothing was ever paid before the negative window, so the claw-back falls
       back to the admin-set percentage: 500 x 20% = 100, and the month is -100. */
    const c = by.get('E:103');
    assert.deepEqual(c.heads.kitty.periods.map((p) => [p.pay, p.negative_cut]), [[0, 100], [0, 0], [0, 0]]);
    assert.equal(c.heads.kitty.periods[0].cut_rate, 20);
    assert.equal('cut_from_period' in c.heads.kitty.periods[0], false, 'no earlier window paid, so none is named');
    assert.equal(c.heads.kitty.total, -100);
    assert.equal(c.total, -100);

    assert.equal(payout.grandTotal, 10 + 50 - 100);
});

/* ═════════ 3. Owner decision 24-Sep-2026: "Sort slabs by threshold on save" ═════════
   A ladder is now STORED in ascending threshold order (equal thresholds keep
   their entry order), so Slab 1, 2, 3 and a tag bonus's "From slab" mean the
   same rung on every screen. The engine already sorted before picking a rung,
   so no payout may move: each case below computes the payout with the rows
   sorted by the new save, then puts the rows back in the order they were
   typed (what the old save stored) and computes it again. */
const tiersOf = async (month, staffClass, head) => (await pool.query(
    `SELECT s.tier, s.threshold_pct::float AS threshold FROM targets.incentive_slabs s JOIN targets.schemes m ON m.id = s.scheme_id
      WHERE m.period_month = $1::date AND s.staff_class = $2 AND s.head_slug = $3 ORDER BY s.tier`,
    [`${month}-01`, staffClass, head])).rows.map((r) => [r.tier, r.threshold]);
/** Re-number one ladder's rows to the typed order, as the old save stored it. */
const storeAsTyped = async (month, staffClass, head, typedThresholds) => {
    const scope = [`${month}-01`, staffClass, head];
    const where = `scheme_id = (SELECT id FROM targets.schemes WHERE period_month = $1::date) AND staff_class = $2 AND head_slug = $3`;
    await pool.query(`UPDATE targets.incentive_slabs SET tier = tier + 100 WHERE ${where}`, scope);
    for (const [index, threshold] of typedThresholds.entries()) {
        await pool.query(`UPDATE targets.incentive_slabs SET tier = $4 WHERE ${where} AND threshold_pct = $5`, [...scope, index + 1, threshold]);
    }
};

test('PG: a shuffled RSO ladder is stored in threshold order and pays exactly what it paid stored as typed, tag bonus "From slab" included', { skip }, async () => {
    const month = '2002-01';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    await ok(saveRso, { body: { month, rows: [{ emp_code: '111', rso_name: 'Synthetic RSO S', branch_id: 1, salary: 10000, heads: [
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 10 },
    ] }] } });
    const typed = [100, 0, 150, 50];
    const rates = { 0: 1, 50: 2, 100: 3, 150: 4 };
    await ok(saveIncentive, { body: { month, config: {
        settings: SETTINGS, gates: [], specialTags: [],
        slabs: { diamond: typed.map((threshold) => ({ threshold_pct: threshold, rate: rates[threshold], rate_type: 'pct' })) },
        /* From slab 3: the 100% rung only once the ladder is read in threshold order. */
        tagBonuses: [{ head_slug: 'diamond', main_category: null, tag_threshold: 40000, bonus_pct: 1, min_tier: 3 }],
    } } });
    assert.deepEqual(await tiersOf(month, 'rso', 'diamond'), [[1, 0], [2, 50], [3, 100], [4, 150]], 'the save stores the ladder in threshold order');
    await neutralScoring(month);
    await sale(1, '2002-01-05', 'SYNTH-111', 'diamond-jewellery', 100000, '100');

    const sorted = await withEngines(() => computeIncentive({ month, user: admin }));
    await storeAsTyped(month, 'rso', 'diamond', typed);
    assert.deepEqual(await tiersOf(month, 'rso', 'diamond'), [[1, 100], [2, 0], [3, 150], [4, 50]], 'rows put back in the typed order');
    const asTyped = await withEngines(() => computeIncentive({ month, user: admin }));

    const rowOf = (payout) => payout.rows.find((r) => r.rso_key === 'E:111');
    /* 100,000 of a 100,000 target = 100%, the 3% rung (slab 3): 3,000, plus
       the tag bonus from slab 3: 1% of 100,000 = 1,000. */
    assert.equal(rowOf(sorted).heads.diamond.slab_rate, 3);
    assert.equal(rowOf(sorted).heads.diamond.slab_pay, 3000);
    assert.equal(rowOf(sorted).heads.diamond.tag_bonus_pay, 1000);
    assert.deepEqual(rowOf(asTyped).heads, rowOf(sorted).heads, 'every head pays the same either way');
    assert.equal(rowOf(asTyped).total, rowOf(sorted).total);
    assert.equal(asTyped.grandTotal, sorted.grandTotal);
});

test('PG: a shuffled staff ladder is stored in threshold order and pays exactly what it paid stored as typed; scoring tiers are stored top band last', { skip }, async () => {
    const month = '2002-02';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    const typed = [80, 0, 125, 100];
    const rates = { 0: 1000, 80: 2000, 100: 4000, 125: 6000 };
    await ok(saveStaffIncentive, { query: { staff_class: 'store_manager' }, body: { month, config: {
        staff_class: 'store_manager',
        slabs: { sale: typed.map((threshold) => ({ threshold_pct: threshold, rate: rates[threshold], rate_type: 'flat' })), diamond: [], antique: [], kitty: [] },
    } } });
    assert.deepEqual(await tiersOf(month, 'store_manager', 'sale'), [[1, 0], [2, 80], [3, 100], [4, 125]]);
    await neutralScoring(month);
    await sale(1, '2002-02-05', 'SYNTH-101', 'gold-plain', 110000);

    const sorted = await withEngines(() => computeStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    await storeAsTyped(month, 'store_manager', 'sale', typed);
    const asTyped = await withEngines(() => computeStaffPayout({ month, staffClass: 'store_manager', user: admin }));
    const managerOf = (payout) => payout.rows.find((r) => r.emp_code === '901');
    /* 110,000 of a 100,000 target = 110%: the 100% rung, ₹4,000 flat. */
    assert.equal(managerOf(sorted).heads.sale.slab_pay, 4000);
    assert.deepEqual(managerOf(asTyped).heads, managerOf(sorted).heads);
    assert.equal(managerOf(asTyped).total, managerOf(sorted).total);
    assert.equal(asTyped.grandTotal, sorted.grandTotal);

    /* Scoring payout tiers: ascending "up to %", the blank top band last —
       the order payoutFor already reads them in. */
    const loaded = await ok(getScoring, { query: { month, staff_class: 'rso' } });
    const shuffled = [{ up_to_pct: null, payout_pct: 120 }, { up_to_pct: 90, payout_pct: 90 }, { up_to_pct: 124.99, payout_pct: 110 }, { up_to_pct: 100.99, payout_pct: 100 }];
    await ok(saveScoring, { body: { month, staff_class: 'rso', config: { ...loaded, slabs: shuffled, expected_version: loaded.config_version } } });
    const { rows } = await pool.query(`SELECT s.tier, s.up_to_pct::float AS up_to, s.payout_pct::float AS payout FROM targets.score_payout_slabs s
        JOIN targets.schemes m ON m.id = s.scheme_id WHERE m.period_month = $1::date AND s.staff_class = 'rso' ORDER BY s.tier`, [`${month}-01`]);
    assert.deepEqual(rows.map((r) => [r.tier, r.up_to, r.payout]), [[1, 90, 90], [2, 100.99, 100], [3, 124.99, 110], [4, null, 120]]);
});

/* ═════ 4. Owner 1-Oct-2026 (see 1b): the same two rules on real rows ═════ */

test('PG: an RSO who sold in two showrooms is gated and scored on both pooled, and a negative incentive is not scaled by the payout %', { skip }, async () => {
    const month = '2002-03';
    await ok(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 100000 },
    ] } });
    await ok(saveRso, { body: { month, rows: [
        { emp_code: '121', rso_name: 'Synthetic RSO M', branch_id: 2, salary: 10000, heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] },
        { emp_code: '123', rso_name: 'Synthetic RSO N', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', method: 'absolute', param: 10000 }] },
    ] } });
    await incentive(month, {
        settings: { kitty_negative_deduct_pct: 10 },
        slabs: {
            diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 50, rate: 2, rate_type: 'pct' }, { threshold_pct: 100, rate: 3, rate_type: 'pct' }],
            kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }],
        },
        gates: [{ head_slug: 'diamond', gate_metric: 'store_total_sale', threshold_pct: 80, slabs_down: 1, direction: 'down' }],
    });
    /* One pooled store parameter and one manual one; the payout ladder pays
       90% up to a score of 100 and 110% above it. */
    const { rows: [scheme] } = await pool.query('SELECT id FROM targets.schemes WHERE period_month=$1::date', [`${month}-01`]);
    await pool.query(`INSERT INTO targets.score_cards
        (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order) VALUES
        ($1,'rso','store_target','Store Target',1,'percent','auto','store_sale',100,'pct',50,TRUE,1),
        ($1,'rso','mystery_audit','Mystery Audit',1,'percent','manual',NULL,100,'pct',50,TRUE,2)`, [scheme.id]);
    await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
        VALUES ($1,'rso',1,100,90),($1,'rso',2,NULL,110)`, [scheme.id]);
    await pool.query(`INSERT INTO targets.score_manual (scheme_id, staff_class, param_key, branch_id, value)
        VALUES ($1,'rso','mystery_audit',1,90),($1,'rso','mystery_audit',2,70)`, [scheme.id]);

    /* Showroom one sells 150,000 of its 100,000 target (150%); showroom two
       50,000 of 100,000 (50%). RSO 121 sold in BOTH: 40,000 in one on the 5th,
       then 50,000 in two on the 20th, so two is where they sold most. RSO 123
       sold nothing and has only a negative Kitty month in showroom one. */
    await sale(1, '2002-03-05', 'SYNTH-122', 'gold-plain', 110000);
    await sale(1, '2002-03-05', 'SYNTH-121', 'diamond-jewellery', 40000);
    await sale(2, '2002-03-20', 'SYNTH-121', 'diamond-jewellery', 50000);
    await kittyMonth(month, 123, 1, 0, -5000);

    const payout = await withEngines(() => computeIncentive({ month, user: admin }));
    const by = new Map(payout.rows.map((r) => [r.rso_key, r]));
    const param = (row, key) => row.scoring.params.find((p) => p.param_key === key);

    const moved = by.get('E:121');
    assert.deepEqual(moved.showrooms, [{ code: 'A', from: '2002-03-05', to: '2002-03-05' }, { code: 'B', from: '2002-03-20', to: '2002-03-20' }]);
    /* Diamond adds up on the emp code: 90,000 of a 100,000 target = 90%, the 2%
       rung. The store gate pools both showrooms, 200,000 of 200,000 = 100%, so
       no rung is lost. On showroom two alone (50%) it would have paid 1%. */
    assert.equal(moved.heads.diamond.actual, 90000);
    assert.equal(moved.heads.diamond.slab_down, 0);
    assert.deepEqual(moved.heads.diamond.gates, []);
    assert.equal(moved.heads.diamond.slab_rate, 2);
    assert.equal(moved.heads.diamond.total, 1800);
    /* Scored on both: store 200,000 of 200,000 = 100% (50 points) and Mystery
       Audit the mean of 90 and 70 = 80 (40 points). 90 is the 90% band. */
    assert.equal(param(moved, 'store_target').base, 200000);
    assert.equal(param(moved, 'store_target').actual, 200000);
    assert.deepEqual(param(moved, 'store_target').showrooms, ['A', 'B']);
    assert.equal(param(moved, 'mystery_audit').actual, 80);
    assert.deepEqual(param(moved, 'mystery_audit').showrooms, ['A', 'B']);
    assert.equal(moved.scoring.total_score_pct, 90);
    assert.equal(moved.payout_pct, 90);
    assert.equal(moved.total, 1620);
    assert.equal('payout_rate_applied' in moved.scoring, false, 'a positive incentive is scaled as before');
    headsReconcile(moved, 'E:121');

    /* One showroom: read exactly as before, with no showroom list. Store 150%
       (75 points) + Mystery Audit 90 (45) = 120, the 110% band. The Kitty net
       -5,000 is cut at 10% = -500; scaled it would be -550, but a negative
       incentive is recovered in full. */
    const stayed = by.get('E:123');
    assert.equal('showrooms' in stayed, false);
    assert.equal('showrooms' in param(stayed, 'store_target'), false);
    assert.equal(param(stayed, 'store_target').base, 100000);
    assert.equal(param(stayed, 'mystery_audit').actual, 90);
    assert.equal(stayed.scoring.total_score_pct, 120);
    assert.equal(stayed.payout_pct, 110);
    assert.equal(stayed.base_incentive, -500);
    assert.equal(stayed.total, -500);
    assert.equal(stayed.scoring.payout_rate_applied, false);
    headsReconcile(stayed, 'E:123');

    assert.equal(payout.grandTotal, 1620 - 500);
});

/* ═════ 4b. Owner 1-Oct-2026: manual scoring numbers ═════ */

test('PG: an admin\'s manual number replaces a parameter\'s calculated score - one person\'s beats everyone\'s, and Remove brings the calculated number back', { skip }, async () => {
    const month = '2003-08';
    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    await ok(saveRso, { body: { month, rows: ['151', '152'].map((code) => ({ emp_code: code, rso_name: `Synthetic RSO ${code}`, branch_id: 1, salary: 10000,
        heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] })) } });
    await incentive(month, { slabs: { diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }] } });
    /* Two parameters that score nothing by themselves here (no reviews, no
       audit entered), weighted 40 + 60; a score up to 75 pays 50%, above it 100%. */
    const { rows: [scheme] } = await pool.query('SELECT id FROM targets.schemes WHERE period_month=$1::date', [`${month}-01`]);
    await pool.query(`INSERT INTO targets.score_cards
        (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order) VALUES
        ($1,'rso','google_review','Google Review',2,'count','auto','google_review',10,'flat',40,TRUE,1),
        ($1,'rso','mystery_audit','Mystery Audit',1,'percent','manual',NULL,100,'pct',60,TRUE,2)`, [scheme.id]);
    await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
        VALUES ($1,'rso',1,75,50),($1,'rso',2,NULL,100)`, [scheme.id]);
    for (const [day, code] of [['05', '151'], ['06', '152']]) await sale(1, `2003-08-${day}`, `SYNTH-${code}`, 'diamond-jewellery', 50000);

    const payoutOf = async () => new Map((await withEngines(() => computeIncentive({ month, user: admin }))).rows.map((r) => [r.rso_key, r]));
    let by = await payoutOf();
    const line = (key, param) => by.get(key).scoring.params.find((p) => p.param_key === param);
    /* Calculated: both parameters 0, so the 50% band: 50,000 x 1% = 500 → 250. */
    assert.deepEqual([by.get('E:151').scoring.total_score_pct, by.get('E:151').total], [0, 250]);

    const set = (paramKey, subject, score) => saveScoreOverride({ month, staffClass: 'rso', paramKey, subject, score, user: admin, sourceRef: 'test' });
    await set('google_review', '*', 40);        // everyone: full Google Review marks
    await set('mystery_audit', '*', 60);        // everyone: full Mystery Audit marks
    await set('google_review', 'E:152', 10);    // one person: their own number beats everyone's
    await assert.rejects(set('google_review', 'E:151', 41), (error) => error.status === 400, 'never above the weightage');
    await assert.rejects(saveScoreOverride({ month, staffClass: 'rso', paramKey: 'google_review', subject: '*', score: 1,
        user: { role: 'branch_manager', branch_ids: [1] } }), (error) => error.status === 403, 'admins only');

    /* 151: 40 + 60 = 100, the 100% band → 500. 152: 10 + 60 = 70, the 50% band → 250. */
    by = await payoutOf();
    assert.deepEqual([line('E:151', 'google_review').score, line('E:151', 'google_review').manual_score, line('E:151', 'google_review').auto_score], [40, true, 0]);
    assert.equal(line('E:151', 'google_review').ach_pct, 100);
    assert.deepEqual([by.get('E:151').scoring.total_score_pct, by.get('E:151').payout_pct, by.get('E:151').total], [100, 100, 500]);
    assert.equal(line('E:152', 'google_review').score, 10);
    assert.deepEqual([by.get('E:152').scoring.total_score_pct, by.get('E:152').payout_pct, by.get('E:152').total], [70, 50, 250]);

    /* The admin's list names who each number is for. */
    const listed = await getScoreOverrides({ month, staffClass: 'rso', user: admin });
    assert.deepEqual(listed.overrides.map((o) => [o.param_key, o.subject, o.score]),
        [['google_review', '*', 40], ['google_review', 'E:152', 10], ['mystery_audit', '*', 60]]);
    assert.equal(listed.overrides.find((o) => o.subject === 'E:152').subject_label, 'Synthetic RSO 152 · 152');

    /* Remove 152's own number: back to everyone's 40 → 100 → 500. */
    await clearScoreOverride({ month, staffClass: 'rso', paramKey: 'google_review', subject: 'E:152', user: admin, sourceRef: 'test' });
    by = await payoutOf();
    assert.deepEqual([line('E:152', 'google_review').score, by.get('E:152').total], [40, 500]);

    /* Each change is on the month's scoring_config history: three numbers set, one removed. */
    const { rows: [events] } = await pool.query(`SELECT COUNT(*)::int AS n FROM audit.entity_change_events
        WHERE entity_type = 'scoring_config' AND entity_id = $1 AND after_state->>'part' = 'manual_score'`, [scheme.id]);
    assert.equal(events.n, 4);
});

/* ═════ 5. Owner 1-Oct-2026: incentive follows the role held when the month ended ═════
   KEEP THIS TEST LAST: it writes backdated change history, which moves where
   that history begins for every month after it. */

test('PG: a role change moves the incentive by itself - an RSO made Floor Manager stops counting as an RSO from the month the change landed in, never earlier', { skip }, async () => {
    const month = '2003-05';
    /* Today 141 is an RSO and 142 and 143 are Floor Managers. The change
       history says 143 was made Floor Manager on 20-May (inside May) and 142
       on 10-Jun (after May ended): when May ended, 142 was still an RSO. */
    const { rows: people } = await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
        ('141','Synthetic RSO P','rso141@example.invalid','x','user',1),
        ('142','Synthetic FM Q','fm142@example.invalid','x','floor_manager',1),
        ('143','Synthetic FM R','fm143@example.invalid','x','floor_manager',1)
        RETURNING id, emp_code, full_name, email, role, branch_id, branch_ids, is_active`);
    const byCode = new Map(people.map((p) => [p.emp_code, p]));
    const madeFloorManager = (code, at) => pool.query(`INSERT INTO audit.entity_change_events
        (entity_type, entity_id, action, actor_type, actor_id, actor_name, source_ref, before_state, after_state, created_at)
        VALUES ('employee', $1, 'update', 'admin', 1, 'Synthetic admin', 'PUT /api/org/users/:accountType/:id', $2::jsonb, $3::jsonb, $4::timestamptz)`,
    [byCode.get(code).id, JSON.stringify({ ...byCode.get(code), role: 'user' }), JSON.stringify(byCode.get(code)), at]);
    await madeFloorManager('143', '2003-05-20T10:00:00+05:30');
    await madeFloorManager('142', '2003-06-10T10:00:00+05:30');

    await ok(saveStore, { body: { month, rows: [{ branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 }] } });
    await ok(saveRso, { body: { month, rows: ['141', '142', '143'].map((code) => ({
        emp_code: code, rso_name: byCode.get(code).full_name, branch_id: 1, salary: 10000,
        heads: [{ head_slug: 'diamond', method: 'salary_multiple', multiple: 10 }] })) } });
    await incentive(month, { slabs: { diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }] } });
    await neutralScoring(month);
    for (const [day, code] of [['05', '141'], ['06', '142'], ['07', '143']]) await sale(1, `2003-05-${day}`, `SYNTH-${code}`, 'diamond-jewellery', 50000);

    /* May's RSO payout: who was an RSO when May ended. 143's saved RSO target
       is not counted, and the payout names why. 142 is paid in full for May:
       50,000 of a 100,000 target = 50%, the 1% rung = 500. */
    const rso = await withEngines(() => computeIncentive({ month, user: admin }));
    assert.deepEqual(rso.rows.map((r) => r.rso_key).sort(), ['E:141', 'E:142']);
    assert.deepEqual(rso.not_rso.map((r) => [r.rso_key, r.role]), [['E:143', 'floor_manager']]);
    assert.equal(rso.rows.find((r) => r.rso_key === 'E:142').total, 500);
    assert.equal(rso.grandTotal, 1000);

    /* Set RSO Targets keeps 143's saved target on screen, flagged as not counted. */
    const grid = await getRsoGrid({ month, user: admin, unpaged: true });
    assert.deepEqual(grid.rows.filter((r) => r.not_rso_role).map((r) => [r.rso_key, r.not_rso_role]), [['E:143', 'floor_manager']]);

    /* May's Floor Manager roster is who held that role when May ended. */
    const fm = await withEngines(() => computeStaffPayout({ month, staffClass: 'floor_manager', user: admin }));
    assert.deepEqual(fm.rows.map((r) => r.emp_code).sort(), ['143']);
    /* Both are Floor Managers today, so a running month pays both: the June
       change moves the months from June on, never May. */
    const running = await withEngines(() => computeStaffPayout({ month: '2099-01', staffClass: 'floor_manager', user: admin }));
    assert.deepEqual(running.rows.map((r) => r.emp_code).sort(), ['142', '143']);
});
