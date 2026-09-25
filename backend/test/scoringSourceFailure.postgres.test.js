/* OWNER_DECISIONS batch 19 (24-Sep-2026) - "Rok do, 0 mat maano": when an
   AUTO scoring source cannot be READ, the RSO / showroom incentive is STOPPED,
   never scored as if that source were 0.

   Until this change every AUTO parameter source of computeRsoScoring and
   computeStaffScoring was read with `.catch(() => [])` (and the collection and
   kitty helpers swallowed their own errors), so one failed read silently made
   that parameter's actual 0, lowered TotalScore, picked a lower payout slab
   and UNDER-paid everyone in the class - with `scoring_unavailable` never set
   and Finalize still open.

   Proven here, on real target / incentive / scorecard rows in a disposable
   database, with each source's rows injected at the database boundary
   (pool.query) - the service under test is not modified:
     - every source reads -> TotalScore, slab and rupees are IDENTICAL, to the
       paisa, to what the pre-change code produced on this very fixture (the
       BASELINE below was captured from the pre-change code on 24-Sep-2026);
     - a FAILED read (a lost connection, or a JavaScript error thrown inside a
       helper) of each AUTO source in turn -> scoring unavailable, that source
       named, no row reports an actual (0 or otherwise) for it, no payable
       figure, and BOTH finalizes answer 409 SCORING_UNAVAILABLE with nothing
       written;
     - a table that does not exist (a genuine PostgreSQL 42P01, not a
       simulated one) behind each by-design-optional source -> scoring stays
       available and that parameter is 0 exactly as before (also captured from
       the pre-change code);
     - a 42P01 behind a source that is NOT optional (the staff roster count)
       is a failure, not an absence.

   Runs only against a newly created empty loopback database named by
   SCORING_SOURCE_FAILURE_TEST_URL (DB_* must point at the same database). */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { saveStore, saveRso, saveIncentive, saveStaffIncentive } from '../src/controllers/targets.controller.js';
import {
    computeRsoScoring, computeStaffScoring, computeIncentive, computeStaffPayout,
    finalizeIncentive, finalizeStaffPayout, getScoringConfig,
} from '../src/services/targets.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('SCORING_SOURCE_FAILURE_TEST_URL',
    /^sunaar_scoring_source_failure_test_[a-z0-9_]+$/, { appPool: pool });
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

/* Data-fill rows carry per-field valid / applicable counts; the service turns
   them into fill_pct. 101: 8 of 10 = 80%.  102: 6 of 10 = 60%. */
const fill = (valid) => ({
    f_mobile: 2, a_mobile: 2, f_email: 2, a_email: 2, f_address: 2, a_address: 2,
    f_birthday: valid === 8 ? 2 : 0, a_birthday: 2, f_anniversary: 0, a_anniversary: 2,
});

/* Each AUTO source: how to recognise its query, and the rows it answers with
   when it reads successfully. The SQL shapes are the service's own. */
const SOURCES = {
    collection: {
        match: (sql) => /FROM collections\.daily_performance/.test(sql) && /SUM\(collection_value\)/.test(sql) && /GROUP BY rso_key/.test(sql) && !/APPCOLLECTION/.test(sql),
        rows: [{ rso_key: 'E:101', v: 100000 }, { rso_key: 'E:102', v: 80000 }],
    },
    app_collection: {
        match: (sql) => /APPCOLLECTION/.test(sql) && /GROUP BY rso_key/.test(sql),
        rows: [{ rso_key: 'E:101', app: 60000 }, { rso_key: 'E:102', app: 20000 }],
    },
    showroom_collection: {
        match: (sql) => /APPCOLLECTION/.test(sql) && /_branch_id bid/.test(sql),
        rows: [{ bid: 1, total: 100000, app: 60000 }, { bid: 2, total: 80000, app: 20000 }],
    },
    store_sale: {
        match: (sql) => /FROM sales\.transactions st/.test(sql) && /GROUP BY _branch_id/.test(sql),
        rows: [{ branch_id: 1, sale: 90000, diamond: 0, antique: 0 }, { branch_id: 2, sale: 120000, diamond: 0, antique: 0 }],
    },
    kitty: {
        match: (sql) => /FROM kitty\.monthly_performance/.test(sql) && /new_value_total/.test(sql) && /GROUP BY rso_key, _branch_id/.test(sql),
        rows: [{ rso_key: 'E:101', _branch_id: 1, v: 45000 }, { rso_key: 'E:102', _branch_id: 2, v: 10000 }],
    },
    data_fill: {
        match: (sql) => /FROM crm\.customers c/.test(sql) && /f_mobile/.test(sql),
        rowsFor: (sql) => (/JOIN core\.branches/.test(sql)
            ? [{ branch_id: 1, showroom_code: 'A', showroom_name: 'Showroom one', total: 5, ...fill(8) },
                { branch_id: 2, showroom_code: 'B', showroom_name: 'Showroom two', total: 5, ...fill(6) }]
            : [{ rso_emp_code: '101', rso_name: 'Synthetic RSO A', total: 5, ...fill(8) },
                { rso_emp_code: '102', rso_name: 'Synthetic RSO B', total: 5, ...fill(6) }]),
    },
    reference: {
        match: (sql) => /customer_reference\.referrals/.test(sql),
        rowsFor: (sql) => (/rso_emp_code AS emp/.test(sql) ? [{ emp: '101', n: 5 }, { emp: '102', n: 2 }] : [{ bid: 1, n: 7 }, { bid: 2, n: 2 }]),
    },
    google_review: {
        match: (sql) => /google_reviews\.reviews/.test(sql),
        rowsFor: (sql) => (/rso_emp_code AS emp/.test(sql) ? [{ emp: '101', n: 2 }, { emp: '102', n: 6 }] : [{ bid: 1, n: 3 }, { bid: 2, n: 6 }]),
    },
    celebration: {
        match: (sql) => /crm\.celebrations/.test(sql),
        rowsFor: (sql) => (/c\.rso_emp_code AS emp/.test(sql) ? [{ emp: '101', n: 1 }, { emp: '102', n: 3 }] : [{ bid: 1, n: 1 }, { bid: 2, n: 3 }]),
    },
    rso_count: {
        match: (sql) => /FROM employees WHERE role='user'/.test(sql),
        rows: [{ bid: 1, n: 2 }, { bid: 2, n: 1 }],
    },
};
const RSO_SOURCES = ['collection', 'app_collection', 'store_sale', 'kitty', 'data_fill', 'reference', 'google_review', 'celebration'];
const STAFF_SOURCES = ['showroom_collection', 'store_sale', 'kitty', 'data_fill', 'reference', 'google_review', 'celebration', 'rso_count'];
/* By design optional: a deployment may not have the table at all (42P01). */
const OPTIONAL = ['collection', 'app_collection', 'showroom_collection', 'kitty', 'data_fill', 'reference', 'google_review', 'celebration'];

/* Schemas this fixture does not create answer with no rows for every NON-source
   query (the base incentive's own sales reads, etc.), exactly like
   payoutScoringFailure.test.js. A source query is never softened here: in
   'absent' mode it reaches PostgreSQL and meets the genuine 42P01. */
const ABSENT_SCHEMA = /\b(sales|payments|collections|crm|customer_reference|google_reviews|analytics|inventory|orders|training|vendors|integrations|kitty)\./;
const withSources = async (fn, modes = {}) => {
    const query = pool.query;
    const seen = { absent42P01: [], failed: [] };
    pool.query = async function sourceQuery(sql, ...rest) {
        const text = String(sql?.text ?? sql);
        const name = Object.keys(SOURCES).find((key) => SOURCES[key].match(text));
        if (name) {
            const mode = modes[name] ?? 'ok';
            if (mode === 'fail') {
                seen.failed.push(name);
                throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' });
            }
            if (mode === 'js') {
                seen.failed.push(name);
                /* data_fill: a malformed driver answer makes the HELPER itself
                   throw a TypeError. Every other source: the call throws one. */
                if (name === 'data_fill') return { rows: null, rowCount: 0 };
                throw new TypeError(`Cannot read properties of undefined (reading 'rows') [${name}]`);
            }
            if (mode === 'fake42P01') {
                seen.failed.push(name);
                throw Object.assign(new Error(`relation "${name}" does not exist`), { code: '42P01' });
            }
            if (mode === 'absent') {
                try { return await query.call(pool, sql, ...rest); } catch (error) {
                    if (error?.code === '42P01') seen.absent42P01.push(name);
                    throw error;
                }
            }
            const source = SOURCES[name];
            const answer = source.rowsFor ? source.rowsFor(text) : source.rows;
            return { rows: answer.map((row) => ({ ...row })), rowCount: answer.length };
        }
        try { return await query.call(pool, sql, ...rest); } catch (error) {
            if (!['42P01', '3F000', '42883'].includes(error?.code) || !ABSENT_SCHEMA.test(text)) throw error;
            return { rows: [], rowCount: 0 };
        }
    };
    try { return { result: await fn(), seen }; } finally { pool.query = query; }
};
const run = async (fn, modes) => (await withSources(fn, modes)).result;
const plain = (map) => Object.fromEntries([...map.entries()].map(([key, value]) => [String(key), value]));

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
    await pool.query('CREATE SCHEMA IF NOT EXISTS audit');
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since)
        VALUES (1,'A','Showroom one',TRUE,'2000-01-01'), (2,'B','Showroom two',TRUE,'2000-01-01')`);
    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id)
        VALUES ('901','Synthetic showroom manager A','sm901@example.invalid','x','manager',1),
               ('902','Synthetic showroom manager B','sm902@example.invalid','x','manager',2)`);

    assert.equal((await call(saveStore, { body: { month: MONTH, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 50000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 2, head_slug: 'kitty', method: 'absolute', param: 40000 },
    ] } })).status, 200);
    assert.equal((await call(saveRso, { body: { month: MONTH, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 20000, heads: [
            { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
            { head_slug: 'kitty', method: 'absolute', param: 50000 },
        ] },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 2, salary: 20000, heads: [
            { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
            { head_slug: 'kitty', method: 'absolute', param: 20000 },
        ] },
    ] } })).status, 200);
    /* Flat slabs from 0% so the base incentive is a known 3,000 (RSO) and
       2,500 (showroom manager) on this fixture's zero sales lines. */
    assert.equal((await call(saveIncentive, { body: { month: MONTH, config: {
        settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 0, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
        slabs: { diamond: [{ threshold_pct: 0, rate: 3000, rate_type: 'flat' }] },
        tagBonuses: [], gates: [], specialTags: [],
    } } })).status, 200);
    assert.equal((await call(saveStaffIncentive, { query: { staff_class: 'store_manager' }, body: { month: MONTH, config: {
        staff_class: 'store_manager',
        slabs: { sale: [{ threshold_pct: 0, rate: 2500, rate_type: 'flat' }], diamond: [], antique: [], kitty: [] },
    } } })).status, 200);

    await getScoringConfig({ month: MONTH, staffClass: 'rso', user: admin });
    const id = await schemeId();
    /* Every AUTO source the engines know, plus one manual parameter. */
    const card = [
        // key, label, section, source, source_key, target, method, weight
        ['app_payment', 'App payment', 1, 'auto', 'app_payment', 50, 'pct', 20],
        ['store_sale', 'Store sale', 1, 'auto', 'store_sale', 100, 'pct', 20],
        ['kitty_value', 'Kitty value', 1, 'auto', 'kitty_value', 100, 'pct', 15],
        ['data_fill', 'Data fill', 1, 'auto', 'data_fill', 80, 'pct', 15],
        ['mystery_audit', 'Mystery audit', 1, 'manual', null, 100, 'pct', 10],
        ['reference', 'Reference', 2, 'auto', 'reference', 5, 'flat', 10],
        ['google_review', 'Google review', 2, 'auto', 'google_review', 4, 'flat', 5],
        ['celebration', 'Celebration', 2, 'auto', 'celebration', 2, 'flat', 5],
    ];
    for (const staffClass of ['rso', 'store_manager']) {
        let order = 1;
        for (const [key, label, section, source, sourceKey, target, method, weight] of card) {
            const staffMethod = staffClass === 'store_manager' && key === 'reference' ? 'per_rso_multiple' : method;
            const staffTarget = staffMethod === 'per_rso_multiple' ? 3 : target;
            await pool.query(`INSERT INTO targets.score_cards
                (scheme_id, staff_class, param_key, label, section, measure, source, source_key, target_value, target_method, weightage, is_active, sort_order)
                VALUES ($1,$2,$3,$4,$5,'percent',$6,$7,$8,$9,$10,TRUE,$11)`,
            [id, staffClass, key, label, section, source, sourceKey, staffTarget, staffMethod, weight, order++]);
        }
        await pool.query(`INSERT INTO targets.score_payout_slabs (scheme_id, staff_class, tier, up_to_pct, payout_pct)
            VALUES ($1,$2,1,60,50),($1,$2,2,90,80),($1,$2,3,100,100),($1,$2,4,NULL,110)`, [id, staffClass]);
        await pool.query(`INSERT INTO targets.score_manual (scheme_id, staff_class, param_key, branch_id, value)
            VALUES ($1,$2,'mystery_audit',1,90),($1,$2,'mystery_audit',2,70)`, [id, staffClass]);
    }
});

after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

/* BASELINE — captured from the PRE-CHANGE code (the `.catch(() => [])`
   version of computeRsoScoring / computeStaffScoring) on this exact fixture,
   24-Sep-2026, before OWNER_DECISIONS batch 19 was implemented. A successful
   month must reproduce it to the paisa. */
const BASELINE_OK = {
    "rso": {
        "E:101": { total_score_pct: 94.5, payout_pct: 100, skipped: false, params: [
            {"param_key": "app_payment", "label": "App payment", "section": 1, "weightage": 20, "target_pct": 50, "base": 100000, "actual": 60000, "ach_pct": 120, "score": 24, "source": "auto"},
            {"param_key": "store_sale", "label": "Store sale", "section": 1, "weightage": 20, "target_pct": 100, "base": 100000, "actual": 90000, "ach_pct": 90, "score": 18, "source": "auto"},
            {"param_key": "kitty_value", "label": "Kitty value", "section": 1, "weightage": 15, "target_pct": 100, "base": 50000, "actual": 45000, "ach_pct": 90, "score": 13.5, "source": "auto"},
            {"param_key": "data_fill", "label": "Data fill", "section": 1, "weightage": 15, "target_pct": 80, "base": 100, "actual": 80, "ach_pct": 100, "score": 15, "source": "auto"},
            {"param_key": "mystery_audit", "label": "Mystery audit", "section": 1, "weightage": 10, "target_pct": 100, "base": 100, "actual": 90, "ach_pct": 90, "score": 9, "source": "manual"},
            {"param_key": "reference", "label": "Reference", "section": 2, "weightage": 10, "target": 5, "actual": 5, "ach_pct": 100, "score": 10, "source": "auto"},
            {"param_key": "google_review", "label": "Google review", "section": 2, "weightage": 5, "target": 4, "actual": 2, "ach_pct": 50, "score": 2.5, "source": "auto"},
            {"param_key": "celebration", "label": "Celebration", "section": 2, "weightage": 5, "target": 2, "actual": 1, "ach_pct": 50, "score": 2.5, "source": "auto"},
        ] },
        "E:102": { total_score_pct: 78.8, payout_pct: 80, skipped: false, params: [
            {"param_key": "app_payment", "label": "App payment", "section": 1, "weightage": 20, "target_pct": 50, "base": 80000, "actual": 20000, "ach_pct": 50, "score": 10, "source": "auto"},
            {"param_key": "store_sale", "label": "Store sale", "section": 1, "weightage": 20, "target_pct": 100, "base": 100000, "actual": 120000, "ach_pct": 120, "score": 24, "source": "auto"},
            {"param_key": "kitty_value", "label": "Kitty value", "section": 1, "weightage": 15, "target_pct": 100, "base": 20000, "actual": 10000, "ach_pct": 50, "score": 7.5, "source": "auto"},
            {"param_key": "data_fill", "label": "Data fill", "section": 1, "weightage": 15, "target_pct": 80, "base": 100, "actual": 60, "ach_pct": 75, "score": 11.3, "source": "auto"},
            {"param_key": "mystery_audit", "label": "Mystery audit", "section": 1, "weightage": 10, "target_pct": 100, "base": 100, "actual": 70, "ach_pct": 70, "score": 7, "source": "manual"},
            {"param_key": "reference", "label": "Reference", "section": 2, "weightage": 10, "target": 5, "actual": 2, "ach_pct": 40, "score": 4, "source": "auto"},
            {"param_key": "google_review", "label": "Google review", "section": 2, "weightage": 5, "target": 4, "actual": 6, "ach_pct": 150, "score": 7.5, "source": "auto"},
            {"param_key": "celebration", "label": "Celebration", "section": 2, "weightage": 5, "target": 2, "actual": 3, "ach_pct": 150, "score": 7.5, "source": "auto"},
        ] },
    },
    "staff": {
        "1": { total_score_pct: 97.4, payout_pct: 100, skipped: false, params: [
            {"param_key": "app_payment", "label": "App payment", "section": 1, "weightage": 20, "target_pct": 50, "base": 100000, "actual": 60000, "ach_pct": 120, "score": 24, "source": "auto"},
            {"param_key": "store_sale", "label": "Store sale", "section": 1, "weightage": 20, "target_pct": 100, "base": 100000, "actual": 90000, "ach_pct": 90, "score": 18, "source": "auto"},
            {"param_key": "kitty_value", "label": "Kitty value", "section": 1, "weightage": 15, "target_pct": 100, "base": 50000, "actual": 45000, "ach_pct": 90, "score": 13.5, "source": "auto"},
            {"param_key": "data_fill", "label": "Data fill", "section": 1, "weightage": 15, "target_pct": 80, "base": 100, "actual": 80, "ach_pct": 100, "score": 15, "source": "auto"},
            {"param_key": "mystery_audit", "label": "Mystery audit", "section": 1, "weightage": 10, "target_pct": 100, "base": 100, "actual": 90, "ach_pct": 90, "score": 9, "source": "manual"},
            {"param_key": "reference", "label": "Reference", "section": 2, "weightage": 10, "target": 6, "actual": 7, "ach_pct": 116.7, "score": 11.7, "source": "auto"},
            {"param_key": "google_review", "label": "Google review", "section": 2, "weightage": 5, "target": 4, "actual": 3, "ach_pct": 75, "score": 3.8, "source": "auto"},
            {"param_key": "celebration", "label": "Celebration", "section": 2, "weightage": 5, "target": 2, "actual": 1, "ach_pct": 50, "score": 2.5, "source": "auto"},
        ] },
        "2": { total_score_pct: 77.7, payout_pct: 80, skipped: false, params: [
            {"param_key": "app_payment", "label": "App payment", "section": 1, "weightage": 20, "target_pct": 50, "base": 80000, "actual": 20000, "ach_pct": 50, "score": 10, "source": "auto"},
            {"param_key": "store_sale", "label": "Store sale", "section": 1, "weightage": 20, "target_pct": 100, "base": 100000, "actual": 120000, "ach_pct": 120, "score": 24, "source": "auto"},
            {"param_key": "kitty_value", "label": "Kitty value", "section": 1, "weightage": 15, "target_pct": 100, "base": 40000, "actual": 10000, "ach_pct": 25, "score": 3.8, "source": "auto"},
            {"param_key": "data_fill", "label": "Data fill", "section": 1, "weightage": 15, "target_pct": 80, "base": 100, "actual": 60, "ach_pct": 75, "score": 11.3, "source": "auto"},
            {"param_key": "mystery_audit", "label": "Mystery audit", "section": 1, "weightage": 10, "target_pct": 100, "base": 100, "actual": 70, "ach_pct": 70, "score": 7, "source": "manual"},
            {"param_key": "reference", "label": "Reference", "section": 2, "weightage": 10, "target": 3, "actual": 2, "ach_pct": 66.7, "score": 6.7, "source": "auto"},
            {"param_key": "google_review", "label": "Google review", "section": 2, "weightage": 5, "target": 4, "actual": 6, "ach_pct": 150, "score": 7.5, "source": "auto"},
            {"param_key": "celebration", "label": "Celebration", "section": 2, "weightage": 5, "target": 2, "actual": 3, "ach_pct": 150, "score": 7.5, "source": "auto"},
        ] },
    },
    "incentive": {"grandTotal": 5400, "rows": [{"rso_key": "E:101", "base": 3000, "payout_pct": 100, "total": 3000}, {"rso_key": "E:102", "base": 3000, "payout_pct": 80, "total": 2400}]},
    "staffPayout": {"grandTotal": 4500, "rows": [{"emp_code": "901", "base": 2500, "payout_pct": 100, "total": 2500}, {"emp_code": "902", "base": 2500, "payout_pct": 80, "total": 2000}]},
};
/* Per by-design-optional source: the pre-change result with that source's
   table genuinely missing (42P01) - that parameter 0, total and slab as below. */
const BASELINE_ABSENT = {
    "collection": {"rso": {"E:101": {"total_score_pct": 70.5, "payout_pct": 80, "param": {"param_key": "app_payment", "base": 0, "actual": 60000, "ach_pct": null, "score": 0}}, "E:102": {"total_score_pct": 68.8, "payout_pct": 80, "param": {"param_key": "app_payment", "base": 0, "actual": 20000, "ach_pct": null, "score": 0}}}},
    "app_collection": {"rso": {"E:101": {"total_score_pct": 70.5, "payout_pct": 80, "param": {"param_key": "app_payment", "base": 100000, "actual": 0, "ach_pct": 0, "score": 0}}, "E:102": {"total_score_pct": 68.8, "payout_pct": 80, "param": {"param_key": "app_payment", "base": 80000, "actual": 0, "ach_pct": 0, "score": 0}}}},
    "showroom_collection": {"staff": {"1": {"total_score_pct": 73.4, "payout_pct": 80, "param": {"param_key": "app_payment", "base": 0, "actual": 0, "ach_pct": null, "score": 0}}, "2": {"total_score_pct": 67.7, "payout_pct": 80, "param": {"param_key": "app_payment", "base": 0, "actual": 0, "ach_pct": null, "score": 0}}}},
    "kitty": {"rso": {"E:101": {"total_score_pct": 81, "payout_pct": 80, "param": {"param_key": "kitty_value", "base": 50000, "actual": 0, "ach_pct": 0, "score": 0}}, "E:102": {"total_score_pct": 71.3, "payout_pct": 80, "param": {"param_key": "kitty_value", "base": 20000, "actual": 0, "ach_pct": 0, "score": 0}}}, "staff": {"1": {"total_score_pct": 83.9, "payout_pct": 80, "param": {"param_key": "kitty_value", "base": 50000, "actual": 0, "ach_pct": 0, "score": 0}}, "2": {"total_score_pct": 73.9, "payout_pct": 80, "param": {"param_key": "kitty_value", "base": 40000, "actual": 0, "ach_pct": 0, "score": 0}}}},
    "data_fill": {"rso": {"E:101": {"total_score_pct": 79.5, "payout_pct": 80, "param": {"param_key": "data_fill", "base": 100, "actual": 0, "ach_pct": 0, "score": 0}}, "E:102": {"total_score_pct": 67.5, "payout_pct": 80, "param": {"param_key": "data_fill", "base": 100, "actual": 0, "ach_pct": 0, "score": 0}}}, "staff": {"1": {"total_score_pct": 82.4, "payout_pct": 80, "param": {"param_key": "data_fill", "base": 100, "actual": 0, "ach_pct": 0, "score": 0}}, "2": {"total_score_pct": 66.4, "payout_pct": 80, "param": {"param_key": "data_fill", "base": 100, "actual": 0, "ach_pct": 0, "score": 0}}}},
    "reference": {"rso": {"E:101": {"total_score_pct": 84.5, "payout_pct": 80, "param": {"param_key": "reference", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}, "E:102": {"total_score_pct": 74.8, "payout_pct": 80, "param": {"param_key": "reference", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}}, "staff": {"1": {"total_score_pct": 85.8, "payout_pct": 80, "param": {"param_key": "reference", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}, "2": {"total_score_pct": 71, "payout_pct": 80, "param": {"param_key": "reference", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}}},
    "google_review": {"rso": {"E:101": {"total_score_pct": 92, "payout_pct": 100, "param": {"param_key": "google_review", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}, "E:102": {"total_score_pct": 71.3, "payout_pct": 80, "param": {"param_key": "google_review", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}}, "staff": {"1": {"total_score_pct": 93.7, "payout_pct": 100, "param": {"param_key": "google_review", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}, "2": {"total_score_pct": 70.2, "payout_pct": 80, "param": {"param_key": "google_review", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}}},
    "celebration": {"rso": {"E:101": {"total_score_pct": 92, "payout_pct": 100, "param": {"param_key": "celebration", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}, "E:102": {"total_score_pct": 71.3, "payout_pct": 80, "param": {"param_key": "celebration", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}}, "staff": {"1": {"total_score_pct": 94.9, "payout_pct": 100, "param": {"param_key": "celebration", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}, "2": {"total_score_pct": 70.2, "payout_pct": 80, "param": {"param_key": "celebration", "base": null, "actual": 0, "ach_pct": 0, "score": 0}}}},
};
const ABSENT_PARAM = {
    collection: 'app_payment', app_collection: 'app_payment', showroom_collection: 'app_payment', kitty: 'kitty_value',
    data_fill: 'data_fill', reference: 'reference', google_review: 'google_review', celebration: 'celebration',
};

/* The label each source is named by, on the page and in the finalize refusal. */
const SOURCE_LABEL = {
    collection: 'Collection (App payment base)', app_collection: 'App payment collection', showroom_collection: 'Showroom collection',
    store_sale: 'Store sale', kitty: 'Kitty', data_fill: 'Customer data fill', reference: 'References',
    google_review: 'Google reviews', celebration: 'Celebrations', rso_count: 'Showroom RSO count',
};
const incentiveFigures = (inc) => ({ grandTotal: inc.grandTotal,
    rows: inc.rows.map((r) => ({ rso_key: r.rso_key, base: r.base_incentive, payout_pct: r.payout_pct, total: r.total })) });
const staffFigures = (st) => ({ grandTotal: st.grandTotal,
    rows: st.rows.map((r) => ({ emp_code: r.emp_code, base: r.base_incentive, payout_pct: r.payout_pct, total: r.total })) });
const nothingFinalized = async () => {
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.incentive_payouts'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.staff_payouts'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.staff_payout_runs'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT finalized_at FROM targets.incentive_settings WHERE scheme_id=$1', [await schemeId()]),
        [{ finalized_at: null }], 'the month was not stamped as finalized');
};
const namesOnly = (failed) => failed.map((f) => f.source);

test('PG: every source reads -> TotalScore, slab and rupees IDENTICAL to the pre-change code', { skip }, async () => {
    assert.deepEqual(plain(await run(() => computeRsoScoring({ month: MONTH, user: admin }))), BASELINE_OK.rso);
    assert.deepEqual(plain(await run(() => computeStaffScoring({ month: MONTH, staffClass: 'store_manager', user: admin }))), BASELINE_OK.staff);

    const inc = await run(() => computeIncentive({ month: MONTH, user: admin }));
    assert.deepEqual(incentiveFigures(inc), BASELINE_OK.incentive, 'RSO: 3,000 x 100% + 3,000 x 80% = 5,400, as before');
    assert.equal('scoring_unavailable' in inc, false);
    assert.equal('scoring_failed_sources' in inc, false);
    for (const r of inc.rows) assert.equal('scoring_unavailable' in r, false);

    const st = await run(() => computeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }));
    assert.deepEqual(staffFigures(st), BASELINE_OK.staffPayout, 'showroom: 2,500 x 100% + 2,500 x 80% = 4,500, as before');
    assert.equal('scoring_unavailable' in st, false);
});

test('PG: a missing table (genuine 42P01) behind each by-design-optional source scores 0 exactly as before', { skip }, async () => {
    for (const name of OPTIONAL) {
        for (const [kind, sources, compute] of [
            ['rso', RSO_SOURCES, () => computeRsoScoring({ month: MONTH, user: admin })],
            ['staff', STAFF_SOURCES, () => computeStaffScoring({ month: MONTH, staffClass: 'store_manager', user: admin })],
        ]) {
            if (!sources.includes(name)) continue;
            const { result, seen } = await withSources(compute, { [name]: 'absent' });
            assert.ok(seen.absent42P01.includes(name), `${name}/${kind}: PostgreSQL itself answered 42P01`);
            const got = plain(result);
            const expected = BASELINE_ABSENT[name][kind];
            assert.deepEqual(Object.keys(got).sort(), Object.keys(expected).sort(), `${name}/${kind}: same subjects`);
            for (const [key, want] of Object.entries(expected)) {
                const card = got[key];
                assert.equal(card.total_score_pct, want.total_score_pct, `${name}/${kind}/${key}: TotalScore as before`);
                assert.equal(card.payout_pct, want.payout_pct, `${name}/${kind}/${key}: slab as before`);
                const param = card.params.find((p) => p.param_key === ABSENT_PARAM[name]);
                assert.deepEqual({ param_key: param.param_key, base: param.base ?? null, actual: param.actual, ach_pct: param.ach_pct, score: param.score },
                    want.param, `${name}/${kind}/${key}: the absent source's parameter is 0 exactly as before`);
                /* Every OTHER parameter is untouched by the missing table. */
                const okParams = BASELINE_OK[kind][key].params.filter((p) => p.param_key !== ABSENT_PARAM[name]);
                assert.deepEqual(card.params.filter((p) => p.param_key !== ABSENT_PARAM[name]), okParams);
            }
        }
    }
    /* And the payout built on it is still available and still finalizable. */
    const inc = await run(() => computeIncentive({ month: MONTH, user: admin }), { reference: 'absent', google_review: 'absent' });
    assert.equal('scoring_unavailable' in inc, false, 'an absent-by-design table never blocks the payout');
    assert.ok(inc.rows.every((r) => typeof r.total === 'number'));
});

/* Each AUTO source fails in turn, two ways: a lost connection, and a
   JavaScript error (for data_fill, thrown INSIDE crmDataFill.scoringActuals).

   PREMISE CHANGED OPENLY (OWNER_DECISIONS batch 19 extended to the BASE
   incentive, 24-Sep-2026): a source the BASE incentive also reads (store sale;
   and for the RSO payout collection and kitty; kitty for the showroom payout)
   now stops the payout one layer earlier - the base heads themselves cannot be
   worked out - so the payout is refused with 409 INCENTIVE_UNAVAILABLE naming
   that source instead of returning a scoring_unavailable result. Before that
   extension these reads were swallowed by the base layer and only the scoring
   layer stopped. Either way nothing is payable and nothing is finalized. */
const BASE_READS_RSO = ['store_sale', 'collection', 'kitty'];
const BASE_READS_STAFF = ['store_sale', 'kitty'];
const refusedByBase = (name) => (error) => {
    assert.equal(error.status, 409, `${name}: 409`);
    assert.equal(error.code, 'INCENTIVE_UNAVAILABLE', `${name}: refused by the base incentive`);
    assert.deepEqual(namesOnly(error.details.failed_sources), [name], `${name}: exactly that source is named`);
    assert.match(error.message, /nothing was saved/i);
    return true;
};
for (const mode of ['fail', 'js']) {
    test(`PG: RSO - a failed read (${mode}) of each AUTO source stops scoring, names the source, and blocks finalize`, { skip }, async () => {
        for (const name of RSO_SOURCES) {
            await assert.rejects(() => run(() => computeRsoScoring({ month: MONTH, user: admin }), { [name]: mode }), (error) => {
                assert.equal(error.code, 'SCORING_SOURCE_UNREADABLE', `${name}: the scorecard refuses to score`);
                assert.deepEqual(namesOnly(error.failedSources), [name], `${name}: exactly that source is named`);
                return true;
            }, `${name}: a failed read is NOT scored as 0`);

            if (BASE_READS_RSO.includes(name)) {
                await assert.rejects(() => run(() => computeIncentive({ month: MONTH, user: admin }), { [name]: mode }), refusedByBase(name));
            } else {
                const inc = await run(() => computeIncentive({ month: MONTH, user: admin }), { [name]: mode });
                assert.equal(inc.scoring_unavailable, true, `${name}: the payout says scoring is unavailable`);
                assert.deepEqual(namesOnly(inc.scoring_failed_sources), [name], `${name}: and which source`);
                assert.equal(inc.grandTotal, null, `${name}: no grand total is offered`);
                assert.equal(inc.base_grand_total, BASELINE_OK.incentive.rows.reduce((a, r) => a + r.base, 0));
                for (const r of inc.rows) {
                    assert.equal(r.scoring_unavailable, true);
                    assert.equal(r.total, null, `${name}/${r.rso_key}: no payable figure - never the un-scored amount, never a lower slab`);
                    assert.equal(r.payout_pct, undefined, `${name}/${r.rso_key}: no slab was picked`);
                    assert.deepEqual(namesOnly(r.scoring.failed_sources), [name]);
                    assert.equal('params' in r.scoring, false, `${name}/${r.rso_key}: no parameter actual (0 or otherwise) is reported`);
                }
            }
            await assert.rejects(() => run(() => finalizeIncentive({ month: MONTH, user: admin }), { [name]: mode }), (error) => {
                if (BASE_READS_RSO.includes(name)) return refusedByBase(name)(error);
                {
                    assert.equal(error.status, 409, `${name}: finalize answers 409`);
                    assert.equal(error.code, 'SCORING_UNAVAILABLE');
                    assert.match(error.message, /Nothing was saved/);
                    assert.ok(error.message.includes(SOURCE_LABEL[name]), `${name}: the refusal names the source`);
                    assert.deepEqual(namesOnly(error.details.failed_sources), [name]);
                }
                return true;
            }, `${name}: finalize refuses`);
            await nothingFinalized();
        }
    });

    test(`PG: showroom - a failed read (${mode}) of each AUTO source stops scoring, names the source, and blocks finalize`, { skip }, async () => {
        for (const name of STAFF_SOURCES) {
            await assert.rejects(() => run(() => computeStaffScoring({ month: MONTH, staffClass: 'store_manager', user: admin }), { [name]: mode }), (error) => {
                assert.equal(error.code, 'SCORING_SOURCE_UNREADABLE', `${name}: the scorecard refuses to score`);
                assert.deepEqual(namesOnly(error.failedSources), [name], `${name}: exactly that source is named`);
                return true;
            }, `${name}: a failed read is NOT scored as 0`);

            if (BASE_READS_STAFF.includes(name)) {
                await assert.rejects(() => run(() => computeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }), { [name]: mode }), refusedByBase(name));
            } else {
                const st = await run(() => computeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }), { [name]: mode });
                assert.equal(st.scoring_unavailable, true, `${name}: the payout says scoring is unavailable`);
                assert.deepEqual(namesOnly(st.scoring_failed_sources), [name]);
                assert.equal(st.grandTotal, null);
                for (const r of st.rows) {
                    assert.equal(r.total, null, `${name}/${r.emp_code}: no payable figure`);
                    assert.equal(r.payout_pct, undefined);
                    assert.equal('params' in r.scoring, false, `${name}/${r.emp_code}: no parameter actual is reported`);
                }
            }
            await assert.rejects(() => run(() => finalizeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }), { [name]: mode }), (error) => {
                if (BASE_READS_STAFF.includes(name)) return refusedByBase(name)(error);
                {
                    assert.equal(error.status, 409, `${name}: finalize answers 409`);
                    assert.equal(error.code, 'SCORING_UNAVAILABLE');
                    assert.ok(error.message.includes(SOURCE_LABEL[name]), `${name}: the refusal names the source`);
                }
                return true;
            }, `${name}: finalize refuses`);
            await nothingFinalized();
        }
    });
}

test('PG: a 42P01 on a source that is NOT optional (the showroom RSO count) is a failure, not an absence', { skip }, async () => {
    await assert.rejects(() => run(() => computeStaffScoring({ month: MONTH, staffClass: 'store_manager', user: admin }), { rso_count: 'fake42P01' }), (error) => {
        assert.deepEqual(namesOnly(error.failedSources), ['rso_count']);
        return true;
    });
    const st = await run(() => computeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }), { rso_count: 'fake42P01' });
    assert.equal(st.scoring_unavailable, true);
});

test('PG: several failed sources at once are ALL named', { skip }, async () => {
    /* Scoring-only sources (the base incentive does not read these). */
    const inc = await run(() => computeIncentive({ month: MONTH, user: admin }), { google_review: 'fail', celebration: 'js', reference: 'absent' });
    assert.equal(inc.scoring_unavailable, true);
    assert.deepEqual(namesOnly(inc.scoring_failed_sources).sort(), ['celebration', 'google_review'], 'the absent-by-design one is not a failure');
    await assert.rejects(() => run(() => computeRsoScoring({ month: MONTH, user: admin }), { google_review: 'fail', kitty: 'js', reference: 'absent' }), (error) => {
        assert.deepEqual(namesOnly(error.failedSources).sort(), ['google_review', 'kitty']);
        return true;
    });
});

test('PG: once every source reads again, both finalizes save exactly the pre-change figures', { skip }, async () => {
    await nothingFinalized();
    const rso = await run(() => finalizeIncentive({ month: MONTH, user: admin }));
    assert.deepEqual({ finalized: rso.finalized, count: rso.count, grandTotal: rso.grandTotal }, { finalized: true, count: 2, grandTotal: BASELINE_OK.incentive.grandTotal });
    const staff = await run(() => finalizeStaffPayout({ month: MONTH, staffClass: 'store_manager', user: admin }));
    assert.deepEqual(staff, { finalized: true, count: 2, grandTotal: BASELINE_OK.staffPayout.grandTotal });
    assert.deepEqual(await rows('SELECT rso_key, total::float AS total FROM targets.incentive_payouts ORDER BY rso_key'),
        BASELINE_OK.incentive.rows.map((r) => ({ rso_key: r.rso_key, total: r.total })).sort((a, b) => a.rso_key.localeCompare(b.rso_key)));
});
