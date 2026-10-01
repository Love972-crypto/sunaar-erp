/* OB-15 — the Showroom detail page's BILLS section on real PostgreSQL.
 *
 * Owner decision, 20-Sep-2026 (OWNER_DECISIONS_2026-09-14.md, tenth batch):
 * "Add a bills section to the existing Showroom detail page (server-side
 * filters, fixed 15 rows, export = view), then wire the dashboard link to it."
 *
 * Runs only against a freshly created, EMPTY loopback database named
 * sunaar_showroom_bills_test_*, given as SHOWROOM_BILLS_TEST_URL, with DB_*
 * pointing at the same database (requireDisposableUrl). The database is never
 * created, reused or dropped here: the caller creates it empty and drops it.
 *
 * What is pinned:
 *   - ONE ROW PER BILL, never per source line. A bill with two lines is one
 *     row carrying the whole bill's value, lines, weights and category count.
 *   - OQ-14: only real sale bills count. A source row with a blank invoice
 *     number is not a bill and is in no total here.
 *   - Fixed PAGINATION_PAGE_SIZE rows; the caller cannot widen the page. The
 *     page size is an owner setting (was 15, currently the shared constant),
 *     so every count below is derived from the constant, never a literal.
 *   - The filters and the sort are the SERVER's: `q` matches a bill when any
 *     of its lines matches, `bucket` keeps bills that CONTAIN that reporting
 *     bucket, and both keep the WHOLE bill's amount - a filtered list never
 *     shows part of a bill as if it were the bill.
 *   - Missing data is never zero: a bill with one unknown source amount reads
 *     null, and a matched total that contains it reads null too.
 *   - Scope: the route's showroom is resolved against the authorized ACTIVE
 *     roster, so a showroom outside the viewer's access and a closed showroom
 *     both return nothing rather than another showroom's bills.
 *   - The export read (`all: true`) is the same call without the page window,
 *     which is why export rights equal view rights.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import * as insights from '../src/services/salesInsights.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('SHOWROOM_BILLS_TEST_URL', /^sunaar_showroom_bills_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const admin = { role: 'admin' };
/* A showroom manager who may see AA only. */
const manager = { role: 'manager', branch_ids: [1] };

const WINDOW = { from: '2026-09-01', to: '2026-09-30' };

const line = (branch, date, invoice, tag, value, category, extra = {}) => pool.query(
    `INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,rsoname,vendorname,_main_category,cat,nw,dmdwt,totaldiscount)
     VALUES($1,'SRC',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [date, invoice, tag, extra.qty ?? 1, value, branch, extra.rso ?? 'Person-42', extra.vendor ?? 'Vendor A',
        category, extra.cat ?? 'Rings', extra.nw ?? 1, extra.dmdwt ?? 0, extra.discount ?? 0]);

const codesOf = (report) => report.rows.map((row) => row.invno);

/* One more filler than a page, so the six named bills and the fillers always
   need exactly a second page of seven, whatever the shared page size is. */
const FILLERS = PAGINATION_PAGE_SIZE + 1;
const BILLS = 6 + FILLERS;

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, disposable.database);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core;
        CREATE TABLE IF NOT EXISTS core.branches(id int PRIMARY KEY,code text NOT NULL UNIQUE,name text,is_active boolean NOT NULL,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE`);
    for (const file of ['sales-schema.sql', 'payments-schema.sql', 'payments-views.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT');
    await pool.query(`INSERT INTO core.branches VALUES
        (1,'AA','Showroom A',TRUE,'2024-01-01'),(2,'BB','Showroom B',TRUE,'2024-01-01'),(3,'CC','Closed showroom',FALSE,'2024-01-01')`);

    /* INV1 is TWO lines in TWO categories: one bill of 1400, 11 g and 2 ct. */
    await line(1, '2026-09-10', 'INV1', 'a', 1000, 'gold-plain', { nw: 10, discount: 15 });
    await line(1, '2026-09-10', 'INV1', 'b', 400, 'diamond-jewellery', { nw: 1, dmdwt: 2, discount: 5 });
    /* INV2 is one Antique / PJWS line sold by another RSO, from another vendor. */
    await line(1, '2026-09-11', 'INV2', 'c', 200, 'pjws', { rso: 'Person-77', vendor: 'Vendor Zed' });
    /* INV3 is the MAPPED others bucket; INV4 has no main category at all. */
    await line(1, '2026-09-12', 'INV3', 'd', 50, 'others');
    await line(1, '2026-09-12', 'INV4', 'e', 100, null);
    /* INV5 has one line whose amount is unknown: the bill's value is unknown,
       never a partial sum and never 0. */
    await line(1, '2026-09-13', 'INV5', 'f', 700, 'gold-plain');
    await line(1, '2026-09-13', 'INV5', 'g', null, 'gold-plain');
    /* INV6 carries a return line, so the bill nets down; it is still one bill. */
    await line(1, '2026-09-14', 'INV6', 'h', 900, 'gold-plain');
    await line(1, '2026-09-14', 'INV6', 'h', -400, 'gold-plain', { qty: -1 });
    /* A source row with a BLANK invoice number is not a bill (OQ-14). */
    await line(1, '2026-09-15', '', 'z', 9999, 'gold-plain');
    /* PAGINATION_PAGE_SIZE + 1 filler bills, so the fixed page needs a second page. */
    for (let index = 0; index < FILLERS; index += 1) {
        await line(1, '2026-09-20', `F${String(index).padStart(2, '0')}`, `f${index}`, 10 + index, 'gold-plain');
    }
    /* Another showroom, and a closed one, neither of which may leak in. */
    await line(2, '2026-09-10', 'BB1', 'i', 555, 'gold-plain');
    await line(3, '2026-09-10', 'CLOSED1', 'j', 8888, 'gold-plain');
    /* Outside the window: never counted. */
    await line(1, '2026-08-31', 'OLD1', 'k', 12345, 'gold-plain');
    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
});
after(async () => { await pool.end(); await disposable.close(); });

test('PG: one row per BILL, carrying the whole bill, and a blank invoice is no bill (OQ-14)', { skip }, async () => {
    const report = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'bill_asc', page: 1 });
    assert.equal(report.code, 'AA');
    assert.equal(report.name, 'Showroom A');
    /* 6 named bills + the fillers; the blank-invoice row and the 31-Aug bill are
       not in it, and neither is another showroom's. */
    assert.equal(report.total, BILLS, 'six named bills and the fillers, nothing else');
    assert.equal(report.matchedTotals.bills, BILLS);
    assert.equal(codesOf(report).includes(''), false, 'a blank invoice number is not a bill');

    const all = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'bill_asc', all: true });
    const byInvoice = new Map(all.rows.map((row) => [row.invno, row]));
    const first = byInvoice.get('INV1');
    assert.equal(first.lines, 2, 'two source lines are ONE bill row');
    assert.equal(first.value, 1400, 'and the row carries the whole bill');
    assert.equal(first.categories, 2);
    assert.equal(first.discount, 20);
    assert.equal(first.netWeight, 11);
    assert.equal(first.dmdCarat, 2);
    assert.equal(first.saleDate, '2026-09-10');
    assert.equal(first.rsoName, 'Person-42');
    assert.equal(first.rsoEmpCode, 42);
    assert.equal(first.vendors, 1);
    /* A returned line stays inside its own bill and nets it down. */
    const returned = byInvoice.get('INV6');
    assert.equal(returned.lines, 2);
    assert.equal(returned.returnLines, 1);
    assert.equal(returned.value, 500, '900 sold less 400 returned, in one bill');
    assert.equal(all.rows.length, BILLS, 'the export read returns every matching bill in one call');
    assert.equal(all.truncated, false);
});

test('PG: the page is the canonical fixed PAGINATION_PAGE_SIZE and the caller cannot widen it', { skip }, async () => {
    const page1 = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'bill_asc', page: 1 });
    assert.equal(page1.perPage, PAGINATION_PAGE_SIZE);
    assert.equal(page1.rows.length, PAGINATION_PAGE_SIZE);
    assert.equal(page1.pages, 2);
    const page2 = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'bill_asc', page: 2 });
    assert.equal(page2.page, 2);
    assert.equal(page2.rows.length, 7, 'the remaining bills');
    /* No page overlaps another: every bill, distinct, across the two pages. */
    assert.equal(new Set([...codesOf(page1), ...codesOf(page2)]).size, BILLS);
    /* A page past the end clamps to the last page rather than returning nothing. */
    const beyond = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, page: 99 });
    assert.equal(beyond.page, 2);
});

test('PG: the sort is the server\'s, and it orders BILLS', { skip }, async () => {
    const high = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'value_desc', page: 1 });
    assert.equal(high.sortBy, 'value_desc');
    assert.equal(high.rows[0].invno, 'INV1', '1400 is the largest known bill');
    assert.equal(high.rows[1].invno, 'INV6', 'then the netted 500');
    /* An unknown amount sorts last, never as if it were the smallest figure. */
    assert.equal(high.rows.at(-1).value !== null || high.rows.at(-1).invno === 'INV5', true);
    const low = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'value_asc', page: 1 });
    assert.equal(low.rows[0].invno, 'F00', '10 is the smallest known bill');
    const oldest = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'date_asc', page: 1 });
    assert.equal(oldest.rows[0].saleDate, '2026-09-10');
    const newest = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'date_desc', page: 1 });
    assert.equal(newest.rows[0].saleDate, '2026-09-20');
    /* An unknown sort key is not honoured silently: it falls back to the default. */
    const bogus = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, sortBy: 'drop table' });
    assert.equal(bogus.sortBy, 'date_desc');
});

test('PG: the search matches a bill through ANY of its lines and keeps the whole bill', { skip }, async () => {
    const byRso = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, q: 'person-77' });
    assert.deepEqual(codesOf(byRso), ['INV2'], 'case-insensitive RSO match');
    assert.equal(byRso.total, 1);
    const byVendor = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, q: 'Vendor Zed' });
    assert.deepEqual(codesOf(byVendor), ['INV2']);
    const byEmpCode = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, q: '77' });
    assert.deepEqual(codesOf(byEmpCode), ['INV2'], 'the RSO employee code matches too');
    /* A tag that belongs to ONE line of a two-line bill still returns the whole
       bill, with both lines and the whole amount. */
    const byTag = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, q: 'b' });
    const two = byTag.rows.find((row) => row.invno === 'INV1');
    assert.ok(two, 'the bill whose second line carries the tag is returned');
    assert.equal(two.lines, 2);
    assert.equal(two.value, 1400, 'the matched bill is never cut down to the matching line');
    const none = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, q: 'no-such-thing' });
    assert.equal(none.total, 0);
    assert.deepEqual(none.rows, []);
    assert.equal(none.matchedTotals.value, 0, 'a sum over nothing is 0, not a missing figure');
});

test('PG: the bucket filter keeps bills that CONTAIN the bucket, at their whole value', { skip }, async () => {
    const diamond = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, bucket: 'diamond-jewellery' });
    assert.deepEqual(codesOf(diamond), ['INV1']);
    assert.equal(diamond.rows[0].value, 1400, 'the whole bill, not the diamond line alone');
    assert.equal(diamond.matchedTotals.value, 1400);
    /* Others is the MAPPED others bucket; a sale with no main category is the
       separate Unclassified bucket and is never folded into it (W8-06). */
    const others = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, bucket: 'others' });
    assert.deepEqual(codesOf(others), ['INV3']);
    const unclassified = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, bucket: 'unclassified' });
    assert.deepEqual(codesOf(unclassified), ['INV4']);
    assert.equal(unclassified.rows[0].mainCategory, null);
    /* An unknown bucket is ignored rather than silently emptying the list. */
    const bogus = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, bucket: 'not-a-bucket' });
    assert.equal(bogus.bucket, null);
    assert.equal(bogus.total, BILLS);
});

test('PG: an unknown source amount makes the bill and its total unknown, never zero', { skip }, async () => {
    const all = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, all: true });
    const unknown = all.rows.find((row) => row.invno === 'INV5');
    assert.equal(unknown.value, null, 'one NULL source amount makes the bill amount unknown');
    assert.notEqual(unknown.value, 0);
    assert.equal(unknown.lines, 2, 'the line count is still known');
    /* A matched total that contains an unknown bill is unknown too, so the
       screen never adds a partial sum up to a confident figure. */
    assert.equal(all.matchedTotals.value, null);
    assert.equal(all.matchedTotals.bills, BILLS, 'but the bill count is still known');
    /* Exclude it and the total is a real sum again. */
    const known = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, bucket: 'pjws' });
    assert.equal(known.matchedTotals.value, 200);
});

test('PG: the route showroom is the scope - no other showroom, and no closed one', { skip }, async () => {
    const aa = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW, all: true });
    assert.equal(codesOf(aa).includes('BB1'), false, 'another showroom never leaks in');
    assert.equal(codesOf(aa).includes('CLOSED1'), false);
    assert.equal(codesOf(aa).includes('OLD1'), false, 'and neither does a bill outside the window');
    /* core.v_active_branches has NO is_active filter in production, so the
       roster read applies it: a closed showroom resolves to nothing. */
    const closed = await insights.branchBills({ user: admin, code: 'CC', ...WINDOW });
    assert.equal(closed.total, 0);
    assert.deepEqual(closed.rows, []);
    assert.equal(closed.selection.valid, false);
    /* A manager assigned to AA cannot read BB's bills through this route. */
    const denied = await insights.branchBills({ user: manager, code: 'BB', ...WINDOW });
    assert.equal(denied.selection.valid, false);
    assert.deepEqual(denied.rows, []);
    assert.equal(denied.total, 0);
    const allowed = await insights.branchBills({ user: manager, code: 'AA', ...WINDOW });
    assert.equal(allowed.selection.valid, true);
    assert.equal(allowed.total, BILLS);
});

test('PG: the payload states its own rules, and carries no customer identity', { skip }, async () => {
    const report = await insights.branchBills({ user: admin, code: 'AA', ...WINDOW });
    assert.equal(report.metadata.billIdentity, 'fy/branch_id/invoice_no');
    assert.equal(report.metadata.billRule, 'only_real_sale_bills_oq14_blank_invoice_excluded');
    assert.equal(report.metadata.containsCustomerIdentity, false);
    assert.equal(report.metadata.exportRights, 'equal_to_view_rights');
    const fields = new Set(Object.keys(report.rows[0]));
    for (const forbidden of ['customer', 'customerName', 'mobile', 'phone', 'uniqueCustomerId', 'sourcename']) {
        assert.equal(fields.has(forbidden), false, `${forbidden} is not in a bill row`);
    }
});
