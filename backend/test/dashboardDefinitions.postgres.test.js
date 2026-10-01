/* W8-06 dashboard definitions on real PostgreSQL (DASH-04/05/06/12/16/17/19).
 *
 * Runs only against a freshly created, empty loopback database named
 * sunaar_dashboard_definitions_test_*, given as DASHBOARD_DEFINITIONS_TEST_URL,
 * with DB_* pointing at the same database (requireDisposableUrl). It loads the
 * real sales, payments and CRM schema files and checks the SQL behind:
 *   - five disjoint category buckets with Unclassified on its own (pulse, day,
 *     showroom rows, head actuals, export), the four-bucket disclosure unchanged
 *   - pulse.ftd (OQ-01): the selected-period contract for one IST date
 *   - the comparison rule end to end: an elapsed complete month against the
 *     whole previous month; month to date, and a month still trading today,
 *     against the same elapsed days
 *   - founder flows (OQ-13, batch 6; moved to their own read by OB-21): old
 *     gold from the payments GEP mode, customer ID conversion, admin and above
 *     only, a closed showroom excluded, and one figure's failed read isolated
 *     from the trend and from the other figure
 * The database is never created, reused or dropped here; the caller creates it
 * empty and drops it afterwards. */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import * as insights from '../src/services/salesInsights.service.js';
import { reportingSelection } from '../src/services/reportingScope.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('DASHBOARD_DEFINITIONS_TEST_URL', /^sunaar_dashboard_definitions_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin' };
const superAdmin = { role: 'super_admin' };
const manager = { role: 'manager', branch_ids: [1, 2] };
const rso = { role: 'user', emp_code: '42', branch_ids: [1] };

const sale = (branch, date, invoice, tag, qty, value, category, extra = {}) => pool.query(
    `INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,rsoname,_main_category,cat,nw,dmdwt,totaldiscount)
     VALUES($1,'SRC',$2,$3,$4,$5,$6,$7,$8,'Rings',$9,$10,0)`,
    [date, invoice, tag, qty, value, branch, extra.rso ?? 'Person-42', category, extra.nw ?? 1, extra.dmdwt ?? 0]);
const payment = (branch, date, doc, invoice, customer, amount, gep) => pool.query(
    `INSERT INTO payments.collections(invoice_date,code,invoice_no,doc_id,customer_id,invoice_amt,gep,_branch_id)
     VALUES($1,'SRC',$2,$3,$4,$5,$6,$7)`, [date, invoice, doc, customer, amount, gep, branch]);
const customer = (branch, id, created, kitty = false) => pool.query(
    `INSERT INTO crm.customers(branch_id,cust_id,created_date,kitty,name) VALUES($1,$2,$3,$4,'Synthetic')`, [branch, id, created, kitty]);

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, disposable.database);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core;
        CREATE TABLE IF NOT EXISTS core.branches(id int PRIMARY KEY,code text NOT NULL UNIQUE,name text,is_active boolean NOT NULL,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE`);
    for (const file of ['sales-schema.sql', 'payments-schema.sql', 'payments-views.sql', 'crm-schema.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS payments.collections_fixture PARTITION OF payments.collections DEFAULT').catch(() => {});
    await pool.query(`INSERT INTO core.branches VALUES
        (1,'AA','Showroom A',TRUE,'2024-01-01'),(2,'BB','Showroom B',TRUE,'2024-01-01'),(3,'CC','Closed',FALSE,'2024-01-01')`);
    /* September 2026 at AA: gold 1000 (nw 10), diamond 400 (ct 2), pjws 200, mapped others 50, unmapped 100 (nw 3) and 25. */
    await sale(1, '2026-09-10', 'INV1', 'a', 1, 1000, 'gold-plain', { nw: 10 });
    await sale(1, '2026-09-10', 'INV1', 'b', 1, 400, 'diamond-jewellery', { nw: 0, dmdwt: 2 });
    await sale(1, '2026-09-11', 'INV2', 'c', 1, 200, 'pjws');
    await sale(1, '2026-09-11', 'INV2', 'd', 1, 50, 'others');
    await sale(1, '2026-09-12', 'INV3', 'e', 1, 100, null, { nw: 3 });
    await sale(1, '2026-09-17', 'INV4', 'f', 1, 25, null, { nw: 1 });
    /* The same dates a month and a year earlier, and August for the month-to-date comparison. */
    await sale(1, '2026-08-17', 'OLD1', 'g', 1, 80, 'gold-plain');
    await sale(1, '2025-09-17', 'OLD2', 'h', 1, 40, 'gold-plain');
    await sale(1, '2026-08-31', 'OLD3', 'i', 1, 300, 'gold-plain');
    await sale(1, '2026-08-05', 'OLD4', 'j', 1, 700, 'gold-plain');
    /* June against May (complete-month rule): 31-May belongs to the whole of May. */
    await sale(1, '2026-06-15', 'JUN1', 'm', 1, 500, 'gold-plain');
    await sale(1, '2026-05-10', 'MAY1', 'n', 1, 600, 'gold-plain');
    await sale(1, '2026-05-31', 'MAY2', 'o', 1, 400, 'gold-plain');
    await sale(2, '2026-09-17', 'BB1', 'k', 1, 60, 'gold-plain', { rso: 'Other-77' });
    await sale(3, '2026-09-17', 'CLOSED', 'l', 1, 9999, null);
    /* Payments: GEP (old gold) 5000 on one AA document, none on another; BB has no GEP; the closed showroom's is excluded. */
    await payment(1, '2026-09-10', 'D1', 'INV1', 'C1', 1400, 5000);
    await payment(1, '2026-09-11', 'D2', 'INV2', 'C2', 250, null);
    await payment(2, '2026-09-17', 'D3', 'BB1', 'C9', 60, null);
    await payment(3, '2026-09-17', 'D4', 'CLOSED', 'C8', 1, 777);
    /* CRM: three AA customer IDs in September — C1 bought (linked bill), C3 is a Kitty member, C4 neither. */
    await customer(1, 'C1', '2026-09-05');
    await customer(1, 'C3', '2026-09-06', true);
    await customer(1, 'C4', '2026-09-07');
    await customer(2, 'C9', '2026-08-01');
    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_net');
});
after(async () => { await pool.end(); await disposable.close(); });

const bucket = (buckets, slug) => buckets.find((row) => row.slug === slug);

test('PG: the five buckets are disjoint, reconcile to the total and keep the four-bucket disclosure', { skip }, async () => {
    const pulse = await insights.pulseInsights({ user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] });
    const { totals, buckets, byCategory } = pulse.thisMtd;
    assert.equal(totals.value, 1775);
    assert.deepEqual(buckets.map((row) => row.slug), ['gold-plain', 'diamond-jewellery', 'pjws', 'others', 'unclassified']);
    assert.equal(bucket(buckets, 'others').value, 50, 'Others holds mapped Others only');
    assert.equal(bucket(buckets, 'unclassified').value, 125, 'Unclassified is its own bucket');
    assert.equal(bucket(buckets, 'unclassified').pieces, 2);
    assert.equal(bucket(buckets, 'unclassified').label, 'Unclassified');
    assert.equal(bucket(buckets, 'unclassified').net_weight_g, 4);
    assert.equal(bucket(buckets, 'others').net_weight_g, 1);
    assert.equal(bucket(buckets, 'diamond-jewellery').dmd_carat, 2);
    assert.equal(buckets.reduce((sum, row) => sum + row.value, 0), totals.value, 'The five buckets add up to the total');
    assert.equal(bucket(buckets, 'unclassified').pct, 7);
    /* The four-bucket split is unchanged: Others still includes Unclassified, disclosed. */
    assert.equal(byCategory.find((row) => row.slug === 'others').value, 175);
    assert.deepEqual(byCategory.find((row) => row.slug === 'others').unclassified, { value: 125, pieces: 2, includedIn: 'others' });
    const day = await insights.daySnapshot({ user: admin, date: '2026-09-12', branchCodes: ['AA'] });
    assert.equal(bucket(day.buckets, 'unclassified').value, 100);
    assert.equal(bucket(day.buckets, 'others').value, 0, 'Observed day without mapped Others: a real 0');
    const empty = await insights.daySnapshot({ user: admin, date: '2026-09-13', branchCodes: ['AA'] });
    assert.ok(empty.buckets.every((row) => row.value === null && row.pct === null), 'No records: no bucket figures, never 0');
});

test('PG: showroom rows, head actuals and the export carry the same five buckets', { skip }, async () => {
    const rows = await insights.showroomsByRange({ user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] });
    const aa = rows.rows[0];
    assert.equal(bucket(aa.buckets, 'others').value, 50);
    assert.equal(bucket(aa.buckets, 'unclassified').value, 125);
    assert.equal(bucket(aa.buckets, 'unclassified').pieces, 2);
    assert.equal(aa.by_category.find((row) => row.slug === 'others').value, 175, 'Four-bucket rows unchanged');
    const selection = await reportingSelection(admin, null, ['AA']);
    const heads = await insights.branchHeadActuals({ user: admin, from: '2026-09-01', to: '2026-09-17', selection, client: pool, withBuckets: true });
    assert.deepEqual(heads.get(1).buckets, { gold_plain: 1000, diamond: 400, pjws: 200, others: 50, unclassified: 125 });
    const plain = await insights.branchHeadActuals({ user: admin, from: '2026-09-01', to: '2026-09-17', selection, client: pool });
    assert.equal('buckets' in plain.get(1), false, 'Other callers keep the four-bucket shape');
    const book = XLSX.read((await insights.showroomsByRangeExportXlsx({ user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] })).buffer, { type: 'buffer' });
    const overall = XLSX.utils.sheet_to_json(book.Sheets.Overall, { defval: null })[0];
    assert.equal(overall['Others ₹'], 50); assert.equal(overall['Unclassified ₹'], 125);
    assert.equal(['Gold ₹', 'Diamond ₹', 'Antique / PJWS ₹', 'Others ₹', 'Unclassified ₹'].reduce((sum, key) => sum + overall[key], 0), overall['Total ₹']);
    const headline = XLSX.utils.sheet_to_json(book.Sheets.Headline, { defval: null });
    assert.equal(headline.find((row) => row.Measure === 'Unclassified ₹').Value, 125);
    assert.equal(headline.find((row) => row.Measure === 'Others ₹').Value, 50);
    assert.equal(headline.some((row) => row.Measure === 'Others: unclassified ₹'), false);
    const byCat = XLSX.utils.sheet_to_json(book.Sheets['By Category'], { defval: null });
    assert.deepEqual(byCat.map((row) => row.Category), ['Gold', 'Diamond', 'Antique / PJWS', 'Others', 'Unclassified']);
    const summary = new Map(XLSX.utils.sheet_to_json(book.Sheets.Summary, { header: 1 }).slice(1));
    assert.match(summary.get('Others'), /unmapped category records/);
});

test('PG: FTD is one day with the selected-period contract, compared with the same date last month and last year', { skip }, async () => {
    const report = await insights.pulseInsights({ user: admin, asOf: '2026-09-17', from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] });
    const { ftd } = report;
    assert.equal(ftd.date, '2026-09-17');
    assert.deepEqual(ftd.thisMtd.window, { from: '2026-09-17', to: '2026-09-17' });
    assert.equal(ftd.thisMtd.totals.value, 25);
    assert.equal(bucket(ftd.thisMtd.buckets, 'unclassified').value, 25);
    assert.deepEqual(ftd.comparable.mom.window, { from: '2026-08-17', to: '2026-08-17', available: true, reason: null, elapsedDays: 1, comparisonDays: 1 });
    assert.equal(ftd.comparable.mom.lmMtd.value, 80);
    assert.equal(ftd.comparable.mom.growth.value, -68.8);
    assert.equal(ftd.comparable.yoy.window.from, '2025-09-17');
    assert.equal(ftd.comparable.yoy.lyMtd.value, 40);
    assert.equal(ftd.comparable.yoy.growth.value, -37.5);
    assert.ok(Object.hasOwn(ftd, 'freshness') && Object.hasOwn(ftd, 'growth') && Object.hasOwn(ftd, 'lmMtd') && Object.hasOwn(ftd, 'lyMtd'));
    assert.match(report.metadata.ftd, /one_ist_business_date/);
    /* The selected range is the FTD date: one read, the same report. */
    const same = await insights.pulseInsights({ user: admin, asOf: '2026-09-17', from: '2026-09-17', to: '2026-09-17', branchCodes: ['AA'] });
    assert.equal(same.ftd.thisMtd, same.thisMtd);
    assert.equal(same.ftd.thisMtd.totals.value, ftd.thisMtd.totals.value);
    /* Without asOf there is no FTD; a bad asOf is a 400 before any read. */
    assert.equal((await insights.pulseInsights({ user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] })).ftd, null);
    await assert.rejects(insights.pulseInsights({ user: admin, asOf: '2026-02-30', branchCodes: ['AA'] }), (error) => error.status === 400);
    /* The RSO's FTD is their own lines; another RSO's sale is never in it. */
    const own = await insights.pulseInsights({ user: rso, asOf: '2026-09-17', from: '2026-09-17', to: '2026-09-17' });
    assert.equal(own.ftd.thisMtd.totals.value, 25, 'BB and other RSOs excluded');
});

/* The same-day clamp the server applies to a partial period (both bounds one month back). */
const clampBack = (value) => {
    const [year, month, day] = value.split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 2, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return `${first.toISOString().slice(0, 8)}${String(Math.min(day, last)).padStart(2, '0')}`;
};

test('PG: an elapsed month compares with the whole previous month; month to date and a month still trading, with the same days', { skip }, async () => {
    const june = await insights.pulseInsights({ user: admin, from: '2026-06-01', to: '2026-06-30', branchCodes: ['AA'] });
    assert.deepEqual(june.comparable.mom.window, { from: '2026-05-01', to: '2026-05-31', available: true, reason: null, elapsedDays: 30, comparisonDays: 31 });
    assert.equal(june.comparable.mom.lmMtd.value, 1000, '31-May counts: the whole of May');
    assert.match(june.metadata.comparisonRule, /^elapsed_complete_months_vs_complete_months;/);
    const aug = await insights.pulseInsights({ user: admin, from: '2026-08-01', to: '2026-08-31', branchCodes: ['AA'] });
    assert.deepEqual(aug.comparable.mom.window, { from: '2026-07-01', to: '2026-07-31', available: true, reason: null, elapsedDays: 31, comparisonDays: 31 });
    const partial = await insights.pulseInsights({ user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] });
    assert.deepEqual(partial.comparable.mom.window, { from: '2026-08-01', to: '2026-08-17', available: true, reason: null, elapsedDays: 17, comparisonDays: 17 });
    assert.equal(partial.comparable.mom.lmMtd.value, 780, '31-Aug excluded from a partial comparison');
    /* The current IST month to its last day is still trading today (the default
       filter on 30-Sep is 01–30 Sep): the same days, day clamped, never the
       whole previous month. */
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const first = `${today.slice(0, 7)}-01`;
    const end = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const current = await insights.pulseInsights({ user: admin, from: first, to: end, branchCodes: ['AA'] });
    assert.equal(current.comparable.mom.window.from, clampBack(first));
    assert.equal(current.comparable.mom.window.to, clampBack(end), `${first}..${end} on ${today} keeps the same-day clamp`);
});

test('PG: founder flows read old gold from the GEP mode and customer ID conversion, admin and above only', { skip }, async () => {
    /* OWNER DECISION 20-Sep-2026 (batch 10, OB-21): the founder figures moved
       OUT of the 13-month trend grid into their own read, so a slow or failed
       founder read never holds the trend. Every rule below is unchanged; it is
       asserted against the call that now produces it. */
    const grid = await insights.branchTrendGrid({ user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] });
    assert.equal(grid.founderFlows, undefined, 'the trend grid no longer carries the founder flows');
    const flows = await insights.founderInsights({ user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] });
    assert.deepEqual(flows.range, { from: '2026-09-01', to: '2026-09-17' });
    assert.equal(flows.metadata.endpoint, 'sales_founder_insights');
    assert.equal(flows.available, true);
    assert.equal(flows.oldGoldReceived.status, 'ok');
    assert.equal(flows.oldGoldReceived.value, 5000);
    assert.equal(flows.oldGoldReceived.documents, 1);
    assert.equal(flows.oldGoldReceived.paymentDocuments, 2);
    assert.equal(flows.oldGoldReceived.observedShowrooms, 1);
    assert.equal(flows.oldGoldReceived.includedInTotalSales, false);
    assert.equal(grid.monthlyTotals.find((row) => row.month === '2026-09').value, 1775, 'Old gold is never added to sales');
    assert.equal(flows.customerIdConversion.status, 'ok');
    assert.equal(flows.customerIdConversion.registered, 3);
    assert.equal(flows.customerIdConversion.converted, 2, 'A linked bill or a Kitty member');
    assert.equal(flows.customerIdConversion.billConverted, 1);
    assert.equal(flows.customerIdConversion.kittyOnly, 1);
    assert.equal(flows.customerIdConversion.conversionPct, 66.7);
    /* All showrooms: the closed showroom's GEP is not in any roster total. */
    const all = await insights.founderInsights({ user: superAdmin, from: '2026-09-01', to: '2026-09-17' });
    assert.equal(all.oldGoldReceived.value, 5000);
    assert.equal(all.oldGoldReceived.paymentDocuments, 3);
    /* A selection with payments but no GEP is a real 0; none in a window is unknown. */
    const bb = await insights.founderInsights({ user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['BB'] });
    assert.equal(bb.oldGoldReceived.value, 0);
    assert.equal(bb.customerIdConversion.registered, 0);
    assert.equal(bb.customerIdConversion.conversionPct, null, 'No registered ID: not available, never 0%');
    const none = await insights.founderInsights({ user: admin, from: '2026-07-01', to: '2026-07-31', branchCodes: ['AA'] });
    assert.equal(none.oldGoldReceived.value, null);
    /* Below admin: no founder flows at all. The route is admin-only too, so
       this is the service's own second guard. */
    const denied = await insights.founderInsights({ user: manager, from: '2026-09-01', to: '2026-09-17' });
    assert.equal(denied.available, false);
    assert.equal(denied.reason, 'role_not_permitted');
    /* A category grid used to carry `founderFlows: null`; no grid carries them
       at all now, whatever the category. */
    const category = await insights.branchTrendGrid({ user: admin, from: '2026-09-01', to: '2026-09-17', cat: 'gold-plain' });
    assert.equal(category.founderFlows, undefined);
});

/* OQ-18: dashboard sections load independently. A founder-flow read that
   fails rolls back to its own savepoint: that figure reads status 'error';
   the 13-month trend on the same snapshot, and the other figure, still load. */
test('PG: one founder figure failing leaves the trend and the other figure intact', { skip }, async () => {
    /* OB-21: the trend and the founder figures are now two reads, so "the trend
       still loads" is proved by reading it WHILE the founder source is broken,
       which is a stronger form of the same guarantee. Inside the founder read
       each figure still fails on its own savepoint. */
    const args = { user: admin, from: '2026-09-01', to: '2026-09-17', branchCodes: ['AA'] };
    await pool.query('ALTER TABLE payments.collections RENAME COLUMN gep TO gep_fixture_hidden');
    try {
        const flows = await insights.founderInsights(args);
        assert.equal(flows.oldGoldReceived.status, 'error');
        assert.equal(flows.oldGoldReceived.value, null, 'A failed read is never ₹0');
        assert.equal(flows.customerIdConversion.status, 'ok');
        assert.equal(flows.customerIdConversion.converted, 2);
        const grid = await insights.branchTrendGrid(args);
        assert.equal(grid.monthlyTotals.find((row) => row.month === '2026-09').value, 1775, 'The trend still loads');
    } finally {
        await pool.query('ALTER TABLE payments.collections RENAME COLUMN gep_fixture_hidden TO gep');
    }
    await pool.query('ALTER MATERIALIZED VIEW payments.v_bill_net RENAME COLUMN linked_unique_customer_id TO linked_fixture_hidden');
    try {
        const flows = await insights.founderInsights(args);
        assert.equal(flows.customerIdConversion.status, 'error');
        assert.equal(flows.customerIdConversion.conversionPct, null);
        assert.equal(flows.oldGoldReceived.status, 'ok');
        assert.equal(flows.oldGoldReceived.value, 5000);
        const grid = await insights.branchTrendGrid(args);
        assert.equal(grid.monthlyTotals.find((row) => row.month === '2026-09').value, 1775, 'The trend still loads');
        assert.equal(grid.grandTotal.value, 40 + 1000 + 500 + 1080 + 1775, 'Thirteen months to 17-Sep at AA');
    } finally {
        await pool.query('ALTER MATERIALIZED VIEW payments.v_bill_net RENAME COLUMN linked_fixture_hidden TO linked_unique_customer_id');
    }
    const restored = await insights.founderInsights(args);
    assert.equal(restored.oldGoldReceived.status, 'ok');
    assert.equal(restored.customerIdConversion.status, 'ok');
});
