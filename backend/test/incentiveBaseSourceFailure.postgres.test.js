/* OWNER_DECISIONS batch 19 (24-Sep-2026), extended to the BASE incentive:
   "Rok do, 0 mat maano" - when ANY data the RSO / showroom incentive is built
   from cannot be READ, the incentive is STOPPED, never worked out as if that
   data were 0.

   Before this change the base incentive readers swallowed their own errors
   (warn + empty map): collectionAchievement, kittyAchievement, kittyNetByRso,
   kittyNetByBranch, kittyStoredWindows and kittyPeriodsByRso. One failed read
   paid a kitty head on a net of 0, a collection head on 0, or silently moved a
   period-kitty RSO onto the monthly fallback - an ordinary-looking, finalizable
   payout.

   Proven here, on real target / incentive config rows in a disposable
   database, with every synced source's rows injected at the database boundary
   (pool.query), so every base head is exercised (diamond with gate + tag bonus
   + special tags, antique, special_other, kitty monthly incl. a negative net,
   kitty in K=3 periods incl. a negative window, collection; showroom sale /
   diamond / antique / kitty-on-net):
     - every read succeeds -> every row, head, slab and rupee is IDENTICAL to
       what the pre-change code produced on this fixture (BASE_BASELINE,
       captured from the pre-change code on 24-Sep-2026);
     - a FAILED read (lost connection, or a JavaScript error) of each source in
       turn -> the payout is refused with 409 INCENTIVE_UNAVAILABLE naming the
       source (so no head is ever reported, 0 or otherwise), and BOTH
       finalizes refuse with nothing written;
     - a genuinely missing table (PostgreSQL 42P01) behind each optional
       source -> today's figures, exactly as the pre-change code produced them.

   Runs only against a newly created empty loopback database named by
   INCENTIVE_BASE_SOURCE_TEST_URL (DB_* must point at the same database). */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { saveStore, saveRso, saveIncentive, saveStaffIncentive } from '../src/controllers/targets.controller.js';
import {
    computeIncentive, computeStaffPayout, finalizeIncentive, finalizeStaffPayout,
} from '../src/services/targets.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('INCENTIVE_BASE_SOURCE_TEST_URL',
    /^sunaar_incentive_base_source_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin', id: 1, sub: 1, account_type: 'admin', full_name: 'Synthetic admin', email: 'admin@example.invalid' };
const JUNE = '2001-06';   // kitty monthly (K = 1)
const JULY = '2001-07';   // kitty in 3 periods (K = 3)
const AUGUST = '2001-08'; // "Kitty on bill" switched on (owner 9-Oct-2026); set up by its own test, K = 1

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

/* Synced-source rows per month. Keys are the month the query asks for. */
const DATA = {
    '2001-06': {
        rso_sales: [{ rsoname: 'Synthetic RSO A 101', sale: 110000, diamond: 70000, antique: 35000 }],
        category_split: [
            { rso_key: 'E:101', main_category: 'diamond-jewellery', total_sale: 70000, special_sale: 5000, special_pct_pay: 100, special_flat_pay: 0, sub_tag: 20000 },
            { rso_key: 'E:101', main_category: 'pjws', total_sale: 35000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 0 },
            { rso_key: 'E:101', main_category: 'gold-plain', total_sale: 9000, special_sale: 4000, special_pct_pay: 50, special_flat_pay: 200, sub_tag: 0 },
            { rso_key: 'E:102', main_category: 'diamond-jewellery', total_sale: 40000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 10000 },
            { rso_key: 'E:102', main_category: 'pjws', total_sale: 10000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 0 },
            { rso_key: 'E:103', main_category: 'diamond-jewellery', total_sale: 10000, special_sale: 0, special_pct_pay: 0, special_flat_pay: 0, sub_tag: 0 },
        ],
        primary_branch: [{ rso_key: 'E:101', branch_id: 1, code: 'A' }, { rso_key: 'E:102', branch_id: 2, code: 'B' }, { rso_key: 'E:103', branch_id: 1, code: 'A' }],
        store_sale: [{ branch_id: 1, sale: 70000, diamond: 30000, antique: 10000 }, { branch_id: 2, sale: 130000, diamond: 50000, antique: 20000 }],
        collection: [{ rso_key: 'E:101', v: 95000 }, { rso_key: 'E:102', v: 120000 }, { rso_key: 'E:103', v: 50000 }],
        kitty: [{ rso_key: 'E:101', _branch_id: 1, v: 55000 }, { rso_key: 'E:102', _branch_id: 2, v: 65000 }, { rso_key: 'E:103', _branch_id: 1, v: 2000 }],
        kitty_net: [{ rso_key: 'E:101', v: 40000 }, { rso_key: 'E:102', v: 60000 }, { rso_key: 'E:103', v: -8000 }],
        kitty_net_branch: [{ _branch_id: 1, v: 32000 }, { _branch_id: 2, v: 60000 }],
        kitty_period_windows: [],
        kitty_periods: [],
    },
};
DATA['2001-07'] = {
    ...DATA['2001-06'],
    kitty_period_windows: [
        { period_no: 1, s: '2001-07-01', e: '2001-07-10', n: 3, branch_ids: [1, 2] },
        { period_no: 2, s: '2001-07-11', e: '2001-07-20', n: 3, branch_ids: [1, 2] },
        { period_no: 3, s: '2001-07-21', e: '2001-07-31', n: 3, branch_ids: [1, 2] },
    ],
    kitty_periods: [
        { rso_key: 'E:101', period_no: 1, gross: 20000, net: 18000 },
        { rso_key: 'E:101', period_no: 2, gross: 15000, net: -3000 },
        { rso_key: 'E:101', period_no: 3, gross: 25000, net: 24000 },
        { rso_key: 'E:102', period_no: 1, gross: 30000, net: 29000 },
        { rso_key: 'E:102', period_no: 2, gross: 5000, net: 5000 },
        { rso_key: 'E:102', period_no: 3, gross: 30000, net: 26000 },
    ],
};
/* August reads June's rows for every source above, so every head above must
   come out as June's, plus the qualifying bills the bill query answers with,
   each once with the emp codes who sold on it (owner 9-Oct-2026, second
   round: a bill's amount is shared equally between its RSOs). 501 was sold by
   101 alone; 502 by 101 and 102 together, half each; 503 by 102 with an emp
   code that is not an RSO of the month, so all of it is 102's; none by 103. */
const billRow = (sellers, invno, value, kitty, items, extra = {}) => ({ branch_id: 1, code: 'A', invno, bill_date: '2001-08-04',
    bill_value: value, kitty_amount: kitty, share_pct: (kitty * 100) / value,
    has_gold_plain: items.includes('gold_plain'), has_diamond: items.includes('diamond'), has_antique: items.includes('antique'), has_others: false,
    sellers: sellers.map((code) => `E:${code}`), ...extra });
DATA['2001-08'] = {
    ...DATA['2001-06'],
    kitty_bills: [
        billRow([101], '501', 100000, 60000, ['diamond']),
        billRow([101, 102], '502', 40000, 20000, ['gold_plain', 'diamond']),
        billRow([102, 999], '503', 80000, 60000, ['gold_plain', 'antique'], { branch_id: 2, code: 'B' }),
    ],
};

const SOURCES = {
    rso_sales: (sql) => /SELECT rsoname,/.test(sql) && /FROM sales\.transactions/.test(sql) && /GROUP BY rsoname/.test(sql),
    category_split: (sql) => /WITH base AS/.test(sql) && /incentive_special_tags/.test(sql),
    primary_branch: (sql) => /DISTINCT ON \(q\.emp\)/.test(sql),
    store_sale: (sql) => /FROM sales\.transactions st/.test(sql) && /GROUP BY _branch_id/.test(sql),
    collection: (sql) => /FROM collections\.daily_performance/.test(sql) && /SUM\(collection_value\)/.test(sql) && /GROUP BY rso_key/.test(sql) && !/APPCOLLECTION/.test(sql),
    kitty: (sql) => /FROM kitty\.monthly_performance/.test(sql) && /new_value_total/.test(sql) && /GROUP BY rso_key, _branch_id/.test(sql),
    kitty_net: (sql) => /kitty\.monthly_performance/.test(sql) && /net_value_total/.test(sql) && /GROUP BY rso_key/.test(sql),
    kitty_net_branch: (sql) => /kitty\.monthly_performance/.test(sql) && /net_value_total/.test(sql) && /GROUP BY _branch_id/.test(sql),
    kitty_period_windows: (sql) => /kitty\.period_performance/.test(sql) && /GROUP BY period_no/.test(sql),
    kitty_periods: (sql) => /kitty\.period_performance/.test(sql) && /GROUP BY rso_key, period_no/.test(sql),
    /* Read only in a month whose "Kitty on bill" rule is on: June and July never issue it. */
    kitty_bills: (sql) => /FROM sales\.transactions/.test(sql) && /slsdisc/.test(sql) && /drawdisc/.test(sql),
};
const RSO_SOURCES = ['rso_sales', 'category_split', 'primary_branch', 'store_sale', 'collection', 'kitty', 'kitty_net', 'kitty_period_windows', 'kitty_periods'];
const STAFF_SOURCES = ['store_sale', 'kitty', 'kitty_net_branch'];
/* Optional by design: a deployment may not have the table (42P01). */
const OPTIONAL = ['collection', 'kitty', 'kitty_net', 'kitty_net_branch'];

/* Non-source queries over schemas this fixture does not create (the scoring
   layer's optional sources, etc.) answer empty, like payoutScoringFailure. A
   SOURCE query is never softened: in 'absent' mode it meets PostgreSQL's own
   42P01. */
const ABSENT_SCHEMA = /\b(sales|payments|collections|crm|customer_reference|google_reviews|analytics|inventory|orders|training|vendors|integrations|kitty)\./;
const withSources = async (fn, modes = {}) => {
    const query = pool.query, connect = pool.connect;
    const seen = { absent42P01: [], periodStorageMissing: false };
    const withFixtures = (read) => async (sql, ...rest) => {
        const text = String(sql?.text ?? sql);
        if (/AS has_kitty_periods/.test(text)) {
            if (modes.period_table !== 'absent') return { rows: [{ has_kitty_periods: true }] };
            const result = await read(sql, ...rest);
            seen.periodStorageMissing = result.rows[0].has_kitty_periods === false;
            return result;
        }
        const name = Object.keys(SOURCES).find((key) => SOURCES[key](text));
        if (name) {
            const mode = modes[name] ?? 'ok';
            if (mode === 'fail') throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' });
            if (mode === 'js') throw new TypeError(`Cannot read properties of undefined (reading 'rows') [${name}]`);
            if (mode === 'absent') {
                try { return await read(sql, ...rest); } catch (error) {
                    if (error?.code === '42P01') seen.absent42P01.push(name);
                    throw error;
                }
            }
            const month = String(rest[0]?.[0] ?? '').slice(0, 7);
            const answer = DATA[month]?.[name];
            assert.ok(answer, `fixture has ${name} rows for ${month}`);
            return { rows: answer.map((row) => ({ ...row })), rowCount: answer.length };
        }
        try { return await read(sql, ...rest); } catch (error) {
            if (!['42P01', '3F000', '42883'].includes(error?.code) || !ABSENT_SCHEMA.test(text)) throw error;
            return { rows: [], rowCount: 0 };
        }
    };
    pool.query = withFixtures(query.bind(pool));
    pool.connect = function fixtureConnect(callback) {
        if (callback) return connect.call(pool, callback); // pg.Pool.query uses the callback form
        return connect.call(pool).then(client => ({
            query: withFixtures(client.query.bind(client)), release: () => client.release(),
        }));
    };
    try { return { result: await fn(), seen }; } finally { pool.query = query; pool.connect = connect; }
};
const run = async (fn, modes) => (await withSources(fn, modes)).result;

const RSO_CONFIG = (periods) => ({
    settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10,
        kitty_periods_count: periods, kitty_negative_basis: periods > 1 ? 'prev_period_slab' : 'fixed_pct' },
    slabs: {
        diamond: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 80, rate: 2, rate_type: 'pct' }, { threshold_pct: 100, rate: 3, rate_type: 'pct' }],
        antique: [{ threshold_pct: 0, rate: 500, rate_type: 'flat' }, { threshold_pct: 100, rate: 1500, rate_type: 'flat' }],
        kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 100, rate: 2, rate_type: 'pct' }],
        collection: [{ threshold_pct: 90, rate: 1000, rate_type: 'flat' }, { threshold_pct: 100, rate: 0.5, rate_type: 'pct' }],
    },
    tagBonuses: [{ head_slug: 'diamond', main_category: null, tag_threshold: 40000, bonus_pct: 1, min_tier: 1 }],
    gates: [
        { head_slug: 'diamond', gate_metric: 'store_total_sale', gate_category: null, threshold_pct: 80, slabs_down: 1, direction: 'down' },
        { head_slug: 'kitty', gate_metric: 'kitty_vs_store_kitty', gate_category: null, threshold_pct: 100, slabs_down: 1, direction: 'up' },
        { head_slug: 'kitty', gate_metric: 'collection', gate_category: null, threshold_pct: 75, slabs_down: 1, direction: 'down' },
    ],
    specialTags: [],
});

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

    for (const [month, periods] of [[JUNE, 1], [JULY, 3]]) {
        assert.equal((await call(saveStore, { body: { month, rows: [
            { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 },
            { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 50000 },
            { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 100000 },
            { branch_id: 2, head_slug: 'kitty', method: 'absolute', param: 40000 },
        ] } })).status, 200);
        const heads = (kitty) => [
            { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
            { head_slug: 'antique', method: 'absolute', param: 30000 },
            { head_slug: 'kitty', method: 'absolute', param: kitty },
            { head_slug: 'collection', method: 'absolute', param: 100000 },
        ];
        assert.equal((await call(saveRso, { body: { month, rows: [
            { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 20000, heads: heads(50000) },
            { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 2, salary: 20000, heads: heads(60000) },
            { emp_code: '103', rso_name: 'Synthetic RSO C', branch_id: 1, salary: 15000, heads: heads(20000) },
        ] } })).status, 200);
        assert.equal((await call(saveIncentive, { body: { month, config: RSO_CONFIG(periods) } })).status, 200);
        assert.equal((await call(saveStaffIncentive, { query: { staff_class: 'store_manager' }, body: { month, config: {
            staff_class: 'store_manager',
            slabs: {
                sale: [{ threshold_pct: 0, rate: 1000, rate_type: 'flat' }, { threshold_pct: 100, rate: 3000, rate_type: 'flat' }],
                diamond: [{ threshold_pct: 0, rate: 0.5, rate_type: 'pct' }, { threshold_pct: 40, rate: 1, rate_type: 'pct' }],
                antique: [{ threshold_pct: 0, rate: 200, rate_type: 'flat' }, { threshold_pct: 15, rate: 700, rate_type: 'flat' }],
                kitty: [{ threshold_pct: 0, rate: 1, rate_type: 'pct' }, { threshold_pct: 100, rate: 2, rate_type: 'pct' }],
            },
        } } })).status, 200);
    }
});

after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

/* BASELINE - captured from the PRE-CHANGE code (the swallow-and-warn base
   readers) on this exact fixture, 24-Sep-2026, before the batch 19 extension
   was implemented. BASE_BASELINE: every read succeeds (full rows and heads).
   BASE_ABSENT: each optional source's table genuinely missing (42P01) - row
   totals and head totals. The scorecard is the default one ensureScoring()
   seeds. Positive bases receive the 90% tier. The standing recovery rule keeps
   a negative base in full, so E:103 keeps −200 and the June total is 6,955. */
const BASE_BASELINE = {
    "2001-06": {
        rso: { grandTotal: 6955, rows: [
            {"rso_key": "E:101", "total": 4635, "base_incentive": 5150, "payout_pct": 90, "heads": {"diamond": {"target": 60000, "actual": 70000, "achievement_pct": 116.7, "slab_rate": 2, "slab_down": 1, "gates": ["store_total_sale < 80%"], "slab_pay": 1300, "tag_bonus_pay": 200, "special_sale": 5000, "special_pay": 100, "total": 1600}, "antique": {"target": 30000, "actual": 35000, "achievement_pct": 116.7, "slab_rate": 1500, "slab_down": 0, "gates": [], "slab_pay": 1500, "tag_bonus_pay": 0, "special_sale": 0, "special_pay": 0, "total": 1500}, "special_other": {"special_pay": 250, "total": 250}, "kitty": {"target": 50000, "actual": 55000, "net_value": 40000, "achievement_pct": 110, "slab_down": 0, "slab_up": 1, "gates": ["kitty_vs_store_kitty ≥ 100% ↑1"], "pay": 800, "negative_cut": 0, "total": 800}, "collection": {"target": 100000, "actual": 95000, "achievement_pct": 95, "pay": 1000, "total": 1000}}},
            {"rso_key": "E:102", "total": 2520, "base_incentive": 2800, "payout_pct": 90, "heads": {"diamond": {"target": 60000, "actual": 40000, "achievement_pct": 66.7, "slab_rate": 1, "slab_down": 0, "gates": [], "slab_pay": 400, "tag_bonus_pay": 100, "special_sale": 0, "special_pay": 0, "total": 500}, "antique": {"target": 30000, "actual": 10000, "achievement_pct": 33.3, "slab_rate": 500, "slab_down": 0, "gates": [], "slab_pay": 500, "tag_bonus_pay": 0, "special_sale": 0, "special_pay": 0, "total": 500}, "kitty": {"target": 60000, "actual": 65000, "net_value": 60000, "achievement_pct": 108.3, "slab_down": 0, "slab_up": 1, "gates": ["kitty_vs_store_kitty ≥ 100% ↑1"], "pay": 1200, "negative_cut": 0, "total": 1200}, "collection": {"target": 100000, "actual": 120000, "achievement_pct": 120, "pay": 600, "total": 600}}},
            {"rso_key": "E:103", "total": -200, "base_incentive": -200, "payout_pct": 90, "heads": {"diamond": {"target": 45000, "actual": 10000, "achievement_pct": 22.2, "slab_rate": 1, "slab_down": 1, "gates": ["store_total_sale < 80%"], "slab_pay": 100, "tag_bonus_pay": 0, "special_sale": 0, "special_pay": 0, "total": 100}, "antique": {"target": 30000, "actual": 0, "achievement_pct": 0, "slab_rate": 500, "slab_down": 0, "gates": [], "slab_pay": 500, "tag_bonus_pay": 0, "special_sale": 0, "special_pay": 0, "total": 500}, "kitty": {"target": 20000, "actual": 2000, "net_value": -8000, "achievement_pct": 10, "slab_down": 0, "gates": [], "pay": 0, "negative_cut": 800, "total": -800}, "collection": {"target": 100000, "actual": 50000, "achievement_pct": 50, "pay": 0, "total": 0}}},
        ] },
        staff: { grandTotal: 6426, rows: [
            {"emp_code": "902", "total": 4635, "base_incentive": 5150, "payout_pct": 90, "heads": {"sale": {"achievement_pct": 130, "slab_rate": null, "slab_pay": 3000, "slab_down": 0, "gates": [], "total": 3000, "target": 100000, "actual": 130000}, "diamond": {"achievement_pct": 38.5, "slab_rate": 0.5, "slab_pay": 250, "slab_down": 0, "gates": [], "total": 250, "actual": 50000}, "antique": {"achievement_pct": 15.4, "slab_rate": null, "slab_pay": 700, "slab_down": 0, "gates": [], "total": 700, "actual": 20000}, "kitty": {"achievement_pct": 162.5, "slab_rate": 2, "slab_pay": 1200, "slab_down": 0, "gates": [], "total": 1200, "target": 40000, "actual": 65000, "net_value": 60000}}},
            {"emp_code": "901", "total": 1791, "base_incentive": 1990, "payout_pct": 90, "heads": {"sale": {"achievement_pct": 70, "slab_rate": null, "slab_pay": 1000, "slab_down": 0, "gates": [], "total": 1000, "target": 100000, "actual": 70000}, "diamond": {"achievement_pct": 42.9, "slab_rate": 0.5, "slab_pay": 150, "slab_down": 1, "gates": ["store sale < 80%"], "total": 150, "actual": 30000}, "antique": {"achievement_pct": 14.3, "slab_rate": null, "slab_pay": 200, "slab_down": 0, "gates": [], "total": 200, "actual": 10000}, "kitty": {"achievement_pct": 114, "slab_rate": 2, "slab_pay": 640, "slab_down": 0, "gates": [], "total": 640, "target": 50000, "actual": 57000, "net_value": 32000}}},
        ] },
    },
    "2001-07": {
        rso: { grandTotal: 7677, rows: [
            {"rso_key": "E:101", "total": 4617, "base_incentive": 5130, "payout_pct": 90, "heads": {"diamond": {"target": 60000, "actual": 70000, "achievement_pct": 116.7, "slab_rate": 2, "slab_down": 1, "gates": ["store_total_sale < 80%"], "slab_pay": 1300, "tag_bonus_pay": 200, "special_sale": 5000, "special_pay": 100, "total": 1600}, "antique": {"target": 30000, "actual": 35000, "achievement_pct": 116.7, "slab_rate": 1500, "slab_down": 0, "gates": [], "slab_pay": 1500, "tag_bonus_pay": 0, "special_sale": 0, "special_pay": 0, "total": 1500}, "special_other": {"special_pay": 250, "total": 250}, "kitty": {"target": 50000, "actual": 60000, "net_value": 39000, "achievement_pct": 120, "slab_down": 0, "slab_up": 1, "gates": ["kitty_vs_store_kitty ≥ 100% ↑1"], "pay": 840, "negative_cut": 60, "total": 780, "periods_count": 3, "periods": [{"no": 1, "from": "2001-07-01", "to": "2001-07-10", "days": 10, "target": 16666.67, "actual": 20000, "net_value": 18000, "achievement_pct": 120, "slab_rate": 2, "pay": 360, "negative_cut": 0, "total": 360}, {"no": 2, "from": "2001-07-11", "to": "2001-07-20", "days": 10, "target": 16666.67, "actual": 15000, "net_value": -3000, "achievement_pct": 90, "slab_rate": null, "pay": 0, "negative_cut": 60, "cut_rate": 2, "cut_from_period": 1, "total": -60}, {"no": 3, "from": "2001-07-21", "to": "2001-07-31", "days": 11, "target": 16666.66, "actual": 25000, "net_value": 24000, "achievement_pct": 150, "slab_rate": 2, "pay": 480, "negative_cut": 0, "total": 480}], "reconcile": {"periods_net": 39000, "month_net": 40000}}, "collection": {"target": 100000, "actual": 95000, "achievement_pct": 95, "pay": 1000, "total": 1000}}},
            {"rso_key": "E:102", "total": 2520, "base_incentive": 2800, "payout_pct": 90, "heads": {"diamond": {"target": 60000, "actual": 40000, "achievement_pct": 66.7, "slab_rate": 1, "slab_down": 0, "gates": [], "slab_pay": 400, "tag_bonus_pay": 100, "special_sale": 0, "special_pay": 0, "total": 500}, "antique": {"target": 30000, "actual": 10000, "achievement_pct": 33.3, "slab_rate": 500, "slab_down": 0, "gates": [], "slab_pay": 500, "tag_bonus_pay": 0, "special_sale": 0, "special_pay": 0, "total": 500}, "kitty": {"target": 60000, "actual": 65000, "net_value": 60000, "achievement_pct": 108.3, "slab_down": 0, "slab_up": 1, "gates": ["kitty_vs_store_kitty ≥ 100% ↑1"], "pay": 1200, "negative_cut": 0, "total": 1200, "periods_count": 3, "periods": [{"no": 1, "from": "2001-07-01", "to": "2001-07-10", "days": 10, "target": 20000, "actual": 30000, "net_value": 29000, "achievement_pct": 150, "slab_rate": 2, "pay": 580, "negative_cut": 0, "total": 580}, {"no": 2, "from": "2001-07-11", "to": "2001-07-20", "days": 10, "target": 20000, "actual": 5000, "net_value": 5000, "achievement_pct": 25, "slab_rate": 2, "pay": 100, "negative_cut": 0, "total": 100}, {"no": 3, "from": "2001-07-21", "to": "2001-07-31", "days": 11, "target": 20000, "actual": 30000, "net_value": 26000, "achievement_pct": 150, "slab_rate": 2, "pay": 520, "negative_cut": 0, "total": 520}]}, "collection": {"target": 100000, "actual": 120000, "achievement_pct": 120, "pay": 600, "total": 600}}},
            {"rso_key": "E:103", "total": 540, "base_incentive": 600, "payout_pct": 90, "heads": {"diamond": {"target": 45000, "actual": 10000, "achievement_pct": 22.2, "slab_rate": 1, "slab_down": 1, "gates": ["store_total_sale < 80%"], "slab_pay": 100, "tag_bonus_pay": 0, "special_sale": 0, "special_pay": 0, "total": 100}, "antique": {"target": 30000, "actual": 0, "achievement_pct": 0, "slab_rate": 500, "slab_down": 0, "gates": [], "slab_pay": 500, "tag_bonus_pay": 0, "special_sale": 0, "special_pay": 0, "total": 500}, "kitty": {"target": 20000, "actual": 0, "net_value": 0, "achievement_pct": 0, "slab_down": 1, "slab_up": 1, "gates": ["kitty_vs_store_kitty ≥ 100% ↑1", "collection < 75%"], "pay": 0, "negative_cut": 0, "total": 0, "periods_count": 3, "periods": [{"no": 1, "from": "2001-07-01", "to": "2001-07-10", "days": 10, "target": 6666.67, "actual": 0, "net_value": 0, "achievement_pct": 0, "slab_rate": 1, "pay": 0, "negative_cut": 0, "total": 0}, {"no": 2, "from": "2001-07-11", "to": "2001-07-20", "days": 10, "target": 6666.67, "actual": 0, "net_value": 0, "achievement_pct": 0, "slab_rate": 1, "pay": 0, "negative_cut": 0, "total": 0}, {"no": 3, "from": "2001-07-21", "to": "2001-07-31", "days": 11, "target": 6666.66, "actual": 0, "net_value": 0, "achievement_pct": 0, "slab_rate": 1, "pay": 0, "negative_cut": 0, "total": 0}], "reconcile": {"periods_net": 0, "month_net": -8000}}, "collection": {"target": 100000, "actual": 50000, "achievement_pct": 50, "pay": 0, "total": 0}}},
        ] },
        staff: { grandTotal: 6426, rows: [
            {"emp_code": "902", "total": 4635, "base_incentive": 5150, "payout_pct": 90, "heads": {"sale": {"achievement_pct": 130, "slab_rate": null, "slab_pay": 3000, "slab_down": 0, "gates": [], "total": 3000, "target": 100000, "actual": 130000}, "diamond": {"achievement_pct": 38.5, "slab_rate": 0.5, "slab_pay": 250, "slab_down": 0, "gates": [], "total": 250, "actual": 50000}, "antique": {"achievement_pct": 15.4, "slab_rate": null, "slab_pay": 700, "slab_down": 0, "gates": [], "total": 700, "actual": 20000}, "kitty": {"achievement_pct": 162.5, "slab_rate": 2, "slab_pay": 1200, "slab_down": 0, "gates": [], "total": 1200, "target": 40000, "actual": 65000, "net_value": 60000}}},
            {"emp_code": "901", "total": 1791, "base_incentive": 1990, "payout_pct": 90, "heads": {"sale": {"achievement_pct": 70, "slab_rate": null, "slab_pay": 1000, "slab_down": 0, "gates": [], "total": 1000, "target": 100000, "actual": 70000}, "diamond": {"achievement_pct": 42.9, "slab_rate": 0.5, "slab_pay": 150, "slab_down": 1, "gates": ["store sale < 80%"], "total": 150, "actual": 30000}, "antique": {"achievement_pct": 14.3, "slab_rate": null, "slab_pay": 200, "slab_down": 0, "gates": [], "total": 200, "actual": 10000}, "kitty": {"achievement_pct": 114, "slab_rate": 2, "slab_pay": 640, "slab_down": 0, "gates": [], "total": 640, "target": 50000, "actual": 57000, "net_value": 32000}}},
        ] },
    },
};
const BASE_ABSENT = {
    "2001-06": {
        collection: {"rso": {"grandTotal": 5515, "rows": [{"rso_key": "E:101", "total": 3735, "heads": {"diamond": 1600, "antique": 1500, "special_other": 250, "kitty": 800, "collection": 0}}, {"rso_key": "E:102", "total": 1980, "heads": {"diamond": 500, "antique": 500, "kitty": 1200, "collection": 0}}, {"rso_key": "E:103", "total": -200, "heads": {"diamond": 100, "antique": 500, "kitty": -800, "collection": 0}}]}},
        kitty: {"rso": {"grandTotal": 6055, "rows": [{"rso_key": "E:101", "total": 4275, "heads": {"diamond": 1600, "antique": 1500, "special_other": 250, "kitty": 400, "collection": 1000}}, {"rso_key": "E:102", "total": 1980, "heads": {"diamond": 500, "antique": 500, "kitty": 600, "collection": 600}}, {"rso_key": "E:103", "total": -200, "heads": {"diamond": 100, "antique": 500, "kitty": -800, "collection": 0}}]}, "staff": {"grandTotal": 5598, "rows": [{"emp_code": "902", "total": 4095, "heads": {"sale": 3000, "diamond": 250, "antique": 700, "kitty": 600}}, {"emp_code": "901", "total": 1503, "heads": {"sale": 1000, "diamond": 150, "antique": 200, "kitty": 320}}]}},
        kitty_net: {"rso": {"grandTotal": 5895, "rows": [{"rso_key": "E:101", "total": 3915, "heads": {"diamond": 1600, "antique": 1500, "special_other": 250, "kitty": 0, "collection": 1000}}, {"rso_key": "E:102", "total": 1440, "heads": {"diamond": 500, "antique": 500, "kitty": 0, "collection": 600}}, {"rso_key": "E:103", "total": 540, "heads": {"diamond": 100, "antique": 500, "kitty": 0, "collection": 0}}]}},
        kitty_net_branch: {"staff": {"grandTotal": 4770, "rows": [{"emp_code": "902", "total": 3555, "heads": {"sale": 3000, "diamond": 250, "antique": 700, "kitty": 0}}, {"emp_code": "901", "total": 1215, "heads": {"sale": 1000, "diamond": 150, "antique": 200, "kitty": 0}}]}},
    },
    "2001-07": {
        collection: {"rso": {"grandTotal": 6192, "rows": [{"rso_key": "E:101", "total": 3717, "heads": {"diamond": 1600, "antique": 1500, "special_other": 250, "kitty": 780, "collection": 0}}, {"rso_key": "E:102", "total": 1935, "heads": {"diamond": 500, "antique": 500, "kitty": 1150, "collection": 0}}, {"rso_key": "E:103", "total": 540, "heads": {"diamond": 100, "antique": 500, "kitty": 0, "collection": 0}}]}},
        kitty: {"rso": {"grandTotal": 7632, "rows": [{"rso_key": "E:101", "total": 4617, "heads": {"diamond": 1600, "antique": 1500, "special_other": 250, "kitty": 780, "collection": 1000}}, {"rso_key": "E:102", "total": 2475, "heads": {"diamond": 500, "antique": 500, "kitty": 1150, "collection": 600}}, {"rso_key": "E:103", "total": 540, "heads": {"diamond": 100, "antique": 500, "kitty": 0, "collection": 0}}]}, "staff": {"grandTotal": 5598, "rows": [{"emp_code": "902", "total": 4095, "heads": {"sale": 3000, "diamond": 250, "antique": 700, "kitty": 600}}, {"emp_code": "901", "total": 1503, "heads": {"sale": 1000, "diamond": 150, "antique": 200, "kitty": 320}}]}},
        kitty_net: {"rso": {"grandTotal": 7677, "rows": [{"rso_key": "E:101", "total": 4617, "heads": {"diamond": 1600, "antique": 1500, "special_other": 250, "kitty": 780, "collection": 1000}}, {"rso_key": "E:102", "total": 2520, "heads": {"diamond": 500, "antique": 500, "kitty": 1200, "collection": 600}}, {"rso_key": "E:103", "total": 540, "heads": {"diamond": 100, "antique": 500, "kitty": 0, "collection": 0}}]}},
        kitty_net_branch: {"staff": {"grandTotal": 4770, "rows": [{"emp_code": "902", "total": 3555, "heads": {"sale": 3000, "diamond": 250, "antique": 700, "kitty": 0}}, {"emp_code": "901", "total": 1215, "heads": {"sale": 1000, "diamond": 150, "antique": 200, "kitty": 0}}]}},
        kitty_period_windows: {"rso": {"grandTotal": 6955, "rows": [{"rso_key": "E:101", "total": 4635, "heads": {"diamond": 1600, "antique": 1500, "special_other": 250, "kitty": 800, "collection": 1000}}, {"rso_key": "E:102", "total": 2520, "heads": {"diamond": 500, "antique": 500, "kitty": 1200, "collection": 600}}, {"rso_key": "E:103", "total": -200, "heads": {"diamond": 100, "antique": 500, "kitty": -800, "collection": 0}}]}},
    },
};
const SOURCE_LABEL = {
    rso_sales: 'RSO sales', category_split: 'Category sales and special tags', primary_branch: 'RSO selling showroom (from sales)',
    store_sale: 'Store sale', collection: 'Collection (App payment base)', kitty: 'Kitty', kitty_net: 'Kitty net value',
    kitty_net_branch: 'Showroom kitty net value', kitty_period_windows: 'Kitty period windows', kitty_periods: 'Kitty period values',
    kitty_bills: 'Kitty on bill (sale lines)',
};
const figures = (result, key) => ({ grandTotal: result.grandTotal,
    rows: result.rows.map((r) => ({ [key]: r[key], total: r.total, base_incentive: r.base_incentive, payout_pct: r.payout_pct, heads: r.heads })) });
const headTotals = (result, key) => ({ grandTotal: result.grandTotal,
    rows: result.rows.map((r) => ({ [key]: r[key], total: r.total, heads: Object.fromEntries(Object.entries(r.heads).map(([h, v]) => [h, v.total])) })) });
const namesOnly = (failed) => failed.map((f) => f.source);
const nothingFinalized = async () => {
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.incentive_payouts'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.staff_payouts'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.staff_payout_runs'), [{ n: 0 }]);
    assert.deepEqual(await rows('SELECT COUNT(*)::int n FROM targets.incentive_settings WHERE finalized_at IS NOT NULL'), [{ n: 0 }]);
};
const refusedNaming = (name) => (error) => {
    assert.equal(error.status, 409, `${name}: 409`);
    assert.equal(error.code, 'INCENTIVE_UNAVAILABLE', `${name}: incentive unavailable`);
    assert.deepEqual(namesOnly(error.details.failed_sources), [name], `${name}: exactly that source is named in the response`);
    assert.equal(error.details.incentive_unavailable, true);
    assert.ok(error.message.includes(SOURCE_LABEL[name]), `${name}: the message names the source`);
    assert.match(error.message, /nothing was saved/i);
    return true;
};

test('PG: every read succeeds -> every row, head, slab and rupee IDENTICAL to the pre-change code (K=1 and K=3)', { skip }, async () => {
    for (const month of [JUNE, JULY]) {
        const rso = await run(() => computeIncentive({ month, user: admin }));
        assert.deepEqual(figures(rso, 'rso_key'), BASE_BASELINE[month].rso, `${month}: RSO payout unchanged`);
        assert.equal('scoring_unavailable' in rso, false);
        const staff = await run(() => computeStaffPayout({ month, staffClass: 'store_manager', user: admin }));
        assert.deepEqual(figures(staff, 'emp_code'), BASE_BASELINE[month].staff, `${month}: showroom payout unchanged`);
    }
    /* The fixture really does reach every head. */
    const heads = new Set(BASE_BASELINE[JUNE].rso.rows.flatMap((r) => Object.keys(r.heads)));
    assert.deepEqual([...heads].sort(), ['antique', 'collection', 'diamond', 'kitty', 'special_other']);
    assert.ok(BASE_BASELINE[JUNE].rso.rows.some((r) => r.heads.kitty.negative_cut > 0), 'a negative kitty net is exercised');
    assert.ok(BASE_BASELINE[JULY].rso.rows.every((r) => r.heads.kitty.periods_count === 3), 'K=3 period kitty is exercised');
});

test('PG: a missing table (genuine 42P01) behind each optional base source gives exactly the pre-change figures', { skip }, async () => {
    for (const month of [JUNE, JULY]) {
        for (const name of OPTIONAL) {
            const expected = BASE_ABSENT[month][name];
            if (expected.rso) {
                const { result, seen } = await withSources(() => computeIncentive({ month, user: admin }), { [name]: 'absent' });
                assert.ok(seen.absent42P01.includes(name), `${month}/${name}: PostgreSQL answered 42P01`);
                assert.deepEqual(headTotals(result, 'rso_key'), expected.rso, `${month}/${name}: RSO as before`);
            }
            if (expected.staff) {
                const { result, seen } = await withSources(() => computeStaffPayout({ month, staffClass: 'store_manager', user: admin }), { [name]: 'absent' });
                assert.ok(seen.absent42P01.includes(name), `${month}/${name}: PostgreSQL answered 42P01`);
                assert.deepEqual(headTotals(result, 'emp_code'), expected.staff, `${month}/${name}: showroom as before`);
            }
        }
    }
});

test('PG: an absent Kitty period table is detected once for both period reads on the same snapshot', { skip }, async () => {
    const { result, seen } = await withSources(() => computeIncentive({ month: JULY, user: admin }), { period_table: 'absent' });
    assert.equal(seen.periodStorageMissing, true, 'PostgreSQL identified the missing optional table');
    const expected = BASE_ABSENT[JULY].kitty_period_windows.rso.rows;
    for (const row of result.rows) {
        assert.equal(row.heads.kitty.periods_stale, true);
        assert.equal(row.heads.kitty.total, expected.find(r => r.rso_key === row.rso_key).heads.kitty);
    }
});

for (const mode of ['fail', 'js']) {
    test(`PG: RSO - a failed read (${mode}) of each base source refuses the payout, names it, and blocks finalize`, { skip }, async () => {
        for (const name of RSO_SOURCES) {
            /* Period sources are read only in the K=3 month. */
            const month = name.startsWith('kitty_period') ? JULY : JUNE;
            await assert.rejects(() => run(() => computeIncentive({ month, user: admin }), { [name]: mode }), refusedNaming(name),
                `${month}/${name}: a failed read is NOT paid as 0`);
            await assert.rejects(() => run(() => finalizeIncentive({ month, user: admin }), { [name]: mode }), refusedNaming(name),
                `${month}/${name}: finalize refuses`);
            await nothingFinalized();
        }
    });

    test(`PG: showroom - a failed read (${mode}) of each base source refuses the payout, names it, and blocks finalize`, { skip }, async () => {
        for (const name of STAFF_SOURCES) {
            await assert.rejects(() => run(() => computeStaffPayout({ month: JUNE, staffClass: 'store_manager', user: admin }), { [name]: mode }), refusedNaming(name));
            await assert.rejects(() => run(() => finalizeStaffPayout({ month: JUNE, staffClass: 'store_manager', user: admin }), { [name]: mode }), refusedNaming(name));
            await nothingFinalized();
        }
    });
}

test('PG: a missing SALES table is not optional - the payout is refused and named', { skip }, async () => {
    await assert.rejects(() => run(() => computeIncentive({ month: JUNE, user: admin }), { category_split: 'absent' }), refusedNaming('category_split'));
    await assert.rejects(() => run(() => computeStaffPayout({ month: JUNE, staffClass: 'store_manager', user: admin }), { store_sale: 'absent' }), refusedNaming('store_sale'));
});

/* Owner 9-Oct-2026: "Kitty on bill". Its sale-line read (kitty_bills) is a
   base source like the ones above, with one difference: it exists only in a
   month whose rule is switched on. August is such a month. Every head June
   has must come out of August unchanged, with the new head beside them. */
test('PG: Kitty on bill - read fine, its head is added and no other head moves; a failed read, or a missing sales table, refuses the payout, names the source and blocks finalize; a month without the rule never issues the read', { skip }, async () => {
    const month = AUGUST;
    const rule = {
        enabled: true, min_share_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
        mix: { gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
            'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' },
        others_as: 'ignore',
    };
    /* The same targets and config as June (see the before hook), with the rule on. */
    assert.equal((await call(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 50000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 2, head_slug: 'kitty', method: 'absolute', param: 40000 },
    ] } })).status, 200);
    const heads = (kitty) => [
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
        { head_slug: 'antique', method: 'absolute', param: 30000 },
        { head_slug: 'kitty', method: 'absolute', param: kitty },
        { head_slug: 'collection', method: 'absolute', param: 100000 },
    ];
    assert.equal((await call(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 20000, heads: heads(50000) },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 2, salary: 20000, heads: heads(60000) },
        { emp_code: '103', rso_name: 'Synthetic RSO C', branch_id: 1, salary: 15000, heads: heads(20000) },
    ] } })).status, 200);
    /* Only a Super admin may set the bill rule (owner 9-Oct-2026); every other request here is the admin's. */
    const saved = await call(saveIncentive, { user: { ...admin, role: 'super_admin' },
        body: { month, config: { ...RSO_CONFIG(1), slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill: rule } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));

    const payout = await run(() => computeIncentive({ month, user: admin }));
    const june = new Map(BASE_BASELINE[JUNE].rso.rows.map((r) => [r.rso_key, r]));
    const billHead = (over) => ({ bills: 0, min_share_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [], ...over });
    /* 502 is shared between 101 and 102: 12.50 each of its 25. 503 is 102's alone: the other seller is not an RSO of the month. */
    const shared = { invno: '502', showroom: 'A', date: '2001-08-04', bill_value: 40000, kitty_amount: 20000, share_pct: 50, mix: 'gold_plain+diamond', paid_as: 'gold_plain', rate: 25, rsos: 2, amount: 12.5 };
    const expected = {
        'E:101': billHead({ bills: 2, counts: { gold_plain: 1, antique: 0, diamond: 1 }, pay: { gold_plain: 12.5, antique: 0, diamond: 100 }, total: 112.5, list: [
            { invno: '501', showroom: 'A', date: '2001-08-04', bill_value: 100000, kitty_amount: 60000, share_pct: 60, mix: 'diamond', paid_as: 'diamond', rate: 100, amount: 100 },
            shared,
        ] }),
        'E:102': billHead({ bills: 2, counts: { gold_plain: 1, antique: 1, diamond: 0 }, pay: { gold_plain: 12.5, antique: 50, diamond: 0 }, total: 62.5, list: [
            shared,
            { invno: '503', showroom: 'B', date: '2001-08-04', bill_value: 80000, kitty_amount: 60000, share_pct: 75, mix: 'gold_plain+antique', paid_as: 'antique', rate: 50, amount: 50 },
        ] }),
        'E:103': billHead({}),
    };
    assert.deepEqual(payout.rows.map((r) => r.rso_key).sort(), ['E:101', 'E:102', 'E:103']);
    for (const row of payout.rows) {
        const { kitty_bill: bill, ...others } = row.heads;
        assert.deepEqual(others, june.get(row.rso_key).heads, `${row.rso_key}: every other head is June's, to the rupee`);
        assert.deepEqual(bill, expected[row.rso_key], `${row.rso_key}: the Kitty on bill head`);
        /* A head like any other: in the base incentive, which the scorecard then scales (a negative base is kept in full). */
        const base = june.get(row.rso_key).base_incentive + bill.total;
        assert.equal(row.base_incentive, base, `${row.rso_key}: base incentive`);
        assert.equal(row.total, base < 0 ? base : Math.round(base * row.payout_pct) / 100, `${row.rso_key}: scored total`);
    }

    for (const mode of ['fail', 'js', 'absent']) {
        await assert.rejects(() => run(() => computeIncentive({ month, user: admin }), { kitty_bills: mode }), refusedNaming('kitty_bills'),
            `${mode}: a failed bill read is NOT paid as no bills`);
        await assert.rejects(() => run(() => finalizeIncentive({ month, user: admin }), { kitty_bills: mode }), refusedNaming('kitty_bills'), `${mode}: finalize refuses`);
        await nothingFinalized();
    }

    /* June has no rule: the read is never issued, so making it fail changes nothing there. */
    const without = await run(() => computeIncentive({ month: JUNE, user: admin }), { kitty_bills: 'fail' });
    assert.deepEqual(without.rows.map((r) => [r.rso_key, r.base_incentive, r.heads]), BASE_BASELINE[JUNE].rso.rows.map((r) => [r.rso_key, r.base_incentive, r.heads]));
});

/* Owner 10-Oct-2026 midday: "Kitty on bill" by upsell. A bill qualifies when
   its invoice amount is a set multiple of the SLS amount paid on it, both from
   the Payment-Wise Collection rows; its rate and its RSOs still come from its
   sale lines. That read (kitty_bill_upsell) is a base source of its own, and a
   month issues exactly one of the two bill reads: the new one when its rule
   names the method, the discount-share one (kitty_bills) when its rule was
   saved before that and names none. September starts on the discount share
   and is then saved again by a Super admin, by upsell. It reads June's rows
   for every other source, so every head June has must come out unchanged. */
const SEPTEMBER = '2001-09';
SOURCES.kitty_bill_upsell = (sql) => /FROM payments\.collections/.test(sql) && /FROM sales\.transactions/.test(sql);
SOURCE_LABEL.kitty_bill_upsell = 'Kitty on bill (payment-wise collection and sale lines)';
/* One bill as the read by upsell answers it: its invoice amount, the SLS amount paid on it, how many times over that
   is, the items on it and the emp codes who sold on it. */
const upsellBillRow = (sellers, invno, amount, sls, multiple, items, extra = {}) => ({ branch_id: 1, code: 'A', invno, bill_date: '2001-09-04',
    bill_value: amount, sls_amount: sls, multiple,
    has_gold_plain: items.includes('gold_plain'), has_diamond: items.includes('diamond'), has_antique: items.includes('antique'), has_others: false,
    sellers: sellers.map((code) => `E:${code}`), ...extra });
DATA[SEPTEMBER] = {
    ...DATA[JUNE],
    /* The sale lines hold August's three bills for the discount share. */
    kitty_bills: DATA[AUGUST].kitty_bills.map((bill) => ({ ...bill, bill_date: '2001-09-04' })),
    /* The payment rows hold three other bills. 601 was sold by 101 alone, 84,930 on an SLS of 40,000; 602 by 101 and
       102 together, exactly twice its SLS amount; 603 by 102 with an emp code that is not an RSO of the month. */
    kitty_bill_upsell: [
        upsellBillRow([101], '601', 84930, 40000, 2.12, ['gold_plain']),
        upsellBillRow([101, 102], '602', 100000, 50000, 2, ['diamond']),
        upsellBillRow([102, 999], '603', 120000, 20000, 6, ['gold_plain', 'antique'], { branch_id: 2, code: 'B' }),
    ],
};

test('PG: Kitty on bill by upsell - its read of the payment rows and the sale lines is a source of its own: read fine, the new head is added and no other head moves; a failed read, or a missing payments table, refuses the payout, names the source and blocks finalize; a month on the discount share never issues it, and a month by upsell never issues the discount-share read', { skip }, async () => {
    const month = SEPTEMBER;
    const amountsAndMix = { amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
        mix: { gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
            'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' },
        others_as: 'ignore' };
    const discountShare = { enabled: true, min_share_pct: 50, ...amountsAndMix };
    const byUpsell = { enabled: true, method: 'sls_upsell', min_multiple: 2, ...amountsAndMix };
    /* The same targets and config as June (see the before hook). */
    assert.equal((await call(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 50000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 2, head_slug: 'kitty', method: 'absolute', param: 40000 },
    ] } })).status, 200);
    const heads = (kitty) => [
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
        { head_slug: 'antique', method: 'absolute', param: 30000 },
        { head_slug: 'kitty', method: 'absolute', param: kitty },
        { head_slug: 'collection', method: 'absolute', param: 100000 },
    ];
    assert.equal((await call(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 20000, heads: heads(50000) },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 2, salary: 20000, heads: heads(60000) },
        { emp_code: '103', rso_name: 'Synthetic RSO C', branch_id: 1, salary: 15000, heads: heads(20000) },
    ] } })).status, 200);
    /* Only a Super admin may set the bill rule (owner 9-Oct-2026); every other request here is the admin's. */
    const saveRule = async (kittyBill) => {
        const saved = await call(saveIncentive, { user: { ...admin, role: 'super_admin' },
            body: { month, config: { ...RSO_CONFIG(1), slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill } } });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
    };
    const june = new Map(BASE_BASELINE[JUNE].rso.rows.map((r) => [r.rso_key, r]));
    const billHeadOf = (payout, key) => payout.rows.find((r) => r.rso_key === key).heads.kitty_bill;

    /* On the discount share, as every month saved before 10-Oct-2026 midday: the sale lines alone are read. Making
       the read by upsell fail changes nothing, because it is never issued; the discount-share read failing refuses. */
    await saveRule(discountShare);
    const before = await run(() => computeIncentive({ month, user: admin }), { kitty_bill_upsell: 'fail' });
    assert.deepEqual(['E:101', 'E:102', 'E:103'].map((key) => [billHeadOf(before, key).bills, billHeadOf(before, key).total, Object.keys(billHeadOf(before, key))]),
        [[2, 112.5, ['bills', 'min_share_pct', 'counts', 'amounts', 'pay', 'total', 'list']], [2, 62.5, ['bills', 'min_share_pct', 'counts', 'amounts', 'pay', 'total', 'list']],
            [0, 0, ['bills', 'min_share_pct', 'counts', 'amounts', 'pay', 'total', 'list']]]);
    await assert.rejects(() => run(() => computeIncentive({ month, user: admin }), { kitty_bills: 'fail' }), refusedNaming('kitty_bills'));

    /* The Super admin saves the rule again, by upsell. Now the payment rows are read with the sale lines, and the
       discount-share read is never issued: making IT fail changes nothing. */
    await saveRule(byUpsell);
    const payout = await run(() => computeIncentive({ month, user: admin }), { kitty_bills: 'fail' });
    const billHead = (over) => ({ bills: 0, method: 'sls_upsell', min_multiple: 2, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [], ...over });
    /* 602 is shared between 101 and 102: 50 each of its 100. 603 is 102's alone: the other seller is not an RSO of the month. */
    const shared = { invno: '602', showroom: 'A', date: '2001-09-04', bill_value: 100000, sls_amount: 50000, multiple: 2, mix: 'diamond', paid_as: 'diamond', rate: 100, rsos: 2, amount: 50 };
    const expected = {
        'E:101': billHead({ bills: 2, counts: { gold_plain: 1, antique: 0, diamond: 1 }, pay: { gold_plain: 25, antique: 0, diamond: 50 }, total: 75, list: [
            { invno: '601', showroom: 'A', date: '2001-09-04', bill_value: 84930, sls_amount: 40000, multiple: 2.12, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
            shared,
        ] }),
        'E:102': billHead({ bills: 2, counts: { gold_plain: 0, antique: 1, diamond: 1 }, pay: { gold_plain: 0, antique: 50, diamond: 50 }, total: 100, list: [
            shared,
            { invno: '603', showroom: 'B', date: '2001-09-04', bill_value: 120000, sls_amount: 20000, multiple: 6, mix: 'gold_plain+antique', paid_as: 'antique', rate: 50, amount: 50 },
        ] }),
        'E:103': billHead({}),
    };
    assert.deepEqual(payout.rows.map((r) => r.rso_key).sort(), ['E:101', 'E:102', 'E:103']);
    for (const row of payout.rows) {
        const { kitty_bill: bill, ...others } = row.heads;
        assert.deepEqual(others, june.get(row.rso_key).heads, `${row.rso_key}: every other head is June's, to the rupee`);
        assert.deepEqual(bill, expected[row.rso_key], `${row.rso_key}: the Kitty on bill head`);
        /* A head like any other: in the base incentive, which the scorecard then scales (a negative base is kept in full). */
        const base = june.get(row.rso_key).base_incentive + bill.total;
        assert.equal(row.base_incentive, base, `${row.rso_key}: base incentive`);
        assert.equal(row.total, base < 0 ? base : Math.round(base * row.payout_pct) / 100, `${row.rso_key}: scored total`);
    }

    /* 'absent' reaches the database, which has no payments schema here: the payment rows are not an optional source. */
    for (const mode of ['fail', 'js', 'absent']) {
        await assert.rejects(() => run(() => computeIncentive({ month, user: admin }), { kitty_bill_upsell: mode }), refusedNaming('kitty_bill_upsell'),
            `${mode}: a failed read of the payment rows is NOT paid as no bills`);
        await assert.rejects(() => run(() => finalizeIncentive({ month, user: admin }), { kitty_bill_upsell: mode }), refusedNaming('kitty_bill_upsell'), `${mode}: finalize refuses`);
        await nothingFinalized();
    }

    /* June has no rule: neither bill read is ever issued, so making both fail changes nothing there. */
    const without = await run(() => computeIncentive({ month: JUNE, user: admin }), { kitty_bills: 'fail', kitty_bill_upsell: 'fail' });
    assert.deepEqual(without.rows.map((r) => [r.rso_key, r.base_incentive, r.heads]), BASE_BASELINE[JUNE].rso.rows.map((r) => [r.rso_key, r.base_incentive, r.heads]));
});

/* Owner 10-Oct-2026 afternoon: the rule in the owner's own formula. A bill
   qualifies when its upsell %, (invoice amount − SLS amount) ÷ invoice amount,
   is the month's minimum or more, and the rule is stored as that
   (`min_upsell_pct` where the midday release stored `min_multiple`). It is
   read by the same source, kitty_bill_upsell, from the same two tables: a
   failed read refuses the payout exactly as it does on a multiple. October
   is saved by upsell % from the start. It reads June's rows for every other
   source, so every head June has must come out unchanged. */
const OCTOBER = '2001-10';
/* One bill as the read by upsell % answers it: its invoice amount, the SLS amount paid on it, its upsell %, the items
   on it and the emp codes who sold on it. */
const pctBillRow = (sellers, invno, amount, sls, pct, items, extra = {}) => ({ branch_id: 1, code: 'A', invno, bill_date: '2001-10-04',
    bill_value: amount, sls_amount: sls, upsell_pct: pct,
    has_gold_plain: items.includes('gold_plain'), has_diamond: items.includes('diamond'), has_antique: items.includes('antique'), has_others: false,
    sellers: sellers.map((code) => `E:${code}`), ...extra });
DATA[OCTOBER] = {
    ...DATA[JUNE],
    /* The sale lines hold August's three bills for the discount share: they must never be read here. */
    kitty_bills: DATA[AUGUST].kitty_bills.map((bill) => ({ ...bill, bill_date: '2001-10-04' })),
    /* 701 was sold by 101 alone, the owner's first row: an upsell of 44,930 on 84,930. 702 by 101 and 102 together,
       exactly 50%. 703 by 102 with an emp code that is not an RSO of the month. */
    kitty_bill_upsell: [
        pctBillRow([101], '701', 84930, 40000, 52.9, ['gold_plain']),
        pctBillRow([101, 102], '702', 100000, 50000, 50, ['diamond']),
        pctBillRow([102, 999], '703', 120000, 20000, 83.33, ['gold_plain', 'antique'], { branch_id: 2, code: 'B' }),
    ],
};

test('PG: Kitty on bill by upsell % - read through the same source as a rule by multiple: read fine, the head of the contract is added and no other head moves; a failed read, or a missing payments table, refuses the payout, names the source and blocks finalize; the discount-share read is never issued', { skip }, async () => {
    const month = OCTOBER;
    const byUpsellPct = { enabled: true, method: 'sls_upsell', min_upsell_pct: 50, amount_gold_plain: 25, amount_antique: 50, amount_diamond: 100,
        mix: { gold_plain: 'gold_plain', diamond: 'diamond', antique: 'antique', 'gold_plain+diamond': 'gold_plain', 'diamond+antique': 'diamond',
            'gold_plain+antique': 'antique', 'gold_plain+diamond+antique': 'antique' },
        others_as: 'ignore' };
    /* The same targets and config as June (see the before hook). */
    assert.equal((await call(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 50000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 100000 },
        { branch_id: 2, head_slug: 'kitty', method: 'absolute', param: 40000 },
    ] } })).status, 200);
    const heads = (kitty) => [
        { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
        { head_slug: 'antique', method: 'absolute', param: 30000 },
        { head_slug: 'kitty', method: 'absolute', param: kitty },
        { head_slug: 'collection', method: 'absolute', param: 100000 },
    ];
    assert.equal((await call(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 20000, heads: heads(50000) },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 2, salary: 20000, heads: heads(60000) },
        { emp_code: '103', rso_name: 'Synthetic RSO C', branch_id: 1, salary: 15000, heads: heads(20000) },
    ] } })).status, 200);
    /* Only a Super admin may set the bill rule (owner 9-Oct-2026); every other request here is the admin's. */
    const saved = await call(saveIncentive, { user: { ...admin, role: 'super_admin' },
        body: { month, config: { ...RSO_CONFIG(1), slabBasis: { diamond: 'own_target', antique: 'own_target' }, kittyBill: byUpsellPct } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.kittyBill, byUpsellPct);

    /* The payment rows are read with the sale lines, and the discount-share read is never issued: making IT fail changes nothing. */
    const payout = await run(() => computeIncentive({ month, user: admin }), { kitty_bills: 'fail' });
    const june = new Map(BASE_BASELINE[JUNE].rso.rows.map((r) => [r.rso_key, r]));
    const billHead = (over) => ({ bills: 0, method: 'sls_upsell', min_upsell_pct: 50, counts: { gold_plain: 0, antique: 0, diamond: 0 }, amounts: { gold_plain: 25, antique: 50, diamond: 100 },
        pay: { gold_plain: 0, antique: 0, diamond: 0 }, total: 0, list: [], ...over });
    /* 702 is shared between 101 and 102: 50 each of its 100. 703 is 102's alone: the other seller is not an RSO of the month. */
    const shared = { invno: '702', showroom: 'A', date: '2001-10-04', bill_value: 100000, sls_amount: 50000, upsell_pct: 50, mix: 'diamond', paid_as: 'diamond', rate: 100, rsos: 2, amount: 50 };
    const expected = {
        'E:101': billHead({ bills: 2, counts: { gold_plain: 1, antique: 0, diamond: 1 }, pay: { gold_plain: 25, antique: 0, diamond: 50 }, total: 75, list: [
            { invno: '701', showroom: 'A', date: '2001-10-04', bill_value: 84930, sls_amount: 40000, upsell_pct: 52.9, mix: 'gold_plain', paid_as: 'gold_plain', rate: 25, amount: 25 },
            shared,
        ] }),
        'E:102': billHead({ bills: 2, counts: { gold_plain: 0, antique: 1, diamond: 1 }, pay: { gold_plain: 0, antique: 50, diamond: 50 }, total: 100, list: [
            shared,
            { invno: '703', showroom: 'B', date: '2001-10-04', bill_value: 120000, sls_amount: 20000, upsell_pct: 83.33, mix: 'gold_plain+antique', paid_as: 'antique', rate: 50, amount: 50 },
        ] }),
        'E:103': billHead({}),
    };
    assert.deepEqual(payout.rows.map((r) => r.rso_key).sort(), ['E:101', 'E:102', 'E:103']);
    for (const row of payout.rows) {
        const { kitty_bill: bill, ...others } = row.heads;
        assert.deepEqual(others, june.get(row.rso_key).heads, `${row.rso_key}: every other head is June's, to the rupee`);
        assert.deepEqual(bill, expected[row.rso_key], `${row.rso_key}: the Kitty on bill head`);
        assert.deepEqual(Object.keys(bill), ['bills', 'method', 'min_upsell_pct', 'counts', 'amounts', 'pay', 'total', 'list'], `${row.rso_key}: no multiple, no share and no base on the head`);
        /* A head like any other: in the base incentive, which the scorecard then scales (a negative base is kept in full). */
        const base = june.get(row.rso_key).base_incentive + bill.total;
        assert.equal(row.base_incentive, base, `${row.rso_key}: base incentive`);
        assert.equal(row.total, base < 0 ? base : Math.round(base * row.payout_pct) / 100, `${row.rso_key}: scored total`);
    }

    /* 'absent' reaches the database, which has no payments schema here: the payment rows are not an optional source. */
    for (const mode of ['fail', 'js', 'absent']) {
        await assert.rejects(() => run(() => computeIncentive({ month, user: admin }), { kitty_bill_upsell: mode }), refusedNaming('kitty_bill_upsell'),
            `${mode}: a failed read of the payment rows is NOT paid as no bills`);
        await assert.rejects(() => run(() => finalizeIncentive({ month, user: admin }), { kitty_bill_upsell: mode }), refusedNaming('kitty_bill_upsell'), `${mode}: finalize refuses`);
        await nothingFinalized();
    }
});

test('PG: once every read succeeds, both finalizes save exactly the pre-change figures', { skip }, async () => {
    await nothingFinalized();
    const rso = await run(() => finalizeIncentive({ month: JUNE, user: admin }));
    assert.equal(rso.grandTotal, BASE_BASELINE[JUNE].rso.grandTotal);
    const staff = await run(() => finalizeStaffPayout({ month: JUNE, staffClass: 'store_manager', user: admin }));
    assert.equal(staff.grandTotal, BASE_BASELINE[JUNE].staff.grandTotal);
    assert.deepEqual(await rows('SELECT rso_key, total::float AS total FROM targets.incentive_payouts ORDER BY rso_key'),
        BASE_BASELINE[JUNE].rso.rows.map((r) => ({ rso_key: r.rso_key, total: r.total })).sort((a, b) => a.rso_key.localeCompare(b.rso_key)));
});
