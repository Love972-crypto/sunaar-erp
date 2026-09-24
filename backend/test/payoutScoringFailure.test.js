/* GAP-02 â€” a scorecard that cannot be READ must never be paid as "scored 100%".

   Both payout engines used to swallow a thrown scoring read
   (`catch { console.warn(...) }`), after which the payout% was simply never
   applied: every row kept its full pre-scoring rupees, the page showed that
   inflated figure as the amount payable, and Finalize wrote it into the
   official month-end snapshot. Nothing on screen said the scorecard had not
   been read.

   Proven here, on real target / incentive / scorecard rows:
     - the happy path still applies payout_pct exactly (3,000 x 90% = 2,700);
     - a THROWN scorecard read flags the result AND every row, leaves no
       payable figure at all (total null â€” never the un-scored amount, never
       zero), and both finalizes refuse with 409 SCORING_UNAVAILABLE while
       targets.incentive_payouts / targets.staff_payouts stay untouched;
     - an EMPTY scoring config is a DIFFERENT fact: it legitimately yields
       payout 100% and must keep paying and keep finalizing, or every month
       without a scorecard would be blocked.

   Runs only against a newly created empty loopback database named by
   PAYOUT_SCORING_FAILURE_TEST_URL (DB_* must point at the same database). */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { saveStore, saveRso, saveIncentive, saveStaffIncentive } from '../src/controllers/targets.controller.js';
import {
    computeIncentive, computeStaffPayout, finalizeIncentive, finalizeStaffPayout,
    getScoringConfig, loadIncentivePayout, loadStaffPayout,
} from '../src/services/targets.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('PAYOUT_SCORING_FAILURE_TEST_URL',
    /^sunaar_payout_scoring_failure_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin', id: 1, sub: 1, account_type: 'admin', full_name: 'Synthetic admin', email: 'admin@example.invalid' };
const MONTH = '2001-06';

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
const rows = async (sql, values = []) => (await pool.query(sql, values)).rows;
const schemeId = async () => (await rows('SELECT id FROM targets.schemes WHERE period_month = $1::date', [`${MONTH}-01`]))[0].id;

/* Schemas this fixture does not create (sales, collections, crm ...) answer
   with no rows, so the engines read the REAL target and incentive rows and
   compute on zero sales. A query over a schema the fixture HAS must reach the
   database. `failScoreCards` additionally makes the scorecard read throw â€” the
   fault GAP-02 is about, injected at the database boundary rather than by
   changing the service under test. */
const ABSENT_SCHEMA = /\b(sales|payments|collections|crm|customer_reference|google_reviews|analytics|inventory|orders|training|vendors|integrations)\./;
const SCORE_CARD_READ = /SELECT[\s\S]*FROM\s+targets\.score_cards/i;
const withEngines = async (fn, { failScoreCards = false } = {}) => {
    const query = pool.query;
    const emptied = [];
    let scoreCardReads = 0;
    pool.query = async function engineQuery(sql, ...rest) {
        const text = String(sql?.text ?? sql);
        if (failScoreCards && SCORE_CARD_READ.test(text)) {
            scoreCardReads += 1;
            throw Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });
        }
        try { return await query.call(pool, sql, ...rest); } catch (error) {
            if (!['42P01', '3F000', '42883'].includes(error?.code)) throw error;
            emptied.push(text);
            return { rows: [], rowCount: 0 };
        }
    };
    try { return await fn(); } finally {
        pool.query = query;
        assert.deepEqual(emptied.filter((sql) => !ABSENT_SCHEMA.test(sql)), [], 'only queries over absent schemas were answered empty');
        if (failScoreCards) assert.ok(scoreCardReads > 0, 'the scorecard read was actually reached and made to fail');
    }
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
    await pool.query(await fs.readFile(new URL('../db/targets-schema.sql', import.meta.url), 'utf8'));
    await pool.query(await fs.readFile(new URL('../db/kitty-schema.sql', import.meta.url), 'utf8'));
    await pool.query('CREATE SCHEMA IF NOT EXISTS audit');
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES (1,'A','Showroom one',TRUE,'2000-01-01')`);
    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id)
        VALUES ('901','Synthetic showroom manager','sm901@example.invalid','x','manager',1)`);

    /* Showroom target, one RSO, and ladders whose lowest rung is 0% so a
       fixture with no sales still lands on a known slab: the incentive here is
       a flat 3,000 (RSO diamond) and a flat 2,500 (showroom manager sale). */
    assert.equal((await call(saveStore, { body: { month: MONTH, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 },
    ] } })).status, 200);
    assert.equal((await call(saveRso, { body: { month: MONTH, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 20000, heads: [
            { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
        ] },
    ] } })).status, 200);
    assert.equal((await call(saveIncentive, { body: { month: MONTH, config: {
        settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 0, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
        slabs: { diamond: [{ threshold_pct: 0, rate: 3000, rate_type: 'flat' }] },
        tagBonuses: [], gates: [], specialTags: [],
    } } })).status, 200);
    assert.equal((await call(saveStaffIncentive, { query: { staff_class: 'store_manager' }, body: { month: MONTH, config: {
        staff_class: 'store_manager',
        slabs: { sale: [{ threshold_pct: 0, rate: 2500, rate_type: 'flat' }], diamond: [], antique: [], kitty: [] },
    } } })).status, 200);

    /* The scoring tables are created on demand by the service, never by a
       schema file, so one read brings them into being before the fixture rows. */
    await getScoringConfig({ month: MONTH, staffClass: 'rso', user: admin });

    /* One scorecard parameter per class: manual, weighted 100 and met exactly
       (10 of 10) -> TotalScore 100% -> the "up to 100%" payout slab, 90%. */
    const id = await schemeId();
    for (const staffClass of ['rso', 'store_manager']) {
        await pool.query(`INSERT INTO targets.score_cards
            (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order)
            VALUES ($1,$2,'reference','Reference',2,'count','manual',NULL,10,'flat',100,TRUE,1)`, [id, staffClass]);
        await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
            VALUES ($1,$2,1,100,90),($1,$2,2,NULL,110)`, [id, staffClass]);
        await pool.query(`INSERT INTO targets.score_manual (scheme_id, staff_class, param_key, branch_id, value)
            VALUES ($1,$2,'reference',1,10)`, [id, staffClass]);
    }
});

after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

test('PG: with a readable scorecard the payout applies payout_pct exactly, to the rupee', { skip }, async () => {
    const rso = await withEngines(() => computeIncentive({ month: MONTH, user: admin }));
    const a = rso.rows.find((r) => r.rso_key === 'E:101');
    assert.ok(a, 'the RSO is on the payout');
    assert.equal(a.base_incentive, 3000, 'flat 3,000 diamond slab before scoring');
    assert.equal(a.scoring.total_score_pct, 100);
    assert.equal(a.payout_pct, 90);
    assert.equal(a.total, 2700, '3,000 x 90% = 2,700');
    assert.equal(rso.grandTotal, 2700);
    assert.equal('scoring_unavailable' in rso, false);
    assert.equal('scoring_unavailable' in a, false);

    const staff = await withEngines(() => computeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }));
    const sm = staff.rows.find((r) => r.emp_code === '901');
    assert.ok(sm, 'the showroom manager is on the payout');
    assert.equal(sm.base_incentive, 2500, 'flat 2,500 sale slab before scoring');
    assert.equal(sm.payout_pct, 90);
    assert.equal(sm.total, 2250, '2,500 x 90% = 2,250');
    assert.equal(staff.grandTotal, 2250);
    assert.equal('scoring_unavailable' in staff, false);
});

test('PG: a scorecard read that THROWS pays nobody the un-scored amount and blocks both finalizes', { skip }, async () => {
    const rso = await withEngines(() => loadIncentivePayout({ month: MONTH, user: admin, live: true }), { failScoreCards: true });
    const a = rso.rows.find((r) => r.rso_key === 'E:101');
    assert.equal(rso.scoring_unavailable, true, 'the result says the scorecard could not be read');
    assert.equal(rso.grandTotal, null, 'no grand total is offered');
    assert.equal(rso.base_grand_total, 3000, 'the pre-scoring figure is kept, separately labelled');
    assert.equal(a.scoring_unavailable, true, 'the row carries the flag too');
    assert.equal(a.base_incentive, 3000);
    assert.equal(a.total, null, 'not paid at base_incentive, and not shown as zero either');
    assert.notEqual(a.total, a.base_incentive);
    assert.deepEqual(a.scoring, { unavailable: true });

    const staff = await withEngines(() => loadStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin, live: true }), { failScoreCards: true });
    const sm = staff.rows.find((r) => r.emp_code === '901');
    assert.equal(staff.scoring_unavailable, true);
    assert.equal(staff.grandTotal, null);
    assert.equal(staff.base_grand_total, 2500);
    assert.equal(sm.scoring_unavailable, true);
    assert.equal(sm.base_incentive, 2500);
    assert.equal(sm.total, null);

    /* Neither finalize may write: a 409 the page can show, and both snapshot
       tables are still empty afterwards. */
    for (const [label, run] of [
        ['RSO', () => finalizeIncentive({ month: MONTH, user: admin })],
        ['staff', () => finalizeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin })],
    ]) {
        await assert.rejects(() => withEngines(run, { failScoreCards: true }), (error) => {
            assert.equal(error.status, 409, `${label} finalize answers 409`);
            assert.equal(error.code, 'SCORING_UNAVAILABLE');
            assert.match(error.message, /scorecard could not be read/i);
            assert.match(error.message, /Nothing was saved/i);
            return true;
        }, `${label} finalize refuses while the scorecard cannot be read`);
    }
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.incentive_payouts'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.staff_payouts'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.staff_payout_runs'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT finalized_at FROM targets.incentive_settings WHERE scheme_id=$1', [await schemeId()]),
        [{ finalized_at: null }], 'the month was not stamped as finalized');
});

test('PG: once the scorecard reads again both finalizes save the SCORED figures', { skip }, async () => {
    const rso = await withEngines(() => finalizeIncentive({ month: MONTH, user: admin }));
    assert.deepEqual({ finalized: rso.finalized, count: rso.count, grandTotal: rso.grandTotal }, { finalized: true, count: 1, grandTotal: 2700 });
    const staff = await withEngines(() => finalizeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }));
    assert.deepEqual(staff, { finalized: true, count: 1, grandTotal: 2250 });
    assert.deepEqual(await rows('SELECT rso_key, total::float AS total FROM targets.incentive_payouts'), [{ rso_key: 'E:101', total: 2700 }]);
    assert.deepEqual(await rows('SELECT emp_code, total::float AS total FROM targets.staff_payouts'), [{ emp_code: '901', total: 2250 }]);
});

test('PG: an EMPTY scoring config is not a failure â€” it pays 100% and still finalizes', { skip }, async () => {
    /* Every parameter switched off and no payout ladder: the scorecard READS
       fine, scores 0 of 0 and yields 100%. That is the shape of a month with no
       scorecard, and it must behave exactly as it did before GAP-02. */
    const id = await schemeId();
    await pool.query('UPDATE targets.score_cards SET is_active = FALSE WHERE scheme_id=$1', [id]);
    await pool.query('DELETE FROM targets.score_payout_slabs WHERE scheme_id=$1', [id]);

    const rso = await withEngines(() => computeIncentive({ month: MONTH, user: admin }));
    const a = rso.rows.find((r) => r.rso_key === 'E:101');
    assert.equal('scoring_unavailable' in rso, false, 'an empty config is never reported as unavailable');
    assert.equal('scoring_unavailable' in a, false);
    assert.equal(a.payout_pct, 100);
    assert.equal(a.total, 3000, 'paid in full at 100%, exactly as before');
    assert.equal(a.base_incentive, 3000);
    assert.equal(rso.grandTotal, 3000);

    const staff = await withEngines(() => computeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }));
    const sm = staff.rows.find((r) => r.emp_code === '901');
    assert.equal('scoring_unavailable' in staff, false);
    assert.equal(sm.payout_pct, 100);
    assert.equal(sm.total, 2500);
    assert.equal(staff.grandTotal, 2500);

    /* And both finalizes still go through, replacing the scored snapshot. */
    assert.equal((await withEngines(() => finalizeIncentive({ month: MONTH, user: admin }))).grandTotal, 3000);
    assert.equal((await withEngines(() => finalizeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }))).grandTotal, 2500);
    assert.deepEqual(await rows('SELECT rso_key, total::float AS total FROM targets.incentive_payouts'), [{ rso_key: 'E:101', total: 3000 }]);
    assert.deepEqual(await rows('SELECT emp_code, total::float AS total FROM targets.staff_payouts'), [{ emp_code: '901', total: 2500 }]);
});
