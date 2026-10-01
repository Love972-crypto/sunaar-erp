/* U154 on real PostgreSQL: the showroom drill, the RSO drill and the showroom
 * grid carry five disjoint category buckets (Gold Plain, Diamond, Antique /
 * PJWS, mapped Others, Unclassified) that add up to the total. The contract
 * test mocks the database; this suite runs the real SQL, so a category scan
 * that forgets unclassifiedColumns() shows up as a null Unclassified bucket
 * and a failed sum (the CLEANUP-R2-G3 review defect).
 *
 * Needs SALES_BUCKETS_TEST_URL: a newly created, empty loopback database named
 * sunaar_sales_buckets_test_<suffix>. It drives the application pool, so under
 * plain `node --test` DB_NAME must name the same database; `npm test` derives
 * it from the URL. See docs/implementation/LOCAL_POSTGRES_VERIFICATION.md. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { branchDetail, rsoDetail, branchTrendGrid } from '../src/services/salesInsights.service.js';
import { categoryGridExportRows } from '../../web/src/pages/sales/salesCategoryModel.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('SALES_BUCKETS_TEST_URL', /^sunaar_sales_buckets_test_[a-z0-9_]+$/, { appPool: pool });
const admin = { role: 'admin' };
const window = { user: admin, from: '2026-09-01', to: '2026-09-30' };
const SLUGS = ['gold-plain', 'diamond-jewellery', 'pjws', 'others', 'unclassified'];
let fixtureOwned = false;

/* category null is a sale with no main category: it belongs to Unclassified. */
const insert = (branch, date, invoice, tag, value, category, nw = 0, dmdwt = 0) => pool.query(`INSERT INTO sales.transactions
    (sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,rsoname,_main_category,cat,nw,dmdwt,totaldiscount)
    VALUES($1,'OLD',$2,$3,1,$4,$5,'Person-42',$6,'Rings',$7,$8,0)`, [date, invoice, tag, value, branch, category, nw, dmdwt]);

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, disposable.database);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core;
        CREATE TABLE IF NOT EXISTS core.branches(id int PRIMARY KEY,code text NOT NULL UNIQUE,name text,is_active boolean NOT NULL,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed`);
    for (const file of ['sales-schema.sql', 'payments-schema.sql', 'payments-views.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT');
    fixtureOwned = true; // requireDisposableUrl proved the database was empty before this fixture.
    await pool.query(`INSERT INTO core.branches VALUES (1,'AA','Observed',TRUE,'2024-01-01'),(2,'BB','No records',TRUE,'2024-01-01')`);
    await insert(1, '2026-09-10', 'INV1', 'a', 30, 'gold-plain', 2.5);
    await insert(1, '2026-09-10', 'INV1', 'b', 50, 'others');
    await insert(1, '2026-09-10', 'INV1', 'c', 100, null, 1.5);
    await insert(1, '2026-08-10', 'INV2', 'd', 40, null, 0.5);
    await insert(1, '2026-08-10', 'INV2', 'e', 200, 'diamond-jewellery', 0, 0.75);
});
after(async () => {
    if (!disposable.enabled) return;
    try { if (fixtureOwned) await pool.query('TRUNCATE sales.transactions,core.branches CASCADE'); }
    finally { await pool.end(); await disposable.close(); }
});

const values = (buckets) => Object.fromEntries(buckets.map((entry) => [entry.slug, entry.value]));
const sum = (buckets) => buckets.reduce((total, entry) => total + entry.value, 0);

test('actual PG showroom and RSO drills: five buckets with a real Unclassified that add up to the total', { skip: disposable.skip }, async () => {
    for (const [label, report] of [['branch', await branchDetail({ ...window, code: 'AA' })],
        ['rso', await rsoDetail({ ...window, name: '42', branchCodes: ['AA'] })]]) {
        assert.deepEqual(report.buckets.map((entry) => entry.slug), SLUGS, label);
        assert.equal(report.totals.value, 180, label);
        assert.deepEqual(values(report.buckets), { 'gold-plain': 30, 'diamond-jewellery': 0, pjws: 0, others: 50, unclassified: 100 }, label);
        assert.equal(sum(report.buckets), report.totals.value, `${label}: the five buckets add up to totals.value`);
        const unclassified = report.buckets.find((entry) => entry.slug === 'unclassified');
        assert.equal(unclassified.pieces, 1, `${label}: Unclassified pieces`);
        assert.equal(unclassified.net_weight_g, 1.5, `${label}: Unclassified weight`);
        assert.equal(unclassified.pct, 55.6, label);
        const others = report.byCategory.find((category) => category.slug === 'others');
        assert.equal(others.value, 150, `${label}: the four-bucket Others still holds Unclassified`);
        assert.deepEqual(others.unclassified, { value: 100, pieces: 1, includedIn: 'others' }, `${label}: disclosure is not null`);
        assert.equal(report.byCategory.find((category) => category.slug === 'gold-plain').net_weight_g, 2.5, `${label}: weights are selected`);
        assert.equal(report.trendTotals.value, 420, label);
        assert.deepEqual(values(report.trendTotals.buckets), { 'gold-plain': 30, 'diamond-jewellery': 200, pjws: 0, others: 50, unclassified: 140 }, label);
        assert.equal(sum(report.trendTotals.buckets), report.trendTotals.value, `${label}: trendTotals buckets add up`);
        const august = report.trend.find((month) => month.month === '2026-08');
        assert.deepEqual(values(august.buckets), { 'gold-plain': 0, 'diamond-jewellery': 200, pjws: 0, others: 0, unclassified: 40 }, label);
        for (const month of report.trend) {
            if (month.coverage) assert.equal(sum(month.buckets), month.value, `${label} ${month.month}: buckets add up`);
            else assert.ok(month.buckets.every((entry) => entry.value === null), `${label} ${month.month}: no records, no figures, never 0`);
        }
    }
    const empty = await branchDetail({ ...window, code: 'BB' });
    assert.ok(empty.buckets.every((entry) => entry.value === null), 'a showroom without records has no bucket figures, never 0');
});

test('actual PG showroom grid: every row and month has a real Unclassified bucket, and the Other export splits it', { skip: disposable.skip }, async () => {
    const other = await branchTrendGrid({ ...window, cat: 'other', branchCodes: ['AA'] });
    const [row] = other.rows;
    assert.deepEqual(values(row.buckets), { 'gold-plain': 0, 'diamond-jewellery': 0, pjws: 0, others: 50, unclassified: 100 });
    const september = row.monthly.find((month) => month.month === '2026-09');
    const august = row.monthly.find((month) => month.month === '2026-08');
    assert.equal(sum(september.buckets), september.value);
    assert.equal(september.buckets.find((entry) => entry.slug === 'unclassified').value, 100);
    assert.deepEqual(values(august.buckets), { 'gold-plain': 0, 'diamond-jewellery': 0, pjws: 0, others: 0, unclassified: 40 });
    for (const month of row.monthly.filter((entry) => entry.coverage)) assert.equal(sum(month.buckets), month.value, month.month);
    /* The real payload through the page's export model: the Unclassified column
       is filled, and mapped Others plus Unclassified equal the context value. */
    const [exported] = categoryGridExportRows(other, { from: window.from, to: window.to, branchCodes: ['AA'] }, 'other');
    assert.equal(exported.value, 190);
    assert.equal(exported.othersMappedValue, 50);
    assert.equal(exported.unclassifiedValue, 140, 'the Unclassified export column is never blank for observed months');
    assert.equal(exported.othersMappedValue + exported.unclassifiedValue, exported.value);
    const all = await branchTrendGrid({ ...window, branchCodes: ['AA'] });
    for (const month of all.rows[0].monthly.filter((entry) => entry.coverage)) {
        assert.equal(sum(month.buckets), month.value, `all categories ${month.month}`);
        assert.notEqual(month.buckets.find((entry) => entry.slug === 'unclassified').value, null, `all categories ${month.month}: Unclassified is read`);
    }
});
