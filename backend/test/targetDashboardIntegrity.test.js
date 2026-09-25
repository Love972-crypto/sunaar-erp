import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { clearCache } from '../src/lib/responseCache.js';
import { buildStoreDashboardRows } from '../src/services/targetDashboard.rules.js';
import { overviewInsights, pulseInsights, daySnapshot, showroomsByRange, showroomsByRangeExportXlsx, branchHeadActuals } from '../src/services/salesInsights.service.js';
import { reportingSelection } from '../src/services/reportingScope.service.js';
import { getDashboard as getDashboardController, saveStore, saveScoring, storeImport } from '../src/controllers/targets.controller.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

// Expose private helpers from the actual source in memory to prove opt-in isolation.
// Relative dependencies still resolve to the same local pool; nothing is written or connected.
const serviceUrl = new URL('../src/services/targets.service.js', import.meta.url);
const require = createRequire(serviceUrl);
const source = (await readFile(serviceUrl, 'utf8')).replace(/^(import[^\n]+from )'([^']+)'/gm,
    (_, prefix, specifier) => `${prefix}'${specifier.startsWith('.') ? new URL(specifier, serviceUrl).href : pathToFileURL(require.resolve(specifier)).href}'`);
const service = await import(`data:text/javascript;base64,${Buffer.from(`${source}\nexport { storeAchievement, rsoAchievement, collectionAchievement, kittyAchievement, dashboardActualWindow, validateScoringPayload };`).toString('base64')}`);
const admin = { role: 'admin', sub: 1, account_type: 'admin', full_name: 'Synthetic admin' };
const roster = [
    { id: 1, code: 'A', name: 'Observed', active_since: '2026-09-05' },
    { id: 2, code: 'B', name: 'Missing', active_since: '2026-01-01' },
    { id: 3, code: 'C', name: 'Registered', active_since: null },
    { id: 4, code: 'D', name: 'Future', active_since: '2026-10-01' },
    { id: 5, code: 'E', name: 'Zero', active_since: '2026-01-01' },
];
const target = (branch, slug = 'sale', value = 100) => ({ branch_id: branch, head_slug: slug, tier: 1, method: 'absolute', param: value, resolved_value: value });
const assemble = (extra = {}) => buildStoreDashboardRows({ month: '2026-09-01', roster,
    targets: [target(1), target(2), target(3), target(4), target(5), target(99)],
    storeActuals: new Map([[1, { sale: 50.25, diamond: 10, antique: 0 }], [3, { sale: 900 }], [4, { sale: 800 }], [5, { sale: 0, diamond: 0, antique: 0 }]]),
    kittyActuals: new Map([[1, 0], [3, 100]]), ...extra });
const response = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};

/* ───────────────────────── PostgreSQL ─────────────────────────
   Runs only against a newly created empty loopback database named by
   TARGET_DASHBOARD_TEST_URL (DB_* must point at the same database). Declared
   first so no stubbed test below has touched the pool. */
const disposable = await requireDisposableUrl('TARGET_DASHBOARD_TEST_URL', /^sunaar_target_dashboard_test_[a-z0-9_]+$/, { appPool: pool });
const pgSkip = disposable.skip;
const pgMonth = { from: '2025-03-01', to: '2025-03-31' };
const pgInsert = (branch, date, invoice, tag, qty, value, category = 'gold-plain') => pool.query(
    `INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, rsoname, _main_category, cat, nw, dmdwt, totaldiscount, taxamount)
     VALUES ($1, 'FIXTURE', $2, $3, $4, $5, $6, 'Person-42', $7, 'Fixture', 0, 0, 0, 0)`,
    [date, invoice, tag, qty, value, branch, category]);

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    const schema = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await pool.query('CREATE SCHEMA IF NOT EXISTS core; CREATE SCHEMA IF NOT EXISTS hr;');
    // Current repository definitions, without the unrelated schema.sql seeds.
    for (const name of ['core.branches', 'hr.employees']) {
        const statement = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(statement, `Current ${name} definition is required`);
        await pool.query(statement[0]);
    }
    /* sells is the real column (2026_09_28_branch_sells.sql), not a constant, so a
       warehouse row can be written and must drop out of the selling roster. */
    await pool.query(`ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS active_since date;
        ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS sells boolean NOT NULL DEFAULT TRUE;
        CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, b.sells FROM core.branches b; -- production shape: no WHERE, is_active and sells exposed`);
    for (const file of ['targets-schema.sql', 'kitty-schema.sql', 'collections-schema.sql', 'sales-schema.sql', 'payments-schema.sql', 'payments-views.sql'])
        await pool.query(await readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT');
    // The monthly Kitty and collection sources are range-partitioned with no partition of their own.
    await pool.query('CREATE TABLE IF NOT EXISTS kitty.monthly_performance_fixture PARTITION OF kitty.monthly_performance DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS collections.daily_performance_fixture PARTITION OF collections.daily_performance DEFAULT');
    await pool.query(`INSERT INTO core.branches (id, code, name, is_active, active_since) VALUES
        (1, 'AA', 'Alpha', TRUE, '2024-01-01'), (2, 'BB', 'Beta', TRUE, '2024-01-01'),
        (3, 'CC', 'Closed', FALSE, '2024-01-01'), (4, 'DD', 'Registered', TRUE, NULL)`);
    for (const row of [
        [1, '2025-03-05', 'INV1', 'a', 1, 1000], [1, '2025-03-05', 'INV1', 'b', 1, 500, 'diamond-jewellery'],
        [1, '2025-03-06', 'INV2', 'c', 1, 300, 'pjws'], [1, '2025-03-07', 'INV2', 'c', -1, -300, 'pjws'],
        [1, '2025-02-28', 'INV0', 'z', 1, 111],
        [2, '2025-03-10', 'INV1', 'd', 1, 700], [2, '2025-03-11', 'INV3', 'e', 1, 250, 'diamond-jewellery'],
        [3, '2025-03-10', 'INV9', 'x', 1, 99999], [4, '2025-03-10', 'INV9', 'y', 1, 99999],
    ]) await pgInsert(...row);
    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
});

after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

test('PG: a showroom target sale actual equals its showroom row, pulse total, overview and export for one window', { skip: pgSkip }, async () => {
    const dashboard = await service.getDashboard({ month: '2025-03', user: admin });
    const store = (code) => dashboard.stores.find((row) => row.branch_code === code);
    assert.deepEqual(dashboard.stores.map((row) => row.branch_code), ['AA', 'BB', 'DD']);
    assert.deepEqual(dashboard.actualWindow, { ...pgMonth, available: true });
    assert.equal(dashboard.metadata.readConsistency, 'repeatable_read_request');
    const showrooms = await showroomsByRange({ user: admin, ...pgMonth });
    const row = (code) => showrooms.rows.find((item) => item.branch_code === code);
    for (const [code, sale] of [['AA', 1500], ['BB', 950]]) {
        assert.equal(store(code).heads.sale.actual, sale, `${code} target sale actual`);
        assert.equal(row(code).value, sale, `${code} showroom row`);
        assert.equal((await pulseInsights({ user: admin, ...pgMonth, branchCodes: [code] })).thisMtd.totals.value, sale, `${code} pulse`);
    }
    assert.equal(store('AA').heads.diamond.actual, 500); assert.equal(store('AA').heads.antique.actual, 0);
    assert.equal(store('BB').heads.diamond.actual, 250);
    assert.equal(store('DD').coverage_state, 'registered'); assert.equal(store('DD').heads.sale.actual, null);
    const overview = await overviewInsights({ user: admin, ...pgMonth });
    assert.equal(overview.totals.value, 2450);
    assert.equal(overview.categories.reduce((sum, category) => sum + category.value, 0), 2450);
    assert.equal(showrooms.rangeTotal.value, 2450);
    assert.equal((await pulseInsights({ user: admin, ...pgMonth })).thisMtd.totals.value, 2450);
    const exported = await showroomsByRangeExportXlsx({ user: admin, ...pgMonth });
    const book = XLSX.read(exported.buffer, { type: 'buffer' });
    const sheet = XLSX.utils.sheet_to_json(book.Sheets.Overall);
    assert.equal(sheet.reduce((sum, item) => sum + (item['Total ₹'] ?? 0), 0), 2450);
    assert.equal(XLSX.utils.sheet_to_json(book.Sheets.Headline, { defval: null }).find((item) => item.Measure === 'Total sales ₹').Value, 2450,
        'The Headline sheet, read in the same snapshot, equals the Overall sum');
    assert.equal(dashboard.stores.reduce((sum, item) => sum + (item.heads.sale.actual ?? 0), 0), 2450);
    const narrowed = await service.getDashboard({ month: '2025-03', user: admin, branchCodes: ['bb'] });
    assert.deepEqual(narrowed.stores.map((item) => item.branch_code), ['BB']);
    assert.deepEqual(narrowed.selection, { branchCodes: ['BB'], valid: true });
    const denied = await service.getDashboard({ month: '2025-03', user: { role: 'manager', branch_ids: [1] }, branchCodes: ['BB'] });
    assert.deepEqual(denied.stores, []); assert.equal(denied.selection.valid, false);
});

test('PG: one unknown amount makes only that showroom unknown on every surface', { skip: pgSkip }, async () => {
    await pgInsert(1, '2025-03-12', 'INVN', 'unknown', 1, null);
    try {
        const dashboard = await service.getDashboard({ month: '2025-03', user: admin });
        const store = (code) => dashboard.stores.find((row) => row.branch_code === code);
        assert.equal(store('AA').heads.sale.actual, null);
        assert.equal(store('AA').heads.diamond.actual, 500);
        assert.equal(store('BB').heads.sale.actual, 950);
        const showrooms = await showroomsByRange({ user: admin, ...pgMonth });
        assert.equal(showrooms.rows.find((row) => row.branch_code === 'AA').value, null);
        assert.equal(showrooms.rows.find((row) => row.branch_code === 'BB').value, 950);
        assert.equal(showrooms.rangeTotal.value, null);
        assert.equal((await pulseInsights({ user: admin, ...pgMonth, branchCodes: ['AA'] })).thisMtd.totals.value, null);
        assert.equal((await pulseInsights({ user: admin, ...pgMonth, branchCodes: ['BB'] })).thisMtd.totals.value, 950);
        const overview = await overviewInsights({ user: admin, ...pgMonth });
        assert.equal(overview.totals.value, null);
        assert.equal(overview.branches.find((row) => row.code === 'AA').value, null);
        assert.equal(overview.branches.find((row) => row.code === 'BB').value, 950);
        assert.equal(overview.categories.find((row) => row.key === 'gold-plain').value, null);
        assert.equal(overview.categories.find((row) => row.key === 'diamond-jewellery').value, 750);
        assert.equal(overview.dailyTrend.find((row) => row.date === '2025-03-12').value, null);
    } finally { await pool.query("DELETE FROM sales.transactions WHERE tagid = 'unknown'"); }
});

test('PG: overview totals, categories and showroom rows share one snapshot while a sync commits', { skip: pgSkip }, async () => {
    const connect = pool.connect;
    let committed = false;
    pool.connect = async (...args) => {
        const client = await connect.apply(pool, args);
        const query = client.query.bind(client), release = client.release.bind(client);
        client.query = async (sql, params) => {
            const result = await query(sql, params);
            if (!committed && /AS existing_cust_rows/.test(String(sql))) {
                committed = true;
                const writer = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME,
                    user: process.env.DB_USER, password: process.env.DB_PASSWORD, ssl: false });
                await writer.connect();
                try {
                    await writer.query(`INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, _main_category)
                        VALUES ('2025-03-20', 'FIXTURE', 'SNAP', 'snapshot', 1, 5000, 2, 'diamond-jewellery')`);
                } finally { await writer.end(); }
            }
            return result;
        };
        client.release = (...rest) => { client.query = query; client.release = release; return release(...rest); };
        return client;
    };
    try {
        const report = await overviewInsights({ user: admin, ...pgMonth });
        assert.equal(committed, true, 'A writer committed between the totals and the rest of the report');
        assert.equal(report.totals.value, 2450);
        assert.equal(report.categories.reduce((sum, row) => sum + row.value, 0), 2450);
        assert.equal(report.branches.reduce((sum, row) => sum + (row.value ?? 0), 0), 2450);
        assert.equal(report.dailyTrend.reduce((sum, row) => sum + (row.value ?? 0), 0), 2450);
        pool.connect = connect;
        assert.equal((await overviewInsights({ user: admin, ...pgMonth })).totals.value, 7450, 'The next request sees the commit');
    } finally {
        pool.connect = connect;
        await pool.query("DELETE FROM sales.transactions WHERE tagid = 'snapshot'");
    }
});

test('PG: a financial-year range has no last-month comparison; a month compares the previous month', { skip: pgSkip }, async () => {
    const fy = await pulseInsights({ user: admin, from: '2025-04-01', to: '2025-09-14' });
    assert.equal(fy.growth.mom.value, null); assert.equal(fy.growth.momBasis, 'comparison-unavailable');
    assert.equal(fy.comparable.mom.basis, 'comparison-unavailable');
    assert.deepEqual(fy.lmMtd.window, { from: null, to: null, available: false, reason: 'range_overlaps_comparison' });
    const month = await pulseInsights({ user: admin, ...pgMonth, branchCodes: ['AA'] });
    assert.deepEqual(month.comparable.mom.window, { from: '2025-02-01', to: '2025-02-28', available: true, reason: null, elapsedDays: 31, comparisonDays: 28 });
    assert.equal(month.comparable.mom.lmMtd.value, 111);
    assert.equal(month.comparable.mom.growth.value, Number((((1500 - 111) / 111) * 100).toFixed(1)));
});

/* W3-04 (DASH-01, DASH-05, DASH-16, DASH-24): Kitty beside sales, never inside it. */
test('PG: Kitty rows never change sales totals; stores carry strict Kitty fields, category actuals, the base tier and SQL ratio targets', { skip: pgSkip }, async () => {
    const salesFigures = async () => ({
        overview: (await overviewInsights({ user: admin, ...pgMonth })).totals.value,
        pulse: (await pulseInsights({ user: admin, ...pgMonth })).thisMtd.totals.value,
        showrooms: (await showroomsByRange({ user: admin, ...pgMonth })).rangeTotal.value,
        stores: (await service.getDashboard({ month: '2025-03', user: admin })).stores.map((row) => [row.branch_code, row.heads.sale.actual]),
    });
    const before = await salesFigures();
    const { rows: [scheme] } = await pool.query(`INSERT INTO targets.schemes (period_month) VALUES ('2025-03-01') RETURNING id`);
    try {
        await pool.query(`INSERT INTO kitty.monthly_performance
            (period_month, store_code, code, rso_name_raw, rso_key, _branch_id, new_acc_total, new_value_total, pre_acc_total, pre_value_total, net_acc_total, net_value_total, synced_at)
            VALUES ('2025-03-01', 'AA', 'AA', 'Person-42', 'E:42', 1, 4, 1000, 1, 200, 3, 800, '2025-04-01 10:30:00+05:30'),
                   ('2025-03-01', 'BB', 'BB', 'Person-43', 'E:43', 2, 2, NULL, 0, 0, 2, NULL, '2025-04-02 10:30:00+05:30'),
                   ('2025-03-01', 'ZZ', NULL, 'Person-44', 'E:44', NULL, 1, 70, 0, 0, 1, 70, '2025-04-02 11:00:00+05:30')`);
        await pool.query(`INSERT INTO collections.daily_performance (collection_date, store_code, code, rso_name_raw, rso_key, _branch_id, collection_value, synced_at)
            VALUES ('2025-03-01', 'AA', 'AA', 'Person-42', 'E:42', 1, 500, '2025-04-01 11:00:00+05:30')`);
        await pool.query(`INSERT INTO targets.store_targets (scheme_id, branch_id, head_slug, tier, method, param, resolved_value) VALUES
            ($1, 1, 'sale', 1, 'absolute', 1000, 1000), ($1, 1, 'sale', 2, 'absolute', 2000, 2000),
            ($1, 1, 'diamond', 1, 'ratio_of_total_sale', 12.5, 125), ($1, 2, 'antique', 1, 'ratio_of_total_sale', 10.05, 100.5)`, [scheme.id]);
        assert.deepEqual(await salesFigures(), before, 'Kitty and collection rows never change a sales figure');

        const dashboard = await service.getDashboard({ month: '2025-03', user: admin });
        const store = (code) => dashboard.stores.find((row) => row.branch_code === code);
        const figures = (kitty) => ({ grossNewValue: kitty.grossNewValue, newAccounts: kitty.newAccounts, preMaturedValue: kitty.preMaturedValue,
            preMaturedAccounts: kitty.preMaturedAccounts, netValue: kitty.netValue, netAccounts: kitty.netAccounts, collectionValue: kitty.collectionValue });
        assert.deepEqual(figures(store('AA').kitty),
            { grossNewValue: 1000, newAccounts: 4, preMaturedValue: 200, preMaturedAccounts: 1, netValue: 800, netAccounts: 3, collectionValue: 500 });
        assert.equal(store('AA').kitty.syncedAt, '2025-04-01T05:00:00.000Z');
        assert.equal(store('AA').heads.kitty.actual, 1000);
        assert.equal(store('BB').kitty.grossNewValue, null); assert.equal(store('BB').kitty.newAccounts, 2);
        assert.equal(store('BB').heads.kitty.actual, null);
        assert.equal(dashboard.kittySummary.grossNewValue, null); assert.equal(dashboard.kittySummary.newAccounts, 6);
        assert.equal(dashboard.kittySummary.collectionValue, 500);
        assert.equal(dashboard.kittySummary.unattributedRows, 1);
        assert.equal(dashboard.kittySyncedAt, '2025-04-02T05:00:00.000Z');

        assert.deepEqual(store('AA').category_actuals, { gold_plain: 1000, diamond: 500, pjws: 0, others: 0 });
        assert.deepEqual(store('AA').category_unclassified, { value: 0, pieces: 0, included_in: 'others' });
        assert.equal(store('AA').scope, 'showroom_total');
        const sale = store('AA').heads.sale;
        assert.equal(sale.base_target, 1000); assert.equal(sale.base_achievement_pct, 150);
        assert.equal(sale.target, 2000); assert.equal(sale.active_tier, 2);
        assert.equal(store('AA').heads.diamond.target, 188, 'ROUND(12.5 × 1500.00 ÷ 100) in NUMERIC rounds 187.5 away from zero');
        assert.equal(store('BB').heads.antique.target, 95, '10.05% of 950.00 is 95.475');

        const narrowed = await service.getDashboard({ month: '2025-03', user: admin, branchCodes: ['AA'] });
        assert.equal(narrowed.kittySummary.grossNewValue, 1000); assert.equal(narrowed.kittySummary.unattributedRows, null);
    } finally {
        await pool.query('DELETE FROM kitty.monthly_performance');
        await pool.query('DELETE FROM collections.daily_performance');
        await pool.query('DELETE FROM targets.schemes WHERE id = $1', [scheme.id]);
    }
});

/* W3-04 (DASH-11, DASH-12, DASH-19, DASH-20, DASH-26) through real SQL. */
test('PG: freshness ignores unselected showrooms; unclassified stays in Others; returns, weights and gap days come from SQL', { skip: pgSkip }, async () => {
    const april = { from: '2025-04-01', to: '2025-04-03' };
    const insert = (branch, date, invoice, tag, qty, value, category, nw, dmdwt) => pool.query(
        `INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, rsoname, _main_category, cat, nw, dmdwt, totaldiscount, taxamount)
         VALUES ($1, 'FIXTURE', $2, $3, $4, $5, $6, 'Person-42', $7, 'Fixture', $8, $9, 0, 0)`,
        [date, invoice, tag, qty, value, branch, category, nw, dmdwt]);
    try {
        await insert(1, '2025-04-01', 'AP1', 'fresh-a', 1, 1000, 'gold-plain', 5.5, 0);
        await insert(1, '2025-04-01', 'AP1', 'fresh-b', -1, -200, 'gold-plain', 1.25, 0);
        await insert(1, '2025-04-03', 'AP2', 'fresh-c', 1, 100, null, 0, 0);
        await insert(1, '2025-04-03', 'AP2', 'fresh-d', 1, 50, 'others', 0, 0);
        await insert(1, '2025-04-03', 'AP2', 'fresh-e', 1, 400, 'diamond-jewellery', 0, 1.75);
        await insert(2, '2025-04-02', 'BP1', 'fresh-f', 1, 300, 'pjws', null, 0);
        await pool.query(`INSERT INTO sales.branch_day_sync (sale_date, branch_code, last_sync_at) VALUES
            ('2025-04-01', 'AA', '2025-04-02 09:00:00+05:30'), ('2025-04-03', 'AA', '2025-04-04 09:00:00+05:30'),
            ('2025-04-02', 'BB', '2025-04-05 09:00:00+05:30'), ('2025-04-03', 'CC', '2025-04-09 09:00:00+05:30'),
            ('2025-04-05', 'AA', '2025-04-10 09:00:00+05:30')`);
        const args = { user: admin, ...april, branchCodes: ['AA'] };
        const overview = await overviewInsights(args);
        const pulse = await pulseInsights(args);
        const day = await daySnapshot({ user: admin, date: '2025-04-03', branchCodes: ['AA'] });
        assert.equal(overview.freshness.lastSyncAt, '2025-04-04T03:30:00.000Z', 'BB (unselected), CC (closed) and a date after the window never count');
        assert.equal(overview.freshness.oldestBranchSyncAt, '2025-04-04T03:30:00.000Z');
        assert.deepEqual(pulse.freshness, overview.freshness);
        assert.equal(day.freshness.lastSyncAt, '2025-04-04T03:30:00.000Z');
        const network = await pulseInsights({ user: admin, ...april });
        assert.equal(network.freshness.lastSyncAt, '2025-04-05T03:30:00.000Z');
        assert.equal(network.freshness.oldestBranchSyncAt, '2025-04-04T03:30:00.000Z');
        assert.equal(network.freshness.showroomsWithSyncRecord, 2);

        const disclosed = { value: 100, pieces: 1, includedIn: 'others' };
        const others = pulse.thisMtd.byCategory.find((category) => category.slug === 'others');
        assert.equal(others.value, 150); assert.deepEqual(others.unclassified, disclosed);
        assert.deepEqual(overview.categories.find((category) => category.key === 'others').unclassified, disclosed);
        assert.deepEqual(day.byCategory.find((category) => category.slug === 'others').unclassified, disclosed);
        const showroom = (await showroomsByRange(args)).rows[0];
        assert.deepEqual(showroom.by_category.find((category) => category.slug === 'others').unclassified, disclosed);

        const totals = pulse.thisMtd.totals;
        assert.equal(totals.value, 1350); assert.equal(totals.grossSaleValue, 1550); assert.equal(totals.returnValue, -200);
        assert.equal(totals.returnLines, 1); assert.equal(totals.undirectedLines, 0); assert.equal(totals.returnRatioPct, 12.9);
        const bucket = (slug) => pulse.thisMtd.byCategory.find((category) => category.slug === slug);
        assert.equal(bucket('gold-plain').net_weight_g, 6.75); assert.equal(bucket('diamond-jewellery').dmd_carat, 1.75);
        assert.equal(bucket('pjws').label, 'Antique / PJWS');
        assert.equal(network.thisMtd.byCategory.find((category) => category.slug === 'pjws').net_weight_g, null, 'An unknown weight is null');

        assert.deepEqual(overview.dailyTrend.map((row) => [row.date, row.value]), [['2025-04-03', 550], ['2025-04-02', null], ['2025-04-01', 800]]);
        assert.equal(overview.dailyTrend[1].observed, false);
        assert.equal(overview.trend.length, 13);
        assert.equal(overview.trend.find((row) => row.month === '2025-03').value, 1500);
        assert.equal(overview.trend.find((row) => row.month === '2024-06').value, null);
    } finally {
        await pool.query("DELETE FROM sales.transactions WHERE tagid LIKE 'fresh-%'");
        await pool.query('DELETE FROM sales.branch_day_sync');
    }
});

/* W3-04 (DASH-24): money stays NUMERIC in SQL until the final figure. */
test('PG: 10,000 lines of ₹0.10 plus ₹12,345,678.91 total exactly, and a ratio target resolves from that exact total', { skip: pgSkip }, async () => {
    const may = { from: '2025-05-01', to: '2025-05-31' };
    const { rows: [scheme] } = await pool.query(`INSERT INTO targets.schemes (period_month) VALUES ('2025-05-01') RETURNING id`);
    try {
        await pool.query(`INSERT INTO sales.transactions (sale_date, code, invno, tagid, qty, finalsalepricewithtax, _branch_id, rsoname, _main_category, cat, nw, dmdwt, totaldiscount, taxamount)
            SELECT '2025-05-10', 'FIXTURE', 'DEC' || n, 'decimal-' || n, 1, 0.10, 1, 'Person-42', 'gold-plain', 'Fixture', 0, 0, 0, 0
              FROM generate_series(1, 10000) AS n`);
        await pgInsert(1, '2025-05-11', 'DECBIG', 'decimal-big', 1, 12345678.91);
        await pool.query(`INSERT INTO targets.store_targets (scheme_id, branch_id, head_slug, tier, method, param, resolved_value)
            VALUES ($1, 1, 'diamond', 1, 'ratio_of_total_sale', 12.5, 0)`, [scheme.id]);
        assert.equal((await pulseInsights({ user: admin, ...may, branchCodes: ['AA'] })).thisMtd.totals.value, 12346678.91);
        const heads = await branchHeadActuals({ user: admin, ...may, selection: await reportingSelection(admin, null, ['AA']), client: pool });
        assert.equal(heads.get(1).totalExact, '12346678.91', 'The exact NUMERIC text of the sale total');
        const dashboard = await service.getDashboard({ month: '2025-05', user: admin, branchCodes: ['AA'] });
        assert.equal(dashboard.stores[0].heads.sale.actual, 12346678.91);
        assert.equal(dashboard.stores[0].heads.diamond.target, 1543335, '12.5% of 12346678.91 is 1543334.86375');
    } finally {
        await pool.query("DELETE FROM sales.transactions WHERE tagid LIKE 'decimal-%'");
        await pool.query('DELETE FROM targets.schemes WHERE id = $1', [scheme.id]);
    }
});

/* ───────────────────────── Offline ───────────────────────── */

test('dashboard assembly retains the full active roster, source zero and separate target/coverage states', () => {
    const rows = assemble();
    assert.deepEqual(rows.map((r) => r.branch_code), ['A', 'B', 'C', 'D', 'E']);
    assert.deepEqual(rows.map((r) => r.coverage_state), ['data_present', 'missing', 'registered', 'not_open', 'data_present']);
    assert.equal(rows[0].heads.sale.actual, 50.25);
    assert.equal(rows[0].heads.kitty.actual, 0);
    assert.equal(rows[0].heads.kitty.target, null);
    assert.equal(rows[0].heads.kitty.state, 'not-set');
    for (const row of rows.slice(1, 4)) {
        assert.equal(row.heads.sale.actual, null);
        assert.equal(row.heads.sale.target, 100);
        assert.equal(row.heads.sale.achievement_pct, null);
        assert.equal(row.has_actuals, false);
        assert.equal(Object.keys(row.heads).length, 4);
    }
    assert.equal(rows[4].heads.sale.actual, 0);
    assert.equal(rows[4].heads.sale.achievement_pct, 0);
    assert.equal(rows[4].has_actuals, true);
});

test('new roster rows need no target seed; unknown amount differs from missing record', () => {
    const added = { id: 6, code: 'F', name: 'Newly registered', active_since: null };
    const rows = assemble({ roster: [...roster, added], targets: [], storeActuals: new Map([[1, { sale: null, diamond: null, antique: 0 }]]) });
    assert.equal(rows.length, 6);
    assert.equal(rows[0].coverage, true);
    assert.equal(rows[0].heads.sale.actual, null);
    assert.equal(rows[0].heads.sale.coverage, true);
    assert.equal(rows[0].heads.sale.state, 'not-set');
    assert.equal(rows[0].heads.sale.target, null);
    assert.equal(rows[5].coverage_state, 'registered');
});

test('ratio targets come from SQL and keep the active tier, the base tier and explicit units; without a SQL value they stay unknown', () => {
    const tiers = [10, 20, 30].map((param, i) => ({ ...target(1, 'diamond'), tier: i + 1, method: 'ratio_of_total_sale', param }));
    const ratioTargets = new Map([['1|diamond|1', 100], ['1|diamond|2', 200], ['1|diamond|3', 300]]);
    const row = assemble({ targets: tiers, ratioTargets, storeActuals: new Map([[1, { sale: 1000, diamond: 250, antique: 0 }]]) })[0];
    assert.equal(row.heads.diamond.target, 300);
    assert.equal(row.heads.diamond.actual_ratio, 25);
    assert.equal(row.heads.diamond.active_tier, 3);
    assert.equal(row.heads.diamond.tiers_met, 2);
    assert.equal(row.heads.diamond.achievement_pct, 83.3);
    assert.equal(row.heads.diamond.base_tier, 1); assert.equal(row.heads.diamond.base_target, 100);
    assert.equal(row.heads.diamond.base_achievement_pct, 250); assert.equal(row.heads.diamond.base_is_ratio, true);
    assert.equal(row.heads.diamond.base_param, 10);
    assert.equal(row.heads.diamond.actual_unit, 'INR');
    assert.equal(row.heads.diamond.param_unit, 'percent');
    const withoutSql = assemble({ targets: tiers, storeActuals: new Map([[1, { sale: 1000, diamond: 250, antique: 0 }]]) })[0].heads.diamond;
    assert.ok(withoutSql.tiers.every((tier) => tier.target === null), 'The rules module never multiplies money itself');
    const unknown = assemble({ targets: tiers, storeActuals: new Map() })[0].heads.diamond;
    assert.equal(unknown.target, null);
    assert.equal(unknown.achievement_pct, null);
    assert.equal(unknown.active_tier, 1);
    assert.equal(unknown.tiers_met, null);
});

/* A read-only stand-in for the database behind getDashboard. The shared head
   actuals statement is evaluated over synthetic sales lines exactly as its SQL
   is written (window, selection, roster opening date, null-strict sums), and the
   snapshot client records its transaction. */
const dashboardRoster = [
    { id: 1, code: 'A', name: 'Observed', active_since: '2025-08-05' },
    { id: 2, code: 'B', name: 'Missing', active_since: '2025-01-01' },
    { id: 3, code: 'C', name: 'Registered', active_since: null },
    { id: 4, code: 'D', name: 'Future', active_since: '2025-09-01' },
    { id: 5, code: 'E', name: 'Zero', active_since: '2025-01-01' },
];
const line = (branch, date, value, cat = 'gold-plain') => ({ branch, date, value, cat });
const dashboardLines = [
    line(1, '2025-08-04', 999),                        // before A opened
    line(1, '2025-08-05', 40.25), line(1, '2025-08-06', 10, 'diamond-jewellery'),
    line(3, '2025-08-10', 900),                        // registered, never opened
    line(4, '2025-08-10', 800),                        // opens after the month
    line(5, '2025-08-10', 25, 'pjws'), line(5, '2025-08-11', -25, 'pjws'),
    line(1, '2025-09-01', 7),                          // after the month
];
/* A head with tiers 100 / 150 and actual 120 (DASH-16). */
test('a head carries its base (first) tier beside the active tier, so overall achievement can sum base targets', () => {
    const sale = assemble({ targets: [target(1, 'sale', 100), { ...target(1, 'sale', 150), tier: 2 }],
        storeActuals: new Map([[1, { sale: 120, diamond: 0, antique: 0 }]]) })[0].heads.sale;
    assert.equal(sale.base_tier, 1); assert.equal(sale.base_target, 100); assert.equal(sale.base_achievement_pct, 120);
    assert.equal(sale.active_tier, 2); assert.equal(sale.target, 150); assert.equal(sale.achievement_pct, 80);
    const untargeted = assemble({ targets: [] })[0].heads.sale;
    assert.equal(untargeted.base_target, null); assert.equal(untargeted.base_tier, null); assert.equal(untargeted.base_achievement_pct, null);
});

const strict = (lines) => lines.some((item) => item.value == null) ? null : lines.reduce((sum, item) => sum + item.value, 0);
/* Exact decimal helpers standing in for PostgreSQL NUMERIC. */
const scaled = (text, scale) => {
    const trimmed = String(text).trim();
    const [whole, fraction = ''] = trimmed.replace(/^-/, '').split('.');
    const digits = BigInt(`${whole || '0'}${fraction.padEnd(scale, '0').slice(0, scale)}`);
    return trimmed.startsWith('-') ? -digits : digits;
};
const exactText = (lines) => {
    if (lines.some((item) => item.value == null)) return null;
    const paise = lines.reduce((sum, item) => sum + scaled(item.value, 2), 0n);
    const digits = (paise < 0n ? -paise : paise).toString().padStart(3, '0');
    return `${paise < 0n ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
};
/* ROUND(param × sale ÷ 100, 0) with NUMERIC(16,4) param and NUMERIC(…,2) sale: half away from zero. */
const roundRatio = (param, total) => {
    const numerator = scaled(param, 4) * scaled(total, 2);
    const denominator = 10000n * 100n * 100n;
    let quotient = numerator / denominator;
    const remainder = numerator % denominator;
    if (2n * (remainder < 0n ? -remainder : remainder) >= denominator) quotient += numerator < 0n ? -1n : 1n;
    return Number(quotient);
};
/* GROUPING SETS ((), (_branch_id)) over monthly source rows, strict like the SQL. */
const sourceGroups = (members, measures) => {
    const one = (group, all) => ({ branch_id: all ? null : group[0].branch, all_branches: all ? 1 : 0, source_rows: group.length,
        ...Object.fromEntries(Object.entries(measures).map(([alias, column]) => [alias,
            !group.length || group.some((row) => row[column] == null) ? null : group.reduce((sum, row) => sum + row[column], 0)])),
        synced_at: group.length ? new Date(Math.max(...group.map((row) => Date.parse(row.synced_at)))) : null });
    return [one(members, true), ...[...Map.groupBy(members, (row) => row.branch).values()].map((group) => one(group, false))];
};
const dashboardDb = ({ lines = dashboardLines, branches = dashboardRoster, scheme = null, storeTargets = [], salaries = [], failOn = null,
    kitty = [], collections = [], kittyStorage = true, collectionStorage = true } = {}) => {
    const statements = [], events = [];
    const answer = async (sql, values = [], snapshot = false) => {
        statements.push({ sql, values, snapshot });
        if (failOn && failOn.test(sql)) throw new Error('synthetic roster outage');
        assert.match(sql.trim(), /^SELECT/i, 'The dashboard only reads');
        if (/FROM targets\.schemes/.test(sql)) return { rows: scheme ? [scheme] : [] };
        if (/FROM targets\.heads/.test(sql)) return { rows: [] };
        if (/to_regclass/.test(sql)) return { rows: [{ kitty: kittyStorage, collection: collectionStorage }] };
        if (/FROM unnest\(\$1::text\[\], \$2::numeric\[\], \$3::numeric\[\]\)/.test(sql)) {
            assert.match(sql, /ROUND\(ratio\.param \* ratio\.sale_total \/ 100, 0\)/);
            const [keys, params, totals] = values;
            return { rows: keys.map((key, index) => ({ key, target: roundRatio(params[index], totals[index]) })) };
        }
        /* ROSTER. The view applies no filter of its own, so the read filters
           is_active itself. sells is modelled as the view exposes it: a row
           without sells: false is a selling showroom, and a warehouse row
           (sells: false) drops out only when the statement itself filters
           sells = TRUE, so a read that forgets the filter lists the warehouse. */
        if (/SELECT id, code, name, active_since(, sells)?\s+FROM core\.v_active_branches/.test(sql)) {
            assert.match(sql, /is_active = TRUE/, 'ROSTER read filters is_active itself');
            const sellingOnly = /\bsells = TRUE/.test(sql);
            return { rows: branches
                .map((branch) => ({ ...branch, sells: branch.sells !== false }))
                .filter((branch) => !sellingOnly || branch.sells)
                .filter((branch) => values[0] == null || values[0].includes(branch.id)) };
        }
        if (/AS sale_total/.test(sql)) {
            assert.match(sql, /FROM sales\.v_transactions/);
            assert.match(sql, /reporting_branch\.is_active = TRUE/);
            assert.match(sql, /reporting_branch\.sells = TRUE/, 'Sales actuals are read for selling showrooms only');
            assert.match(sql, /reporting_branch\.active_since IS NOT NULL AND sale_date >= reporting_branch\.active_since/);
            assert.match(sql, /CASE WHEN COUNT\(\*\) FILTER \(WHERE finalsalepricewithtax IS NULL\) > 0 THEN NULL ELSE SUM\(finalsalepricewithtax\) END/);
            assert.doesNotMatch(sql, /\)::int = \$\d+::int/, 'Showroom totals on targets are not narrowed to one RSO');
            const [from, to, ids, diamond, antique] = values;
            const opened = lines.filter((item) => {
                const branch = branches.find((candidate) => candidate.id === item.branch);
                return branch?.active_since && item.date >= branch.active_since && item.date >= from && item.date <= to && ids.includes(item.branch);
            });
            return { rows: [...Map.groupBy(opened, (item) => item.branch)].map(([branchId, members]) => {
                const bucket = (slug) => strict(members.filter((item) => (item.cat ?? 'others') === slug));
                const unmapped = members.filter((item) => item.cat == null);
                return { branch_id: branchId, pieces: members.length, sale_total: strict(members), sale_total_exact: exactText(members),
                    diamond: strict(members.filter((item) => item.cat === diamond)), antique: strict(members.filter((item) => item.cat === antique)),
                    category_gold_plain: bucket('gold-plain'), category_diamond: bucket('diamond-jewellery'),
                    category_pjws: bucket('pjws'), category_others: bucket('others'),
                    unclassified_value: strict(unmapped), unclassified_pieces: unmapped.length };
            }) };
        }
        if (/FROM targets\.store_targets/.test(sql)) return { rows: storeTargets };
        if (/FROM targets\.rso_salary/.test(sql)) return { rows: salaries };
        if (/FROM targets\.rso_targets/.test(sql)) return { rows: [] };
        if (/FROM hr\.employees/.test(sql)) return { rows: [] };
        if (/FROM core\.branches/.test(sql)) return { rows: branches.map(({ id, code, name }) => ({ id, code, name })) };
        if (/FROM kitty\.monthly_performance/.test(sql)) {
            if (!/GROUPING SETS/.test(sql)) return { rows: kitty.filter((row) => row.month === values[0])
                .map((row) => ({ rso_key: row.rso_key ?? null, _branch_id: row.branch, v: row.new_value_total })) };
            assert.match(sql, /GROUP BY GROUPING SETS \(\(\), \(_branch_id\)\)/);
            assert.match(sql, /CASE WHEN COUNT\(\*\) FILTER \(WHERE new_value_total IS NULL\) > 0 THEN NULL ELSE SUM\(new_value_total\) END/);
            const rows = sourceGroups(kitty.filter((row) => row.month === values[0] && values[1].includes(row.branch)), {
                gross_new_value: 'new_value_total', new_accounts: 'new_acc_total', pre_matured_value: 'pre_value_total',
                pre_matured_accounts: 'pre_acc_total', net_value: 'net_value_total', net_accounts: 'net_acc_total' });
            if (/unattributed_rows/.test(sql)) rows[0].unattributed_rows = kitty.filter((row) => row.month === values[0] && row.branch == null).length;
            return { rows };
        }
        if (/FROM collections\.daily_performance/.test(sql)) {
            if (!/GROUPING SETS/.test(sql)) return { rows: [] };
            return { rows: sourceGroups(collections.filter((row) => row.month === values[0] && values[1].includes(row.branch)),
                { collection_value: 'collection_value' }) };
        }
        if (/FROM sales\.transactions\b/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected SQL ${sql}`);
    };
    const install = () => {
        const query = pool.query, connect = pool.connect;
        pool.query = (sql, values) => answer(sql, values, false);
        pool.connect = async () => {
            events.push('CONNECT');
            return {
                query: async (sql, values) => {
                    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) { events.push(sql); return { rows: [] }; }
                    return answer(sql, values, true);
                },
                release: () => { events.push('RELEASE'); },
            };
        };
        return () => { pool.query = query; pool.connect = connect; };
    };
    return { statements, events, install };
};

test('getDashboard reads null-strict actuals in one snapshot without a scheme and scopes the complete roster; every read remains read-only', async () => {
    const db = dashboardDb();
    const restore = db.install();
    try {
        const data = await service.getDashboard({ month: '2025-08', user: { role: 'manager', branch_ids: [1, 2, 3, 4, 5] } });
        assert.equal(data.scheme, null);
        assert.deepEqual(data.stores.map((row) => row.branch_code), ['A', 'B', 'C', 'D', 'E']);
        assert.deepEqual(data.stores.map((row) => row.coverage_state), ['data_present', 'missing', 'registered', 'not_open', 'data_present']);
        const [a, b, , d, e] = data.stores;
        assert.equal(a.heads.sale.actual, 50.25); assert.equal(a.heads.diamond.actual, 10); assert.equal(a.heads.antique.actual, 0);
        assert.equal(a.heads.sale.target, null);
        assert.equal(b.heads.sale.actual, null); assert.equal(d.heads.sale.actual, null);
        assert.equal(e.heads.sale.actual, 0); assert.equal(e.heads.antique.actual, 0);
        assert.equal(data.coverage.completeness, 'unverified');
        assert.deepEqual(data.selection, { branchCodes: null, valid: true });
        assert.deepEqual(data.actualWindow, { from: '2025-08-01', to: '2025-08-31', available: true });
        assert.equal(data.metadata.readConsistency, 'repeatable_read_request');
        assert.deepEqual(db.events, ['CONNECT', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'COMMIT', 'RELEASE']);
        const rosterRead = db.statements.find(({ sql }) => /FROM core\.v_active_branches/.test(sql));
        assert.equal(rosterRead.snapshot, true); assert.deepEqual(rosterRead.values, [[1, 2, 3, 4, 5]]);
        const scan = db.statements.find(({ sql }) => /AS sale_total/.test(sql));
        assert.equal(scan.snapshot, true);
        assert.deepEqual(scan.values, ['2025-08-01', '2025-08-31', [1, 2, 3, 4, 5], 'diamond-jewellery', 'pjws']);
        assert.equal(db.statements.some((q) => /targets\.store_targets/.test(q.sql)), false);
    } finally { restore(); }
});

/* DASH-03 acceptance: a NULL amount makes the sale actual "No data", not a partial sum. */
test('an unknown amount makes that showroom sale actual No data instead of a partial sum', async () => {
    const db = dashboardDb({ lines: [...dashboardLines, line(1, '2025-08-07', null)],
        scheme: { id: 9, status: 'draft' }, storeTargets: [{ ...target(1), branch_code: 'A', branch_name: 'Observed' }, { ...target(5), branch_code: 'E', branch_name: 'Zero' }] });
    const restore = db.install();
    try {
        const data = await service.getDashboard({ month: '2025-08', user: admin });
        const [a, , , , e] = data.stores;
        assert.equal(a.heads.sale.actual, null);
        assert.equal(a.heads.sale.target, 100);
        assert.equal(a.heads.sale.achievement_pct, null);
        assert.equal(a.coverage, true, 'Observed lines with an unknown amount are not a missing showroom');
        assert.equal(a.heads.diamond.actual, 10, 'Only the head holding the unknown line is unknown');
        assert.equal(e.heads.sale.actual, 0); assert.equal(e.heads.sale.achievement_pct, 0);
    } finally { restore(); }
});

test('branchCodes limits stores and RSO rows; an unknown or disallowed code gives an invalid selection with no stores', async () => {
    const salaries = [
        { rso_key: 'E:42', rso_name: 'Forty Two', emp_code: '42', salary: '1000', branch_id: 1 },
        { rso_key: 'E:43', rso_name: 'Forty Three', emp_code: '43', salary: '1000', branch_id: 2 },
    ];
    const db = dashboardDb({ scheme: { id: 9, status: 'draft' }, salaries });
    const restore = db.install();
    try {
        const all = await service.getDashboard({ month: '2025-08', user: admin });
        assert.deepEqual(all.rsos.map((row) => row.rso_key).sort(), ['E:42', 'E:43']);
        const narrowed = await service.getDashboard({ month: '2025-08', user: admin, branchCodes: [' a'] });
        assert.deepEqual(narrowed.stores.map((row) => row.branch_code), ['A']);
        assert.deepEqual(narrowed.selection, { branchCodes: ['A'], valid: true });
        assert.deepEqual(narrowed.rsos.map((row) => row.rso_key), ['E:42']);
        assert.equal(narrowed.stores[0].heads.sale.actual, 50.25);

        const scansBefore = db.statements.filter(({ sql }) => /AS sale_total/.test(sql)).length;
        const unknown = await service.getDashboard({ month: '2025-08', user: admin, branchCodes: ['A', 'NOPE'] });
        assert.deepEqual(unknown.selection, { branchCodes: ['A', 'NOPE'], valid: false });
        assert.deepEqual(unknown.stores, []); assert.deepEqual(unknown.rsos, []);
        assert.equal(db.statements.filter(({ sql }) => /AS sale_total/.test(sql)).length, scansBefore, 'No fact scan for an empty selection');
        const disallowed = await service.getDashboard({ month: '2025-08', user: { role: 'manager', branch_ids: [2] }, branchCodes: ['A'] });
        assert.equal(disallowed.selection.valid, false); assert.deepEqual(disallowed.stores, []);

        const count = db.statements.length;
        await assert.rejects(service.getDashboard({ month: '2025-08', user: admin, branchCodes: { code: 'A' } }), (error) => error.status === 400);
        assert.equal(db.statements.length, count, 'A malformed filter is refused before any read');
    } finally { restore(); }
});

test('the dashboard reply is cached per showroom selection, and a YYYY-MM-DD month or malformed filter is refused before any read', async () => {
    const db = dashboardDb();
    const restore = db.install();
    clearCache();
    try {
        const call = async (query) => { const { state, res } = response(); await getDashboardController({ user: admin, query, body: {} }, res); return state; };
        const first = await call({ month: '2025-08', branchCodes: 'b,A' });
        assert.equal(first.status, 200);
        assert.deepEqual(first.body.selection, { branchCodes: ['A', 'B'], valid: true });
        const count = db.statements.length;
        const same = await call({ month: '2025-08', branchCodes: ['A', 'B'] });
        assert.equal(db.statements.length, count, 'An equivalent selection is served from the cache');
        assert.deepEqual(same.body.stores.map((row) => row.branch_code), ['A', 'B']);
        const other = await call({ month: '2025-08', branchCode: 'A' });
        assert.ok(db.statements.length > count, 'Another selection is never served the cached reply');
        assert.deepEqual(other.body.stores.map((row) => row.branch_code), ['A']);
        assert.equal((await call({ month: '2025-08' })).body.stores.length, 5);
        const before = db.statements.length;
        for (const [query, code] of [[{ month: '2025-08-01' }, 'INVALID_MONTH'], [{ month: '2025-08', branchCodes: { code: 'A' } }, undefined]]) {
            const reply = await call(query);
            assert.equal(reply.status, 400);
            assert.equal(reply.body.code, code);
        }
        assert.equal(db.statements.length, before);
    } finally { restore(); clearCache(); }
});

test('the actuals window runs through today while the month is open and is unavailable before it starts', async () => {
    assert.deepEqual(service.dashboardActualWindow('2026-09', '2026-09-14'), { from: '2026-09-01', to: '2026-09-14', available: true });
    assert.deepEqual(service.dashboardActualWindow('2026-08', '2026-09-14'), { from: '2026-08-01', to: '2026-08-31', available: true });
    assert.deepEqual(service.dashboardActualWindow('2024-02', '2026-09-14'), { from: '2024-02-01', to: '2024-02-29', available: true });
    assert.deepEqual(service.dashboardActualWindow('0001-02', '2026-09-14'), { from: '0001-02-01', to: '0001-02-28', available: true });
    assert.deepEqual(service.dashboardActualWindow('9999-12', '9999-12-31'), { from: '9999-12-01', to: '9999-12-31', available: true });
    assert.deepEqual(service.dashboardActualWindow('2026-10', '2026-09-14'), { from: '2026-10-01', to: null, available: false });
    const db = dashboardDb();
    const restore = db.install();
    try {
        const future = await service.getDashboard({ month: '2999-01', user: admin });
        assert.deepEqual(future.actualWindow, { from: '2999-01-01', to: null, available: false });
        assert.ok(future.stores.every((row) => row.heads.sale.actual === null));
        assert.equal(db.statements.some(({ sql }) => /AS sale_total/.test(sql)), false, 'A month that has not started is never scanned');
    } finally { restore(); }
});

test('dashboard source failures fail loudly; payout helpers fail loudly too, stay tolerant only of a missing table, and stay coalesced', async () => {
    const original = pool.query;
    try {
        pool.query = async () => { throw Object.assign(new Error('synthetic source outage'), { code: '08006' }); };
        await assert.rejects(service.kittyAchievement({ month: '2026-09', dashboard: true }), /synthetic source outage/);
        await assert.rejects(service.collectionAchievement({ month: '2026-09', dashboard: true }), /synthetic source outage/);
        /* PREMISE CHANGED (OWNER_DECISIONS batch 19, 24-Sep-2026, "Rok do, 0 mat
           maano", extended to the base incentive): this test used to assert that
           the payout-mode helpers SWALLOW a connection outage and answer empty -
           i.e. pay the kitty / collection heads on 0. The owner reversed that: a
           failed read must stop the incentive. So an outage now rejects, and only
           a missing table (42P01, absent by design) still answers empty. */
        await assert.rejects(service.kittyAchievement({ month: '2026-09' }), /synthetic source outage/);
        await assert.rejects(service.collectionAchievement({ month: '2026-09' }), /synthetic source outage/);
        pool.query = async () => { throw Object.assign(new Error('relation does not exist'), { code: '42P01' }); };
        assert.equal((await service.kittyAchievement({ month: '2026-09' })).byBranch.size, 0);
        assert.equal((await service.collectionAchievement({ month: '2026-09' })).size, 0);
        const payoutSql = [];
        pool.query = async (sql) => {
            if (/FROM targets\.heads/.test(sql)) return { rows: [] };
            payoutSql.push(sql);
            assert.match(sql, /COALESCE\(SUM/);
            assert.doesNotMatch(sql, /core\.v_active_branches/);
            assert.doesNotMatch(sql, /sales\.v_transactions/, 'Incentive and payout inputs keep their whole-month source');
            return { rows: [{ branch_id: 1, sale: 10, diamond: 0, antique: 0 }] };
        };
        const store = await service.storeAchievement({ month: '2026-09', user: admin });
        assert.deepEqual(store.get(1), { branch_id: 1, sale: 10, diamond: 0, antique: 0 });
        assert.match(payoutSql[0], /FROM sales\.transactions st\s+WHERE sale_date >= \$1 AND sale_date < \(\$1::date \+ INTERVAL '1 month'\)/);
        pool.query = async (sql) => {
            if (/FROM targets\.heads/.test(sql)) return { rows: [] };
            assert.match(sql, /COALESCE\(SUM/);
            assert.doesNotMatch(sql, /core\.v_active_branches/);
            return { rows: [] };
        };
        await service.rsoAchievement({ month: '2026-09' });
        await service.collectionAchievement({ month: '2026-09' });
        await service.kittyAchievement({ month: '2026-09' });
    } finally { pool.query = original; }
});

test('Kitty fallback occurs only for missing table, preserves real zero/null, and never hides fallback failure', async () => {
    const original = pool.query;
    try {
        pool.query = async (sql) => {
            assert.doesNotMatch(sql, /COALESCE/);
            if (/FROM kitty\./.test(sql)) throw Object.assign(new Error('not migrated'), { code: '42P01' });
            return { rows: [{ rso_key: 'E:42', _branch_id: 1, v: 0 }, { rso_key: 'E:43', _branch_id: 2, v: null }] };
        };
        const data = await service.kittyAchievement({ month: '2026-09', dashboard: true });
        assert.equal(data.byBranch.get(1), 0);
        assert.equal(data.byBranch.get(2), null);
        assert.equal(data.byBranch.has(3), false);
        pool.query = async () => { throw Object.assign(new Error('missing fallback'), { code: '42P01' }); };
        await assert.rejects(service.kittyAchievement({ month: '2026-09', dashboard: true }), /missing fallback/);
    } finally { pool.query = original; }
});

test('roster read failure cannot produce a successful partial target dashboard', async () => {
    const db = dashboardDb({ failOn: /SELECT id, code, name, active_since(, sells)?\s+FROM core\.v_active_branches/ });
    const restore = db.install();
    try {
        await assert.rejects(service.getDashboard({ month: '2025-08', user: admin }), /synthetic roster outage/);
        assert.deepEqual(db.events, ['CONNECT', 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'ROLLBACK', 'RELEASE']);
        await new Promise((resolve) => setImmediate(resolve));   // let the concurrent target reads settle on the stub
    } finally { restore(); }
});

/* Branch sells flag (2026_09_28_branch_sells.sql). KHO is a warehouse that
   never sells: it has no sales target and no salespeople, so it must not be
   listed as "Target not set", must not add its lines to a showroom actual, and
   an explicit request for it is an invalid selection. The reverse matters as
   much: every selling showroom stays, because a showroom missing from the
   targets page silently understates achievement. Incentive and payout math do
   not read this roster (storeAchievement / rsoAchievement read sales directly). */
test('the targets dashboard drops a warehouse (sells = FALSE) and keeps every selling showroom and its actuals', async () => {
    const warehouse = { id: 6, code: 'KHO', name: 'Warehouse', active_since: '2025-01-01', sells: false };
    const db = dashboardDb({
        branches: [...dashboardRoster, warehouse],
        lines: [...dashboardLines, line(6, '2025-08-12', 5000)],            // a stray warehouse line must not surface
        scheme: { id: 9, status: 'draft' },
        storeTargets: [{ ...target(1), branch_code: 'A', branch_name: 'Observed' },
            { ...target(6), branch_code: 'KHO', branch_name: 'Warehouse' }],     // a legacy saved warehouse target
    });
    const restore = db.install();
    try {
        const data = await service.getDashboard({ month: '2025-08', user: admin });
        assert.deepEqual(data.stores.map((row) => row.branch_code), ['A', 'B', 'C', 'D', 'E'],
            'Every selling showroom is listed, the warehouse is not');
        assert.equal(data.stores.find((row) => row.branch_code === 'A').heads.sale.actual, 50.25);
        assert.equal(data.stores.find((row) => row.branch_code === 'A').heads.sale.target, 100);
        assert.equal(data.stores.reduce((sum, row) => sum + (row.heads.sale.actual ?? 0), 0), 50.25,
            'The selling total is exactly the showrooms’ own lines');
        const scan = db.statements.find(({ sql }) => /AS sale_total/.test(sql));
        assert.deepEqual(scan.values[2], [1, 2, 3, 4, 5], 'Actuals are read for selling showrooms only');

        const asked = await service.getDashboard({ month: '2025-08', user: admin, branchCodes: ['KHO'] });
        assert.deepEqual(asked.selection, { branchCodes: ['KHO'], valid: false });
        assert.deepEqual(asked.stores, []);
    } finally { restore(); }
});

test('the target-setting showroom list reads selling showrooms only', async () => {
    const seen = [];
    const query = pool.query;
    pool.query = async (sql, values) => { seen.push({ sql: String(sql), values }); return { rows: [] }; };
    try {
        await service.listBranches(admin);
        await service.listBranches({ role: 'manager', branch_ids: [1] });
    } finally { pool.query = query; }
    assert.equal(seen.length, 2);
    for (const { sql } of seen) {
        assert.match(sql, /FROM core\.v_active_branches/);
        assert.match(sql, /is_active = TRUE AND sells = TRUE/, 'A warehouse is not offered for a target');
    }
});

/* W3-04 (DASH-01, DASH-04, DASH-05): the store payload and its Kitty summary. */
test('store rows carry four heads, category actuals, a showroom-total scope and strict Kitty and collection figures that never enter sales', async () => {
    const kitty = [
        { month: '2025-08-01', branch: 1, rso_key: 'E:42', new_value_total: 1000, new_acc_total: 4, pre_value_total: 200, pre_acc_total: 1,
            net_value_total: 800, net_acc_total: 3, synced_at: '2025-09-01T04:00:00.000Z' },
        { month: '2025-08-01', branch: 5, rso_key: 'E:43', new_value_total: null, new_acc_total: 1, pre_value_total: 0, pre_acc_total: 0,
            net_value_total: null, net_acc_total: 1, synced_at: '2025-09-02T04:00:00.000Z' },
    ];
    const collections = [{ month: '2025-08-01', branch: 1, collection_value: 500, synced_at: '2025-09-01T05:00:00.000Z' }];
    const lines = [...dashboardLines, line(1, '2025-08-07', 5, null)];
    const load = async (options, user = admin) => {
        const db = dashboardDb(options);
        const restore = db.install();
        try { return { data: await service.getDashboard({ month: '2025-08', user }), db }; } finally { restore(); }
    };
    const { data, db } = await load({ lines, kitty, collections });
    const [a, b, c, , e] = data.stores;
    for (const row of data.stores) {
        assert.deepEqual(Object.keys(row.heads), ['sale', 'diamond', 'antique', 'kitty']);
        assert.equal(row.scope, 'showroom_total');
    }
    assert.deepEqual(data.storeScope, { scope: 'showroom_total', label: 'Showroom total (all RSOs)', viewerSalesScope: 'showroom_sales' });
    assert.deepEqual(a.category_actuals, { gold_plain: 40.25, diamond: 10, pjws: 0, others: 5 });
    assert.deepEqual(a.category_unclassified, { value: 5, pieces: 1, included_in: 'others' });
    assert.equal(a.heads.sale.actual, 55.25);
    assert.deepEqual(e.category_actuals, { gold_plain: 0, diamond: 0, pjws: 0, others: 0 });
    assert.deepEqual(b.category_actuals, { gold_plain: null, diamond: null, pjws: null, others: null }, 'Missing: no figures, not zeros');
    assert.equal(c.category_unclassified, null);

    assert.deepEqual([a.kitty.grossNewValue, a.kitty.newAccounts, a.kitty.preMaturedValue, a.kitty.preMaturedAccounts,
        a.kitty.netValue, a.kitty.netAccounts, a.kitty.collectionValue], [1000, 4, 200, 1, 800, 3, 500]);
    assert.equal(a.kitty.syncedAt, '2025-09-01T04:00:00.000Z'); assert.equal(a.kitty.collectionSyncedAt, '2025-09-01T05:00:00.000Z');
    assert.equal(a.heads.kitty.actual, 1000, 'The Kitty head and the Kitty summary are one number');
    assert.equal(e.kitty.observed, true); assert.equal(e.kitty.grossNewValue, null); assert.equal(e.kitty.newAccounts, 1);
    assert.equal(e.heads.kitty.actual, null); assert.equal(e.heads.kitty.coverage, true);
    assert.equal(b.kitty.observed, false); assert.equal(b.heads.kitty.actual, null);

    const summary = data.kittySummary;
    assert.deepEqual([summary.grossNewValue, summary.newAccounts, summary.preMaturedValue, summary.netValue, summary.netAccounts, summary.collectionValue],
        [null, 5, 200, null, 4, 500]);
    assert.equal(summary.showrooms, 3); assert.equal(summary.observedShowrooms, 2); assert.equal(summary.unattributedRows, 0);
    assert.equal(summary.syncedAt, '2025-09-02T04:00:00.000Z'); assert.equal(data.kittySyncedAt, summary.syncedAt);
    assert.equal(summary.granularity, 'month'); assert.equal(summary.includedInTotalSales, false); assert.equal(summary.headline, 'grossNewValue');
    assert.deepEqual(summary.linkedInvoiceSales, { available: false, reason: 'source_not_configured' });
    assert.equal(summary.sourceFields.grossNewValue, 'NEWVALUE (new_value_total)');
    assert.equal(data.metadata.overallAchievementTier, 'base_tier'); assert.equal(data.metadata.kittyIncludedInTotalSales, false);
    const kittyScan = db.statements.find(({ sql }) => /FROM kitty\.monthly_performance/.test(sql) && /GROUPING SETS/.test(sql));
    assert.equal(kittyScan.snapshot, true, 'The Kitty summary reads the dashboard snapshot');
    assert.deepEqual(kittyScan.values, ['2025-08-01', [1, 2, 5]], 'Only showrooms open in the month count');

    const { data: withoutKitty } = await load({ lines });
    assert.deepEqual(withoutKitty.stores.map((row) => row.heads.sale.actual), data.stores.map((row) => row.heads.sale.actual));
    assert.deepEqual(withoutKitty.stores.map((row) => row.category_actuals), data.stores.map((row) => row.category_actuals));

    const { data: manager } = await load({ lines, kitty, collections }, { role: 'manager', branch_ids: [1, 2, 3, 4, 5] });
    assert.equal(manager.kittySummary.unattributedRows, null, 'Only an all-showroom admin view counts unattributed rows');
    assert.equal(manager.storeScope.viewerSalesScope, 'showroom_sales');

    const { data: legacy, db: legacyDb } = await load({ lines, kitty, collections, kittyStorage: false, collectionStorage: false });
    assert.deepEqual(legacy.kittySummary.status, { kitty: 'storage_not_configured', collection: 'storage_not_configured' });
    assert.equal(legacy.kittySummary.grossNewValue, null);
    assert.equal(legacy.stores[0].heads.kitty.actual, 1000, 'The existing head reader still answers');
    assert.equal(legacyDb.statements.some(({ sql }) => /GROUPING SETS/.test(sql)), false, 'A missing table is never queried inside the snapshot');
});

/* W3-04 (DASH-24): ratio targets in SQL. */
test('a ratio target is ROUND(param × exact sale actual ÷ 100, 0) evaluated in SQL from exact decimal text', async () => {
    const lines = [line(1, '2025-08-05', 12345678.91), line(1, '2025-08-06', 0, 'diamond-jewellery')];
    const saved = (branch, head, tier, method, param) => ({ branch_id: branch, head_slug: head, tier, method, param,
        resolved_value: method === 'absolute' ? param : '0.00', branch_code: branch === 1 ? 'A' : 'B', branch_name: 'Fixture' });
    const storeTargets = [saved(1, 'sale', 1, 'absolute', '20000000.0000'), saved(1, 'diamond', 1, 'ratio_of_total_sale', '12.5000'),
        saved(1, 'diamond', 2, 'ratio_of_total_sale', '15.0000'), saved(2, 'diamond', 1, 'ratio_of_total_sale', '10.0000')];
    const db = dashboardDb({ lines, scheme: { id: 9, status: 'draft' }, storeTargets });
    const restore = db.install();
    try {
        const data = await service.getDashboard({ month: '2025-08', user: admin });
        const [a, b] = data.stores;
        assert.equal(a.heads.sale.actual, 12345678.91);
        assert.equal(a.heads.diamond.base_target, 1543210, '12.5% of 12345678.91 is 1543209.86375');
        assert.equal(a.heads.diamond.tiers.find((tier) => tier.tier === 2).target, 1851852);
        assert.equal(b.heads.diamond.target, null, 'No sale actual: the ratio target is unknown');
        assert.equal(b.heads.diamond.state, 'set');
        const ratio = db.statements.filter(({ sql }) => /FROM unnest/.test(sql));
        assert.equal(ratio.length, 1);
        assert.deepEqual(ratio[0].values, [['1|diamond|1', '1|diamond|2'], ['12.5000', '15.0000'], ['12345678.91', '12345678.91']]);
    } finally { restore(); }
});

/* W3-04 integration note from W2-03: RSO head actuals are null-strict on the dashboard path. */
test('RSO dashboard head actuals are null-strict; incentive and payout inputs keep their coalesced sums', async () => {
    const original = pool.query;
    const seen = [];
    try {
        pool.query = async (sql) => {
            if (/FROM targets\.heads/.test(sql)) return { rows: [] };
            seen.push(sql);
            return { rows: [
                { rsoname: 'Asha-42', sale: null, diamond: 5, antique: 0 },
                { rsoname: 'ASHA-42', sale: 10, diamond: 1, antique: 0 },
                { rsoname: 'Bina-43', sale: 30, diamond: 0, antique: null },
            ] };
        };
        const dashboard = await service.rsoAchievement({ month: '2026-09', dashboard: true });
        assert.deepEqual(dashboard.get('E:42'), { sale: null, diamond: 6, antique: 0 });
        assert.deepEqual(dashboard.get('E:43'), { sale: 30, diamond: 0, antique: null });
        assert.match(seen[0], /CASE WHEN COUNT\(\*\) FILTER \(WHERE finalsalepricewithtax IS NULL\) > 0 THEN NULL ELSE SUM\(finalsalepricewithtax\) END/);
        assert.match(seen[0], /FILTER \(WHERE \(_main_category = \$2\) AND finalsalepricewithtax IS NULL\) > 0 THEN NULL/);
        assert.match(seen[0], /FILTER \(WHERE \(_main_category = \$3\) AND finalsalepricewithtax IS NULL\) > 0 THEN NULL/);
        const payout = await service.rsoAchievement({ month: '2026-09' });
        assert.doesNotMatch(seen[1], /THEN NULL/);
        assert.match(seen[1], /COALESCE\(SUM\(finalsalepricewithtax\) FILTER \(WHERE _main_category = \$2\), 0\)/);
        assert.deepEqual(payout.get('E:42'), { sale: 10, diamond: 6, antique: 0 });
    } finally { pool.query = original; }
});

/* Owner resolution REREVIEW-W1 (1): no orphan manual scoring entries. */
test('a scoring save never keeps a manual value for a parameter the save does not keep, and reports it as unknown_param', async () => {
    const input = service.validateScoringPayload({
        staff_class: 'rso', slabs: [], showroom_off: [],
        params: [{ label: 'Audit', param_key: 'audit', weightage: 10 }, { label: 'New', param_key: '', weightage: 5 }],
        manual: { audit: { 1: 70, 2: '' }, removed: { 1: 50 }, '': { 3: 40 }, custom_1: { 4: 'high' }, ' audit': { 5: 1 } },
    }, 'rso');
    assert.deepEqual(input.params.map(([key]) => key), ['audit', 'custom_2']);
    assert.deepEqual(input.manual, [['audit', 1, 70]]);
    assert.deepEqual(input.skipped, [
        { list: 'manual', param_key: 'removed', branch_id: 1, reason: 'unknown_param' },
        { list: 'manual', param_key: '', branch_id: 3, reason: 'unknown_param' },
        { list: 'manual', param_key: 'custom_1', branch_id: 4, reason: 'unknown_param' },
        { list: 'manual', param_key: ' audit', branch_id: 5, reason: 'unknown_param' },
    ]);

    const query = pool.query, connect = pool.connect;
    const manualRows = [];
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
                if (/INSERT INTO targets\.score_manual/.test(sql)) manualRows.push(values.slice(2));
                return { rows: [] };
            },
            release() {},
        });
        const { state, res } = response();
        await saveScoring({ user: { role: 'admin', id: 1, sub: 1, account_type: 'admin' }, query: {}, body: { month: '2001-11', staff_class: 'rso',
            config: { staff_class: 'rso', params: [{ label: 'Audit', param_key: 'audit', weightage: 10 }], slabs: [], showroom_off: [],
                manual: { audit: { 1: 70 }, '': { 2: 30 }, gone: { 3: 20 } } } } }, res);
        assert.equal(state.status, 200, JSON.stringify(state.body));
        assert.deepEqual(manualRows, [['audit', 1, 70]]);
        assert.deepEqual(state.body.skipped, [
            { list: 'manual', param_key: '', branch_id: 2, reason: 'unknown_param' },
            { list: 'manual', param_key: 'gone', branch_id: 3, reason: 'unknown_param' },
        ]);
    } finally { pool.query = query; pool.connect = connect; }
});

/* Owner resolution REREVIEW-W1 (2) and (3): clear rows and skipped replies. */
const storeSaveDb = () => {
    const writes = [];
    const query = pool.query, connect = pool.connect;
    pool.query = async (sql) => {
        if (/FROM targets\.schemes WHERE period_month/.test(sql)) return { rows: [{ id: 12, status: 'draft' }] };
        if (/INSERT INTO targets\.heads/.test(sql)) return { rows: [] };
        if (/FROM targets\.store_targets st/.test(sql)) return { rows: [] };
        if (/FROM core\.v_active_branches/.test(sql)) {
            assert.match(sql, /is_active = TRUE/);
            return { rows: [{ id: 1, code: 'A', name: 'Observed' }, { id: 2, code: 'B', name: 'Missing' }] };
        }
        throw new Error(`Unexpected store target query ${sql}`);
    };
    pool.connect = async () => ({
        query: async (sql, values = []) => {
            if (/^(DELETE|INSERT|UPDATE)/.test(sql.trim())) writes.push({ sql: sql.trim().split(/\s+/).slice(0, 3).join(' '), values });
            return { rows: [], rowCount: 0 };
        },
        release() {},
    });
    return { writes, restore: () => { pool.query = query; pool.connect = connect; } };
};

test('an explicit clear row replaces that showroom with no targets and is not reported as a missing head', async () => {
    const db = storeSaveDb();
    try {
        const { state, res } = response();
        await saveStore({ user: admin, query: {}, body: { month: '2001-12', rows: [
            { branch_id: 1, clear: true },
            { branch_id: 2, head_slug: 'sale', param: 100 },
            { branch_id: 3 },
            { head_slug: 'sale', param: 5 },
        ] } }, res);
        assert.equal(state.status, 200, JSON.stringify(state.body));
        const deleted = db.writes.filter((write) => write.sql.startsWith('DELETE')).map((write) => write.values[1]);
        assert.deepEqual(deleted, [1, 2, 3]);
        const inserted = db.writes.filter((write) => write.sql.startsWith('INSERT INTO targets.')).map((write) => [write.values[1], write.values[2], write.values[5]]);
        assert.deepEqual(inserted, [[2, 'sale', 100]], 'The cleared showroom keeps no target rows');
        assert.deepEqual(state.body.skipped, [
            { row: 3, branch_id: 3, head_slug: null, reason: 'missing_head' },
            { row: 4, branch_id: null, head_slug: 'sale', reason: 'missing_showroom' },
        ]);
    } finally { db.restore(); }
});

test('a showroom target import reply lists every row it did not save with its sheet row and a plain reason', async () => {
    const db = storeSaveDb();
    try {
        const sheet = XLSX.utils.aoa_to_sheet([
            ['Showroom Code', 'Showroom', 'Head', 'Unit (₹ or %)', 'Value'],
            ['A', 'Observed', 'Sale', '₹', 1000],
            ['ZZ', 'Unknown', 'Sale', '₹', 5],
            ['A', 'Observed', 'Mystery', '₹', 5],
            ['B', 'Missing', 'Sale', '₹', ''],
        ]);
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, 'Showroom Targets');
        const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
        const { state, res } = response();
        await storeImport({ user: admin, query: {}, body: { month: '2001-12' }, file: { buffer } }, res);
        assert.equal(state.status, 200, JSON.stringify(state.body));
        assert.deepEqual(state.body, { imported: 1, skipped: [
            { row: 3, reason: 'unknown_showroom' },
            { row: 4, reason: 'unknown_head' },
            { row: 5, reason: 'blank_value' },
        ] });
        assert.deepEqual(db.writes.filter((write) => write.sql.startsWith('INSERT INTO targets.')).map((write) => [write.values[1], write.values[5]]), [[1, 1000]]);
    } finally { db.restore(); }
});

/* W1-08 integration: targets endpoints accept a month only as exact YYYY-MM. */
test('the targets client sends months as YYYY-MM and showroom codes as the server normalizes them', async () => {
    const calls = [];
    globalThis.__w203TargetsApiClient = {
        get: async (url, options) => { calls.push({ method: 'get', url, options }); return { data: {} }; },
        put: async (url, body) => { calls.push({ method: 'put', url, body }); return { data: {} }; },
        post: async (url, body, options) => { calls.push({ method: 'post', url, body, options }); return { data: {} }; },
    };
    const client = `data:text/javascript;base64,${Buffer.from('export const api = globalThis.__w203TargetsApiClient;').toString('base64')}`;
    const apiSource = await readFile(new URL('../../web/src/api/targets.js', import.meta.url), 'utf8');
    assert.match(apiSource, /from '\.\/client\.js'/, 'The targets API imports its HTTP client from ./client.js');
    const { targetsApi, monthParam } = await import(`data:text/javascript;base64,${Buffer.from(apiSource.replace(`from './client.js'`, `from '${client}'`)).toString('base64')}`);
    try {
        await targetsApi.dashboard('2025-08-14', ['b', ' A', 'a']);
        await targetsApi.dashboard('2025-08');
        await targetsApi.dashboard();
        await targetsApi.saveStore('2025-08-01', []);
        await targetsApi.scoring('2025-08-31', 'rso');
        await targetsApi.copy('2025-07-01', '2025-08');
        await targetsApi.storeImport('2025-08-31', 'file');
        assert.deepEqual(calls.map(({ method, url }) => `${method} ${url}`), [
            'get /targets/dashboard?month=2025-08&branchCodes=A%2CB',
            'get /targets/dashboard?month=2025-08',
            'get /targets/dashboard',
            'put /targets/store',
            'get /targets/scoring?month=2025-08&staff_class=rso',
            'post /targets/copy',
            'post /targets/store/import',
        ]);
        assert.equal(calls[0].options.timeout, 60_000);
        assert.equal(calls[3].body.month, '2025-08');
        assert.deepEqual(calls[5].body, { from_month: '2025-07', to_month: '2025-08' });
        assert.equal(calls[6].body.get('month'), '2025-08');
        for (const month of ['2025-08', '2025-08-01']) assert.match(monthParam(month), /^\d{4}-(0[1-9]|1[0-2])$/);
        assert.equal(monthParam('2025-13'), '2025-13', 'An invalid month reaches the server, whose 400 names it');
        assert.equal(monthParam(''), undefined);
    } finally { delete globalThis.__w203TargetsApiClient; }
});

test('W9-01: the targets client carries a typed change reason on copy, lock, unlock and both clears, and leaves a blank one out', async () => {
    const calls = [];
    globalThis.__w901TargetsApiClient = {
        get: async (url) => { calls.push({ method: 'get', url }); return { data: {} }; },
        put: async (url, body) => { calls.push({ method: 'put', url, body }); return { data: {} }; },
        post: async (url, body) => { calls.push({ method: 'post', url, body }); return { data: {} }; },
    };
    const client = `data:text/javascript;base64,${Buffer.from('export const api = globalThis.__w901TargetsApiClient;').toString('base64')}`;
    const apiSource = await readFile(new URL('../../web/src/api/targets.js', import.meta.url), 'utf8');
    const { targetsApi } = await import(`data:text/javascript;base64,${Buffer.from(apiSource.replace(`from './client.js'`, `from '${client}'`)).toString('base64')}`);
    try {
        await targetsApi.copy('2025-07-01', '2025-08', 'Synthetic copy reason');
        await targetsApi.unlock('2025-08-15', 'Synthetic unlock reason');
        await targetsApi.clearStore('2025-08', 'Synthetic clear reason');
        await targetsApi.clearRso('2025-08', 'Synthetic RSO clear reason');
        await targetsApi.lock('2025-08', 'Synthetic lock reason');
        await targetsApi.lock('2025-08', '');
        await targetsApi.unlock('2025-08', '   ');
        assert.deepEqual(calls.map(({ url, body }) => [url, body]), [
            ['/targets/copy', { from_month: '2025-07', to_month: '2025-08', reason: 'Synthetic copy reason' }],
            ['/targets/unlock', { month: '2025-08', reason: 'Synthetic unlock reason' }],
            ['/targets/store/clear', { month: '2025-08', reason: 'Synthetic clear reason' }],
            ['/targets/rso/clear', { month: '2025-08', reason: 'Synthetic RSO clear reason' }],
            ['/targets/lock', { month: '2025-08', reason: 'Synthetic lock reason' }],
            ['/targets/lock', { month: '2025-08' }],
            ['/targets/unlock', { month: '2025-08' }],
        ], 'a blank reason is left out, so the server answers 422 REASON_REQUIRED where one is required');
    } finally { delete globalThis.__w901TargetsApiClient; }
});
