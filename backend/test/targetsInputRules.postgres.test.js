/* W10-04 — owner decision OQ-16 (warn-only target and incentive input rules).

   What the pages now promise before a save, proven against the real schema:
     • Set RSO Targets: a saved target the admin blanks is sent as
       {head_slug, clear: true}; that (month, RSO, head) row is deleted in the
       same locked, audited transaction, only for RSOs in the caller's scope.
       It does not come back on reload, and the payout reads it as a blank
       target counted as 0 (target_blank). A head a row simply does not name
       (the Excel import) is left as saved.
     • Set Showroom Targets: blanking a Sale or Kitty target while the
       showroom keeps other targets deletes just that target, and the staff
       payout reads it as a blank target counted as 0.
     • Negative RSO incentive values and scoring weightages that do not total
       100 are saved exactly as typed (warn, never block).
     • Live payouts carry computed_at; both target templates open with the
       shared 'Report info' sheet and the import still reads the data sheet
       (and an older single-sheet file); the special-tag "Download current"
       file, with its report block and ="…" tag IDs, re-imports.

   Runs only against a newly created empty loopback database named by
   TARGETS_INPUT_RULES_TEST_URL (DB_* must point at the same database). */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { saveStore, saveRso, saveIncentive, getScoring, saveScoring } from '../src/controllers/targets.controller.js';
import {
    buildRsoTemplate, buildStoreTemplate, getRsoGrid, getRsoSaved, getStoreTargets, importStoreTemplate,
    loadIncentivePayout, loadStaffPayout, parseSpecialTags,
} from '../src/services/targets.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('TARGETS_INPUT_RULES_TEST_URL',
    /^sunaar_targets_input_rules_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin', id: 1, sub: 1, account_type: 'admin', full_name: 'Synthetic admin' };
const manager = { role: 'branch_manager', id: 2, sub: 2, account_type: 'employee', full_name: 'Synthetic manager', branch_ids: [1] };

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
const rsoTargets = (month) => snapshot(`SELECT t.rso_key, t.head_slug, t.multiple::float AS multiple, t.param::float AS param, t.resolved_value::float AS resolved
      FROM targets.rso_targets t JOIN targets.schemes s ON s.id = t.scheme_id
     WHERE s.period_month = $1::date ORDER BY t.rso_key COLLATE "C", t.head_slug COLLATE "C"`, [`${month}-01`]);
const storeTargets = (month) => snapshot(`SELECT t.branch_id, t.head_slug, t.tier, t.param::float AS param
      FROM targets.store_targets t JOIN targets.schemes s ON s.id = t.scheme_id
     WHERE s.period_month = $1::date ORDER BY t.branch_id, t.head_slug COLLATE "C", t.tier`, [`${month}-01`]);
const schemeEvents = (month) => snapshot(`SELECT e.before_state, e.after_state FROM audit.entity_change_events e
      JOIN targets.schemes s ON s.id = e.entity_id
     WHERE e.entity_type = 'target_scheme' AND s.period_month = $1::date ORDER BY e.id`, [`${month}-01`]);

/** Run fn with the application pool answering every query over a schema this
 *  fixture does not create (sales, payments, crm …) with no rows: the payout
 *  engine then reads the REAL target rows and computes on zero sales. A query
 *  that reads only schemas the fixture has (targets, hr, core, kitty) must
 *  reach the database. */
const ABSENT_SCHEMA = /\b(sales|payments|collections|crm|customer_reference|google_reviews|analytics|inventory|orders|training|vendors|integrations)\./;
const withoutSalesSchemas = async (fn) => {
    const query = pool.query;
    const emptied = [];
    pool.query = async function partialQuery(sql, ...rest) {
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
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES
        (1,'A','Showroom one',TRUE,'2000-01-01'),(2,'B','Showroom two',TRUE,'2000-01-01')`);
});

after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

test('PG: a blanked RSO target sent as a clear is deleted, audited, gone on reload and paid as a blank target counted as 0', { skip }, async () => {
    const month = '2001-02';
    const first = await call(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 20000, heads: [
            { head_slug: 'sale', method: 'salary_multiple', multiple: 10 },
            { head_slug: 'diamond', method: 'salary_multiple', multiple: 3 },
            { head_slug: 'collection', method: 'absolute', param: 5000 },
        ] },
        { emp_code: '102', rso_name: 'Synthetic RSO B', branch_id: 2, salary: 18000, heads: [
            { head_slug: 'diamond', method: 'salary_multiple', multiple: 2 },
        ] },
    ] } });
    assert.equal(first.status, 200, JSON.stringify(first.body));

    /* Excel-import shape: a row that does not name a head leaves it as saved. */
    const partial = await call(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 21000, heads: [{ head_slug: 'sale', method: 'salary_multiple', multiple: 10 }] },
    ] } });
    assert.equal(partial.status, 200, JSON.stringify(partial.body));
    assert.deepEqual((await rsoTargets(month)).map((r) => [r.rso_key, r.head_slug]),
        [['E:101', 'collection'], ['E:101', 'diamond'], ['E:101', 'sale'], ['E:102', 'diamond']]);

    /* The page blanks A's Diamond multiple and Collection target. */
    const cleared = await call(saveRso, { body: { month, rows: [
        { emp_code: '101', rso_name: 'Synthetic RSO A', branch_id: 1, salary: 21000, heads: [
            { head_slug: 'sale', method: 'salary_multiple', multiple: 10 },
            { head_slug: 'diamond', clear: true },
            { head_slug: 'collection', clear: true },
        ] },
    ] } });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.deepEqual(cleared.body, { ok: true, saved: 1, skipped: [] });
    assert.deepEqual(await rsoTargets(month), [
        { rso_key: 'E:101', head_slug: 'sale', multiple: 10, param: null, resolved: 210000 },
        { rso_key: 'E:102', head_slug: 'diamond', multiple: 2, param: null, resolved: 36000 },   // another RSO's same head is untouched
    ]);

    /* Audited in the same transaction: the before-state holds the removed rows, the after-state does not. */
    const last = (await schemeEvents(month)).at(-1);
    assert.deepEqual(last.before_state.rso_targets.map((r) => r.head_slug), ['collection', 'diamond', 'sale']);
    assert.deepEqual(last.after_state.rso_targets.map((r) => r.head_slug), ['sale']);
    assert.deepEqual(last.after_state.rso_keys, ['E:101']);

    /* Reload: the grid shows the heads blank, and the saved set the payout reads no longer has them. */
    const grid = await getRsoGrid({ month, user: admin });
    const a = grid.rows.find((row) => row.rso_key === 'E:101');
    assert.deepEqual(a.heads.diamond, {});
    assert.deepEqual(a.heads.collection, {});
    assert.equal(Number(a.heads.sale.multiple), 10);
    const saved = await getRsoSaved({ month, user: admin });
    assert.deepEqual(saved.targets.filter((t) => t.rso_key === 'E:101').map((t) => t.head_slug), ['sale']);

    /* The live payout computes on the real target rows: a cleared head is a blank target counted as 0. */
    const payout = await withoutSalesSchemas(() => loadIncentivePayout({ month, user: admin, live: true }));
    const rowA = payout.rows.find((row) => row.rso_key === 'E:101');
    const rowB = payout.rows.find((row) => row.rso_key === 'E:102');
    assert.ok(rowA && rowB, 'both RSOs are on the payout');
    assert.equal(payout.finalized, false);
    assert.ok(Number.isFinite(Date.parse(payout.computed_at)), 'a live estimate says when it was computed');
    assert.equal(rowA.heads.diamond.target, 0);
    assert.equal(rowA.heads.diamond.target_blank, true);
    assert.equal(rowB.heads.diamond.target, 36000);
    assert.equal('target_blank' in rowB.heads.diamond, false);
    assert.equal(payout.grandTotal, payout.rows.reduce((sum, row) => sum + row.total, 0));
});

test('PG: a clear is scoped like any other write, and the last word on a head wins', { skip }, async () => {
    const month = '2001-03';
    const seed = await call(saveRso, { body: { month, rows: [
        { emp_code: '201', rso_name: 'Synthetic RSO C', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', method: 'salary_multiple', multiple: 4 }] },
        { emp_code: '202', rso_name: 'Synthetic RSO D', branch_id: 2, salary: 10000, heads: [{ head_slug: 'kitty', method: 'salary_multiple', multiple: 5 }] },
    ] } });
    assert.equal(seed.status, 200, JSON.stringify(seed.body));

    /* A showroom-1 manager cannot clear a showroom-2 RSO's target. */
    const outside = await call(saveRso, { user: manager, body: { month, rows: [
        { emp_code: '202', rso_name: 'Synthetic RSO D', branch_id: 2, salary: 10000, heads: [{ head_slug: 'kitty', clear: true }] },
    ] } });
    assert.equal(outside.status, 200, JSON.stringify(outside.body));
    assert.deepEqual(outside.body, { ok: true, saved: 0, skipped: [{ row: 1, emp_code: '202', reason: 'out_of_scope' }] });

    /* Within one payload the later row decides: a value after a clear keeps the target, a clear after a value removes it. */
    const merged = await call(saveRso, { user: manager, body: { month, rows: [
        { emp_code: '201', rso_name: 'Synthetic RSO C', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', clear: true }] },
        { emp_code: '201', rso_name: 'Synthetic RSO C', branch_id: 1, salary: 10000, heads: [{ head_slug: 'kitty', method: 'salary_multiple', multiple: 6 }] },
    ] } });
    assert.equal(merged.status, 200, JSON.stringify(merged.body));
    assert.deepEqual(merged.body.skipped, [{ row: 1, emp_code: '201', reason: 'merged_with_later_row', overwritten: [
        { field: 'salary', by_row: 2 }, { field: 'branch_id', by_row: 2 }, { field: 'rso_name', by_row: 2 }, { field: 'heads.kitty', by_row: 2 },
    ] }]);
    assert.deepEqual((await rsoTargets(month)).map((r) => [r.rso_key, r.head_slug, r.multiple]), [['E:201', 'kitty', 6], ['E:202', 'kitty', 5]]);

    const removed = await call(saveRso, { user: manager, body: { month, rows: [
        { emp_code: '201', rso_name: 'Synthetic RSO C', branch_id: 1, salary: 10000, heads: [
            { head_slug: 'kitty', method: 'salary_multiple', multiple: 7 }, { head_slug: 'kitty', clear: true },
        ] },
    ] } });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.deepEqual((await rsoTargets(month)).map((r) => [r.rso_key, r.head_slug, r.multiple]), [['E:202', 'kitty', 5]]);
});

test('PG: blanking a showroom Sale or Kitty target while others stay deletes just that target, and the staff payout counts it as 0', { skip }, async () => {
    const month = '2001-04';
    const seed = await call(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'sale', method: 'absolute', param: 500000 },
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: 9 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 5000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 300000 },
        { branch_id: 2, head_slug: 'kitty', method: 'absolute', param: 2500 },
    ] } });
    assert.equal(seed.status, 200, JSON.stringify(seed.body));

    /* What the page sends: showroom 1 without its Sale row, showroom 2 without its Kitty row. */
    const saved = await call(saveStore, { body: { month, rows: [
        { branch_id: 1, head_slug: 'diamond', method: 'ratio_of_total_sale', param: 9 },
        { branch_id: 1, head_slug: 'kitty', method: 'absolute', param: 5000 },
        { branch_id: 2, head_slug: 'sale', method: 'absolute', param: 300000 },
    ] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual((await storeTargets(month)).map((r) => [r.branch_id, r.head_slug, r.param]),
        [[1, 'diamond', 9], [1, 'kitty', 5000], [2, 'sale', 300000]]);
    const store = await getStoreTargets({ month, user: admin });
    assert.equal(store.rows.find((r) => r.branch_id === 1 && r.head_slug === 'diamond').resolved_value * 1, 0, 'a % tier resolves to ₹0 once the sale target is blank');

    await pool.query(`INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id) VALUES
        ('901', 'Synthetic SM one', 'sm1@example.invalid', 'x', 'manager', 1), ('902', 'Synthetic SM two', 'sm2@example.invalid', 'x', 'manager', 2)`);
    const payout = await withoutSalesSchemas(() => loadStaffPayout({ month, staffClass: 'store_manager', user: admin, live: true }));
    const byBranch = new Map(payout.rows.map((row) => [row.branch_id, row]));
    const one = byBranch.get(1), two = byBranch.get(2);
    assert.ok(one && two, 'both showrooms are on the staff payout');
    assert.ok(Number.isFinite(Date.parse(payout.computed_at)), 'a live estimate says when it was computed');
    assert.equal(one.heads.sale.target, 0);
    assert.equal(one.heads.sale.target_blank, true);
    assert.equal(two.heads.sale.target, 300000);
    assert.equal('target_blank' in two.heads.sale, false);
    assert.equal(two.heads.kitty.target, 0);
    assert.equal(two.heads.kitty.target_blank, true);
    assert.equal(one.heads.kitty.target, 5000);
    assert.equal('target_blank' in one.heads.kitty, false);
});

test('PG: negative RSO incentive values and scoring weightages that do not total 100 save exactly as typed', { skip }, async () => {
    const month = '2001-05';
    const incentive = await call(saveIncentive, { body: { month, config: {
        settings: { kitty_basis: 'gross', kitty_from_instalment: 6, premature_on_net: true, kitty_negative_deduct_pct: 10, kitty_periods_count: 1, kitty_negative_basis: 'fixed_pct' },
        slabs: { kitty: [{ threshold_pct: -10, rate: -1, rate_type: 'pct' }, { threshold_pct: 100, rate: 5, rate_type: 'pct' }] },
        tagBonuses: [{ head_slug: 'diamond', tag_threshold: -40000, bonus_pct: -0.5, min_tier: 2 }],
        gates: [{ head_slug: 'kitty', gate_metric: 'collection', threshold_pct: -10, slabs_down: 1, direction: 'down' }],
        specialTags: [{ main_category: 'pjws', tag_id: 'T-9', rate: -2, rate_type: 'pct' }],
    } } });
    assert.equal(incentive.status, 200, JSON.stringify(incentive.body));
    const stored = await snapshot(`SELECT
        (SELECT json_agg(json_build_array(threshold_pct::float, rate::float) ORDER BY tier) FROM targets.incentive_slabs WHERE scheme_id = s.id AND head_slug = 'kitty') AS slabs,
        (SELECT json_agg(json_build_array(tag_threshold::float, bonus_pct::float)) FROM targets.incentive_tag_bonuses WHERE scheme_id = s.id) AS bonus,
        (SELECT json_agg(threshold_pct::float) FROM targets.incentive_gates WHERE scheme_id = s.id) AS gates,
        (SELECT json_agg(rate::float) FROM targets.incentive_special_tags WHERE scheme_id = s.id) AS special
      FROM targets.schemes s WHERE s.period_month = $1::date`, [`${month}-01`]);
    assert.deepEqual(stored[0], { slabs: [[-10, -1], [100, 5]], bonus: [[-40000, -0.5]], gates: [-10], special: [-2] });

    const staff_class = 'store_manager';
    const loaded = await call(getScoring, { query: { month, staff_class } });
    assert.equal(loaded.status, 200, JSON.stringify(loaded.body));
    const config = structuredClone(loaded.body);
    const active = config.params.filter((param) => param.is_active !== false);
    assert.ok(active.length >= 2, 'the default scorecard has active parameters');
    active.forEach((param, index) => { param.weightage = index === 0 ? 115 - (active.length - 1) * 5 : 5; });
    const scoring = await call(saveScoring, { body: { month, staff_class, config: { ...config, expected_version: loaded.body.config_version } } });
    assert.equal(scoring.status, 200, JSON.stringify(scoring.body));
    const weights = await snapshot(`SELECT COALESCE(SUM(c.weightage), 0)::float AS total FROM targets.score_cards c
        JOIN targets.schemes s ON s.id = c.scheme_id WHERE s.period_month = $1::date AND c.staff_class = $2 AND c.is_active`, [`${month}-01`, staff_class]);
    assert.equal(weights[0].total, 115);
});

test('PG: both target templates open with Report info, and the import reads the data sheet of a new or an older single-sheet file', { skip }, async () => {
    const month = '2001-06';
    const store = XLSX.read(await buildStoreTemplate(admin), { type: 'buffer' });
    assert.deepEqual(store.SheetNames, ['Report info', 'Showroom Targets']);
    const info = Object.fromEntries(XLSX.utils.sheet_to_json(store.Sheets['Report info'], { header: 1 }).slice(1));
    assert.equal(info.Report, 'Showroom targets import template');
    assert.equal(info['Data sheet'], 'Showroom Targets');
    assert.equal(info.Coverage, '2 active showrooms × 4 heads (8 rows)');
    const rso = XLSX.read(await buildRsoTemplate({ month, user: admin }), { type: 'buffer' });
    assert.deepEqual(rso.SheetNames, ['Report info', 'RSO Targets']);

    const sheet = store.Sheets['Showroom Targets'];
    XLSX.utils.sheet_add_aoa(sheet, [[250000]], { origin: 'E2' });   // A · Sale
    XLSX.utils.sheet_add_aoa(sheet, [[9]], { origin: 'E3' });        // A · Diamond %
    const imported = await importStoreTemplate({ month, buffer: XLSX.write(store, { type: 'buffer', bookType: 'xlsx' }), user: admin });
    assert.equal(imported.imported, 2);
    assert.deepEqual((await storeTargets(month)).map((r) => [r.branch_id, r.head_slug, r.param]), [[1, 'diamond', 9], [1, 'sale', 250000]]);

    const legacy = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(legacy, XLSX.utils.aoa_to_sheet([
        ['Showroom Code', 'Showroom', 'Head', 'Unit (₹ or %)', 'Value'], ['B', 'Showroom two', 'Kitty', '₹', 5000],
    ]), 'Sheet1');
    const older = await importStoreTemplate({ month, buffer: XLSX.write(legacy, { type: 'buffer', bookType: 'xlsx' }), user: admin });
    assert.equal(older.imported, 1);
    assert.deepEqual((await storeTargets(month)).map((r) => [r.branch_id, r.head_slug, r.param]), [[1, 'diamond', 9], [1, 'sale', 250000], [2, 'kitty', 5000]]);
});

/* The RSO targets template is the sheet an admin fills to set every RSO's
   targets for the month. It was built from the paged grid, whose page size is
   capped at 200, so from the 201st RSO on (by name) the template silently left
   RSOs out: they could not be given a target from the file, and a head with no
   target pays as a blank target counted as 0. The template lists every RSO. */
test('PG: the RSO targets template lists every RSO in scope, not one page of them', { skip }, async () => {
    const month = '2001-07';
    const count = 205;
    const rows = Array.from({ length: count }, (_, index) => ({
        emp_code: String(5000 + index), rso_name: `Synthetic RSO ${String(index).padStart(3, '0')}`,
        branch_id: 1 + (index % 2), salary: 10000, heads: [{ head_slug: 'sale', method: 'salary_multiple', multiple: 5 }],
    }));
    const saved = await call(saveRso, { body: { month, rows } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((await getRsoGrid({ month, user: admin })).total, count);

    const book = XLSX.read(await buildRsoTemplate({ month, user: admin }), { type: 'buffer' });
    const listed = XLSX.utils.sheet_to_json(book.Sheets['RSO Targets'], { header: 1 }).slice(1).filter((row) => row.length);
    assert.equal(listed.length, count, 'Every RSO is in the template');
    assert.deepEqual(new Set(listed.map((row) => String(row[0]))), new Set(rows.map((row) => row.emp_code)));
});

test('parseSpecialTags re-imports the "Download current" file (report block, text-literal tag IDs, BOM) and skips a Report info sheet', () => {
    const csv = '\uFEFF# Report,Special tag incentives\n# Month,Sep 2026\n# Rows,2\n\nMain Category,Tag ID,Rate,Type\npjws,"=""00099""",7,%\n,"=""ABC-1""",5000,₹\n';
    assert.deepEqual(parseSpecialTags(Buffer.from(csv, 'utf8')), [
        { main_category: 'pjws', tag_id: '00099', rate: 7, rate_type: 'pct' },
        { main_category: null, tag_id: 'ABC-1', rate: 5000, rate_type: 'flat' },
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Field', 'Value'], ['Report', 'Special tags'], ['Tag', 'not a table']]), 'Report info');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Main Category', 'Tag ID', 'Rate', 'Type'], ['pjws', 'T-1', 3, '%']]), 'Tags');
    assert.deepEqual(parseSpecialTags(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })), [{ main_category: 'pjws', tag_id: 'T-1', rate: 3, rate_type: 'pct' }]);
});
