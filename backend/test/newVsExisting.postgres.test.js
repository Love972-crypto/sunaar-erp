/* OB-22 — new vs existing customer business, on real PostgreSQL.
 *
 * Owner decision, 20-Sep-2026 (OWNER_DECISIONS_2026-09-14.md, eleventh batch):
 * how much of a period's sales and Kitty came from NEW customers and how much
 * from EXISTING ones, as count and value, showroom-wise and RSO-wise, on two
 * bases - "New to Sunaar" (first purchase anywhere, following the linked
 * customer IDs of OB-23) and "New to this showroom" - with a third bucket,
 * "History unknown", for customers whose earlier bills could fall before the
 * available sales history.
 *
 * Runs only against a freshly created, EMPTY loopback database named
 * sunaar_new_vs_existing_test_*, given as NEW_VS_EXISTING_TEST_URL, with DB_*
 * pointing at the same database (requireDisposableUrl). The caller creates the
 * database empty and drops it; this file never creates, reuses or drops one.
 *
 * What is pinned:
 *   - the three buckets and their rules, including that History unknown is
 *     NEVER counted as new;
 *   - the basis toggle really changes the answer: a customer whose linked ID
 *     at another showroom bought earlier is EXISTING to Sunaar and NEW to this
 *     showroom;
 *   - a Kitty enrolment is new only with no earlier bill AND no earlier Kitty,
 *     and Kitty is reported BESIDE sales, never inside them;
 *   - showroom and RSO bill counts and values RECONCILE with the company
 *     figure and with the bill list, while the customer counts deliberately do
 *     not (one person can be new at two showrooms) and the payload says so;
 *   - a bill with no customer is UNLINKED: in no bucket, reported on its own;
 *   - the roster is SPLIT: the reported rows and the scope filter
 *     is_active = TRUE, so a closed showroom contributes nothing to them, while
 *     the HISTORY behind the buckets reads the roster unfiltered, so a purchase
 *     at a showroom that has since closed still makes the customer EXISTING;
 *   - the viewer's C360 scope decides the showrooms; a viewer who cannot see
 *     the whole firm is told so beside the basis;
 *   - the hierarchy (owner decision 25-Sep-2026): an RSO reads the SAME
 *     definition for their OWN customers only - the bills that carry one of
 *     their sale lines and their own Kitty enrolments, valued at their own
 *     lines as in their own sales (a shared bill) - while new or existing
 *     is still decided by every earlier purchase in their showrooms; a manager
 *     and an admin read exactly what they read before; an RSO with no bills in
 *     the window reads a real zero;
 *   - the page is the canonical fixed PAGINATION_PAGE_SIZE, and the filter and the sort are the
 *     server's.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { newVsExistingSummary } from '../src/services/crmCustomerMis.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('NEW_VS_EXISTING_TEST_URL', /^sunaar_new_vs_existing_test_[a-z0-9_]+$/, { appPool: pool });
const skip = disposable.skip;
const superAdmin = { role: 'super_admin' };
const aaManager = { role: 'manager', branch_ids: [1] };
const rso = { role: 'user', emp_code: '42', branch_ids: [1] };
/* A window that is already complete: the service refuses a window whose end
   is after today in India. */
const WINDOW = { from: '2026-09-01', to: '2026-09-20' };

/* One sale line. The bill qualifies when it has a positive-quantity,
   positive-priced line and no invalid line (the shared MIS definition). */
const line = (branch, date, invoice, tag, value, rsoName = 'Person-42') => pool.query(
    `INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,rsoname,_main_category,cat,nw,dmdwt,totaldiscount)
     VALUES($1,'SRC',$2,$3,1,$4,$5,$6,'gold-plain','Rings',1,0,0)`, [date, invoice, tag, value, branch, rsoName]);
/* The payment document that gives the bill its customer. */
const document = (branch, date, invoice, customerCode, amount) => pool.query(
    `INSERT INTO payments.collections(invoice_date,code,invoice_no,doc_id,customer_id,invoice_amt,_branch_id)
     VALUES($1,'SRC',$2,$3,$4,$5,$6)`, [date, invoice, `${branch}-${invoice}-${customerCode}`, customerCode, amount, branch]);
const customer = (branch, code, created, mobile = null) => pool.query(
    `INSERT INTO crm.customers(branch_id,cust_id,created_date,name,mobile) VALUES($1,$2,$3,$4,$5)`,
    [branch, code, created, `Synthetic ${code}`, mobile]);
const kitty = (branch, key, customerCode, enrolled, amount, rsoName = 'Person-42', rsoEmpCode = 42) => pool.query(
    `INSERT INTO kitty.scheme_customer_accounts(source_record_key,_branch_id,branch_code,customer_id,scheme_group_id,
        scheme_account_no,scheme_amount,enrollment_date,rso_name,rso_emp_code,seen_now)
     VALUES($1,$2,$3,$4,'G1',$1,$5,$6,$7,$8,TRUE)`,
    [key, branch, branch === 1 ? 'AA' : 'BB', customerCode, amount, enrolled, rsoName, rsoEmpCode]);

const bucketsOf = (report) => ({
    new: report.buckets.new, existing: report.buckets.existing, unknown: report.buckets.history_unknown,
});

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db, disposable.database);
    /* The history window every "new" claim is made inside. */
    process.env.SALES_HISTORY_START = '2024-01-01';
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core;
        CREATE TABLE IF NOT EXISTS core.branches(id int PRIMARY KEY,code text NOT NULL UNIQUE,name text,is_active boolean NOT NULL,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE`);
    for (const file of ['sales-schema.sql', 'payments-schema.sql', 'payments-views.sql', 'crm-schema.sql', 'kitty-schema.sql'])
        await pool.query(await fs.readFile(new URL(`../db/${file}`, import.meta.url), 'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT');
    await pool.query('CREATE TABLE IF NOT EXISTS payments.collections_fixture PARTITION OF payments.collections DEFAULT').catch(() => {});
    await pool.query(`INSERT INTO core.branches VALUES
        (1,'AA','Showroom A',TRUE,'2024-01-01'),(2,'BB','Showroom B',TRUE,'2024-01-01'),(3,'CC','Closed showroom',FALSE,'2024-01-01')`);

    /* C1 at AA and C2 at BB share ONE linkable mobile: OB-23 makes them one
       person. C3's mobile is the 9999999999 placeholder, which never links.
       C4 was created before the history start, so nothing can be said about
       their earlier purchases. C5 has bought before. C6 and C7 are Kitty. */
    await customer(1, 'C1', '2024-02-01', '9876500001');
    await customer(2, 'C2', '2024-02-01', '98765 00001');
    await customer(1, 'C3', '2026-09-01', '9999999999');
    await customer(1, 'C4', '2023-01-01', '9876500004');
    await customer(1, 'C5', '2024-03-01', null);
    await customer(1, 'C6', '2026-09-02', '9876500006');
    await customer(1, 'C7', '2024-05-01', '9876500007');
    await customer(3, 'C9', '2024-02-01', '9876500009');
    /* C10 at AA is the SAME person as C9 at the CLOSED showroom CC, by mobile. */
    await customer(1, 'C10', '2024-02-01', '98765 00009');

    /* Before the window: C1 (the linked person) and C5 already bought. */
    await line(1, '2025-05-01', 'OLD-C1', 'a', 1000);
    await document(1, '2025-05-01', 'OLD-C1', 'C1', 1000);
    await line(1, '2025-06-01', 'OLD-C5', 'b', 500);
    await document(1, '2025-06-01', 'OLD-C5', 'C5', 500);
    /* In the window. */
    await line(1, '2026-09-05', 'A1', 'c', 100);          // C3: first ever purchase -> new
    await document(1, '2026-09-05', 'A1', 'C3', 100);
    await line(1, '2026-09-06', 'A2', 'd', 200);          // C5: bought before -> existing
    await document(1, '2026-09-06', 'A2', 'C5', 200);
    await line(1, '2026-09-07', 'A3', 'e', 300);          // C4: created before the history start -> history unknown
    await document(1, '2026-09-07', 'A3', 'C4', 300);
    await line(2, '2026-09-08', 'B1', 'f', 400, 'Person-77'); // C2: linked to C1, who bought in 2025
    await document(2, '2026-09-08', 'B1', 'C2', 400);
    await line(1, '2026-09-09', 'UNL', 'g', 700);         // no payment document -> unlinked
    /* The closed showroom trades in the window and must never appear. */
    await line(3, '2026-09-09', 'CLOSED1', 'h', 8888);
    await document(3, '2026-09-09', 'CLOSED1', 'C9', 8888);
    /* The closed showroom CC also sold to C9 in July 2025, outside every window
       below. C10 at AA is the same person by mobile and buys in the AUGUST
       window: the purchase at the showroom that has since closed must still
       make that person EXISTING, never new. */
    await line(3, '2025-07-15', 'CLOSED-OLD', 'i', 250);
    await document(3, '2025-07-15', 'CLOSED-OLD', 'C9', 250);
    await line(1, '2026-08-10', 'AUG1', 'j', 900);
    await document(1, '2026-08-10', 'AUG1', 'C10', 900);

    /* JUNE 2026, for the RSO scope (owner decision 25-Sep-2026, "as per
       hierarchy"): two RSOs at AA, 42 and 77, one bill they SHARE, and one
       bill each with no customer. D1 bought from 77 in 2025, so in June D1 is
       EXISTING to 42 although 42 never sold to them before. The June people
       buy in no other window, so every figure the other tests pin is
       unchanged. */
    await customer(1, 'D1', '2024-02-01', '9876500101');
    for (const code of ['D2', 'D3', 'D4', 'D5', 'D6']) await customer(1, code, '2026-06-01');
    await customer(2, 'D7', '2026-06-01');
    await line(1, '2025-03-01', 'OLD-D1', 'k', 800, 'Person-77');
    await document(1, '2025-03-01', 'OLD-D1', 'D1', 800);
    await line(1, '2026-06-03', 'J1', 'l', 1100);                 // 42 sells to D1: existing
    await document(1, '2026-06-03', 'J1', 'D1', 1100);
    await line(1, '2026-06-04', 'J2', 'm', 1200);                 // 42 sells to D2: new
    await document(1, '2026-06-04', 'J2', 'D2', 1200);
    await line(1, '2026-06-05', 'J3', 'n', 1300, 'Person-77');    // 77 sells to D3: never 42's
    await document(1, '2026-06-05', 'J3', 'D3', 1300);
    await line(1, '2026-06-06', 'J4', 'o', 1400, 'Person-77');    // D4's bill is SHARED by 77...
    await line(1, '2026-06-06', 'J4', 'p', 1500);                 // ...and 42
    await document(1, '2026-06-06', 'J4', 'D4', 2900);
    await line(1, '2026-06-07', 'JU77', 'q', 1600, 'Person-77');  // no customer, 77's
    await line(1, '2026-06-08', 'JU42', 'r', 1700);               // no customer, 42's
    await line(2, '2026-06-09', 'JB', 's', 1800);                 // 42 at BB, outside 42's showrooms
    await document(2, '2026-06-09', 'JB', 'D7', 1800);
    await kitty(1, 'K-D5', 'D5', '2026-06-10', 5500);             // 42's Kitty, no bill: new
    await kitty(1, 'K-D6', 'D6', '2026-06-11', 6600, 'Person-77', 77); // 77's Kitty: never 42's

    /* Kitty, beside sales. */
    await kitty(1, 'K-C3', 'C3', '2026-09-10', 5000);     // C3 is new this window
    await kitty(1, 'K-C5', 'C5', '2026-09-11', 6000);     // C5 bought before -> existing
    await kitty(1, 'K-C6', 'C6', '2026-09-12', 7000);     // no bill, no earlier Kitty -> new
    await kitty(1, 'K-C7-OLD', 'C7', '2025-01-01', 4000); // an EARLIER Kitty, before the window
    await kitty(1, 'K-C7', 'C7', '2026-09-13', 4500);     // so this enrolment is existing

    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_net');
});
after(async () => { await pool.end(); await disposable.close(); });

test('PG: New to Sunaar follows the linked customer IDs; History unknown is never new', { skip }, async () => {
    const report = await newVsExistingSummary({ user: superAdmin, ...WINDOW, basis: 'sunaar' });
    assert.equal(report.basis, 'sunaar');
    assert.equal(report.basisLabel, 'New to Sunaar');
    const { new: fresh, existing, unknown } = bucketsOf(report);
    /* C3 is the only customer whose first purchase anywhere falls in the window
       and whose history can be trusted. */
    assert.equal(fresh.customers, 2, 'C3 (bill) and C6 (Kitty only)');
    assert.equal(fresh.bills, 1);
    assert.equal(Number(fresh.value), 100);
    /* C5 bought in 2025; C2 is C1 by mobile, and C1 bought in 2025; C7 had an
       earlier Kitty. Three existing people. */
    assert.equal(existing.customers, 3);
    assert.equal(existing.bills, 2, 'C5 at AA and the linked person at BB');
    assert.equal(Number(existing.value), 600);
    /* C4 was created before the history start, so "no earlier bill" cannot be
       claimed: they are History unknown, never new. */
    assert.equal(unknown.customers, 1);
    assert.equal(unknown.bills, 1);
    assert.equal(Number(unknown.value), 300);
    /* The buckets plus the unlinked bill reconcile with the bill list. */
    assert.equal(report.totals.bills, 4);
    assert.equal(Number(report.totals.value), 1000);
    assert.equal(report.totals.unlinkedBills, 1, 'the bill with no payment document');
    assert.equal(Number(report.totals.unlinkedValue), 700);
    assert.equal(fresh.bills + existing.bills + unknown.bills, report.totals.bills);
    assert.equal(report.metadata.customersAdditive, false);
    assert.equal(report.metadata.containsCustomerIdentity, false);
    assert.equal(report.history.configuredStart, '2024-01-01');
    assert.equal(report.history.state, 'configured');
});

test('PG: the basis toggle really changes the answer', { skip }, async () => {
    const showroom = await newVsExistingSummary({ user: superAdmin, ...WINDOW, basis: 'showroom' });
    assert.equal(showroom.basisLabel, 'New to this showroom');
    const { new: fresh, existing } = bucketsOf(showroom);
    /* C2 has never bought at BB, so on this basis they are NEW there, although
       the same person bought at AA in 2025. That is exactly the double count
       the payload warns about. */
    assert.equal(fresh.bills, 2, 'C3 at AA and C2 at BB');
    assert.equal(Number(fresh.value), 500);
    assert.equal(existing.bills, 1, 'only C5 has bought at their own showroom before');
    assert.equal(Number(existing.value), 200);
    /* The same window on the other basis gives a different split, which is the
       whole point of the toggle. */
    const sunaar = await newVsExistingSummary({ user: superAdmin, ...WINDOW, basis: 'sunaar' });
    assert.notDeepEqual(bucketsOf(showroom).new, bucketsOf(sunaar).new);
    /* Whatever the basis, the bills still add up to the same total. */
    assert.equal(showroom.totals.bills, sunaar.totals.bills);
    assert.equal(Number(showroom.totals.value), Number(sunaar.totals.value));
});

test('PG: a Kitty enrolment is new only with no earlier bill AND no earlier Kitty', { skip }, async () => {
    const report = await newVsExistingSummary({ user: superAdmin, ...WINDOW, basis: 'sunaar' });
    const { new: fresh, existing } = bucketsOf(report);
    /* C3 (new this window) and C6 (no bill, no earlier Kitty). */
    assert.equal(fresh.kittyAccounts, 2);
    assert.equal(Number(fresh.kittyValue), 12000);
    /* C5 bought before; C7's earlier Kitty makes this enrolment existing. */
    assert.equal(existing.kittyAccounts, 2);
    assert.equal(Number(existing.kittyValue), 10500);
    assert.equal(report.totals.kittyAccounts, 4, 'the 2025 enrolment is outside the window');
    /* Kitty is never inside the sales figures. */
    assert.equal(Number(report.totals.value), 1000);
    assert.equal(report.metadata.kittyIncludedInSales, false);
    assert.equal(report.metadata.kittyValueBasis, 'kitty.scheme_customer_accounts.scheme_amount');
});

test('PG: showroom and RSO rows reconcile on bills and value, and name their grain', { skip }, async () => {
    const byBranch = await newVsExistingSummary({ user: superAdmin, ...WINDOW, basis: 'sunaar', groupBy: 'branch' });
    assert.equal(byBranch.groupBy, 'branch');
    const codes = byBranch.rows.map((row) => row.label).sort();
    assert.deepEqual(codes, ['AA', 'BB'], 'the closed showroom is not in the roster');
    const branchBills = byBranch.rows.reduce((sum, row) => sum + row.totals.bills, 0);
    const branchValue = byBranch.rows.reduce((sum, row) => sum + Number(row.totals.value), 0);
    assert.equal(branchBills, byBranch.totals.bills, 'showroom bills add up to the company total');
    assert.equal(branchValue, Number(byBranch.totals.value));

    const byRso = await newVsExistingSummary({ user: superAdmin, ...WINDOW, basis: 'sunaar', groupBy: 'rso' });
    assert.equal(byRso.groupBy, 'rso');
    const rsoBills = byRso.rows.reduce((sum, row) => sum + row.totals.bills, 0);
    const rsoValue = byRso.rows.reduce((sum, row) => sum + Number(row.totals.value), 0);
    assert.equal(rsoBills, byRso.totals.bills, 'RSO bills add up to the company total');
    assert.equal(rsoValue, Number(byRso.totals.value));
    assert.ok(byRso.rows.some((row) => row.label === 'Person-77'), 'the BB bill\'s own RSO has a row');
    /* The customer counts deliberately do NOT add up, and the payload says so. */
    assert.equal(byBranch.metadata.customersAdditive, false);
    assert.match(byBranch.metadata.customersAdditiveNote, /do not add up to the company total/);
});

test('PG: the roster is active-only, and the C360 scope decides the showrooms', { skip }, async () => {
    const all = await newVsExistingSummary({ user: superAdmin, ...WINDOW });
    assert.equal(all.rows.some((row) => row.label === 'CC'), false, 'a closed showroom is not in the roster');
    assert.equal(Number(all.totals.value), 1000, 'and its sales are in no total');

    /* A full-business viewer really did read the whole firm, so "New to Sunaar"
       is printed unqualified for them and for nobody else. */
    assert.equal(all.basisNote, null);
    assert.equal(all.metadata.scopeLimitsHistory, false);

    const aaOnly = await newVsExistingSummary({ user: aaManager, ...WINDOW });
    assert.deepEqual(aaOnly.rows.map((row) => row.label), ['AA'], 'a showroom manager sees only their own');
    assert.equal(aaOnly.totals.bills, 3, 'the BB bill is outside their scope');
    assert.equal(aaOnly.metadata.scope, 'authorized_showrooms');
    /* Their history stopped at their own showrooms, so the basis is qualified
       on screen instead of claiming first purchase anywhere. */
    assert.equal(aaOnly.basisNote, 'across the showrooms you can see');
    assert.equal(aaOnly.metadata.scopeLimitsHistory, true);

    /* Naming one showroom by code narrows it further. */
    const bbOnly = await newVsExistingSummary({ user: superAdmin, ...WINDOW, branchCodes: ['BB'] });
    assert.deepEqual(bbOnly.rows.map((row) => row.label), ['BB']);
    assert.equal(bbOnly.totals.bills, 1);

    /* An RSO is no longer refused (owner decision 25-Sep-2026): they read
       their own customers. Every September bill and Kitty at AA is 42's, so
       here their card is exactly their showroom's. */
    const mine = await newVsExistingSummary({ user: rso, ...WINDOW });
    assert.equal(mine.customerScope.label, 'My customers');
    assert.deepEqual(mine.rows.map((row) => row.label), ['AA']);
    assert.deepEqual(mine.totals, aaOnly.totals, 'all of AA\'s September business is 42\'s');
    assert.deepEqual(mine.buckets, aaOnly.buckets);
    assert.equal(mine.basisNote, 'across the showrooms you can see');
    /* Without an emp code no bill can be called theirs: refused, never zeros. */
    await assert.rejects(() => newVsExistingSummary({ user: { role: 'user', emp_code: 'none', branch_ids: [1] }, ...WINDOW }), (error) => {
        assert.equal(error.status, 403);
        assert.match(error.message, /no employee code/);
        return true;
    });
    await assert.rejects(() => newVsExistingSummary({ user: { role: 'vendor' }, ...WINDOW }), (error) => {
        assert.equal(error.status, 403);
        return true;
    });
});

test('PG: the page is the fixed PAGINATION_PAGE_SIZE, and the filter and the sort are the server\'s', { skip }, async () => {
    const report = await newVsExistingSummary({ user: superAdmin, ...WINDOW, groupBy: 'branch', sortBy: 'label_asc' });
    assert.equal(report.perPage, PAGINATION_PAGE_SIZE);
    assert.equal(report.pages, 1);
    assert.deepEqual(report.rows.map((row) => row.label), ['AA', 'BB']);
    const desc = await newVsExistingSummary({ user: superAdmin, ...WINDOW, groupBy: 'branch', sortBy: 'value_desc' });
    assert.deepEqual(desc.rows.map((row) => row.label), ['AA', 'BB'], 'AA has the larger total');
    assert.equal(desc.sortLabel, 'Total sales, high to low');
    const filtered = await newVsExistingSummary({ user: superAdmin, ...WINDOW, groupBy: 'branch', q: 'bb' });
    assert.deepEqual(filtered.rows.map((row) => row.label), ['BB'], 'the search is case-insensitive and server-side');
    assert.equal(filtered.total, 1);
    /* An unknown sort or basis falls back rather than being honoured silently. */
    const bogus = await newVsExistingSummary({ user: superAdmin, ...WINDOW, sortBy: 'drop table', basis: 'whatever' });
    assert.equal(bogus.sortBy, 'new_value_desc');
    assert.equal(bogus.basis, 'sunaar');
    /* The export read is the same call without the page window. */
    const exported = await newVsExistingSummary({ user: superAdmin, ...WINDOW, groupBy: 'rso', all: true });
    assert.equal(exported.page, 1);
    assert.equal(exported.truncated, false);
    assert.equal(exported.rows.length, exported.total);
});

test('PG: an empty window is a real zero, and a period before the history start is not new', { skip }, async () => {
    const quiet = await newVsExistingSummary({ user: superAdmin, from: '2026-07-01', to: '2026-07-31' });
    assert.equal(quiet.totals.bills, 0);
    assert.equal(Number(quiet.totals.value), 0);
    assert.equal(quiet.buckets.new.customers, 0);
    assert.equal(quiet.buckets.existing.customers, 0);
    assert.equal(quiet.buckets.history_unknown.customers, 0);
    /* The 2025 window: C1's first purchase falls in it and their history is
       complete, so they are new THEN - the same rule, a different window. */
    const earlier = await newVsExistingSummary({ user: superAdmin, from: '2025-05-01', to: '2025-06-30' });
    assert.equal(earlier.buckets.new.customers, 2, 'C1 and C5 both bought first in that window');
    assert.equal(earlier.buckets.existing.customers, 0);
});

test('PG: a purchase at a CLOSED showroom still makes the customer EXISTING', { skip }, async () => {
    /* The defect this pins: the report used ONE roster, filtered is_active =
       TRUE, for both the reported rows and the purchase history. A customer
       whose earlier purchase was at a showroom that has since closed was then
       reported as NEW - overstating the owner's headline figure and
       disagreeing with the Customer MIS list, whose roster CTEs are
       deliberately HISTORICAL joins (owner decision 14-Sep-2026, batch 7). */
    const august = { from: '2026-08-01', to: '2026-08-31' };
    const report = await newVsExistingSummary({ user: superAdmin, ...august, basis: 'sunaar' });
    const { new: fresh, existing, unknown } = bucketsOf(report);
    assert.equal(report.totals.bills, 1, 'one bill in the August window, at AA');
    assert.equal(Number(report.totals.value), 900);
    assert.equal(existing.bills, 1, 'C9 bought at the CLOSED showroom CC in 2025');
    assert.equal(existing.customers, 1);
    assert.equal(Number(existing.value), 900);
    assert.equal(fresh.bills, 0, 'CC is closed, but its 2025 sale is still a purchase');
    assert.equal(fresh.customers, 0);
    /* Not swept into History unknown either: the closed showroom's own record
       is weighed by the completeness test, not dropped out of it. */
    assert.equal(unknown.customers, 0);
    assert.equal(unknown.bills, 0);
    /* The REPORTED rows still exclude the closed showroom - only the history
       reads it. */
    assert.deepEqual(report.rows.map((row) => row.label).sort(), ['AA', 'BB']);
    assert.equal(report.metadata.rosterFilter, 'rows_is_active_true__history_unfiltered');
    assert.match(report.metadata.rosterFilterNote, /since closed still makes the customer existing/);
    /* The per-showroom basis answers the other question honestly: the same
       person has never bought at AA, so there they are NEW. */
    const showroom = await newVsExistingSummary({ user: superAdmin, ...august, basis: 'showroom' });
    assert.equal(showroom.buckets.new.bills, 1);
    assert.equal(showroom.buckets.existing.bills, 0);
});

test('PG: an RSO sees only the customers of their own bills; manager and admin are unchanged', { skip }, async () => {
    /* Owner decision 25-Sep-2026 ("as per hierarchy"): the RSO reads the SAME
       definition, narrowed to the June bills that carry one of their sale
       lines (the canonical emp code in the RSO name) and their own Kitty. */
    const JUNE = { from: '2026-06-01', to: '2026-06-30' };
    const mine = await newVsExistingSummary({ user: rso, ...JUNE, basis: 'sunaar' });
    assert.equal(mine.customerScope.key, 'own_bills');
    assert.equal(mine.customerScope.label, 'My customers');
    /* J1, J2 and the shared J4; never 77's J3, never 42's own JB at BB, which
       is outside the showrooms this RSO is assigned to. */
    assert.equal(mine.totals.bills, 3);
    /* The shared J4 is on 42's card, but only for 42's own line: the value
       their own sales and achievement give them, never the whole bill. */
    assert.equal(Number(mine.totals.value), 3800, 'J1 1,100 + J2 1,200 + their own 1,500 of the shared J4');
    /* D2, D4 and D5 (Kitty only) are new; D1 is EXISTING because of a 2025
       bill another RSO made - the history is everyone's, only the window is
       the RSO's. */
    assert.equal(mine.buckets.new.customers, 3);
    assert.equal(mine.buckets.new.bills, 2);
    assert.equal(Number(mine.buckets.new.value), 2700, 'J2 1,200 + their own 1,500 of J4');
    assert.equal(mine.buckets.new.kittyAccounts, 1, 'their own Kitty, never 77\'s');
    assert.equal(Number(mine.buckets.new.kittyValue), 5500);
    assert.equal(mine.buckets.existing.customers, 1);
    assert.equal(mine.buckets.existing.bills, 1);
    assert.equal(Number(mine.buckets.existing.value), 1100);
    assert.equal(mine.buckets.history_unknown.customers, 0);
    assert.equal(mine.totals.customers, 4);
    assert.equal(mine.totals.kittyAccounts, 1);
    /* Their own bill without a customer is reported; 77's is not. */
    assert.equal(mine.totals.unlinkedBills, 1);
    assert.equal(Number(mine.totals.unlinkedValue), 1700);
    assert.deepEqual(mine.rows.map((row) => row.label), ['AA']);
    assert.equal(mine.rows[0].totals.bills, 3);
    assert.equal(Number(mine.rows[0].totals.value), 3800);
    /* Line by line, the card and its unlinked line add up to exactly their own
       sales at AA in June (the emp code in the RSO name, per line). */
    const { rows: [ownSales] } = await pool.query(
        `SELECT SUM(finalsalepricewithtax)::numeric AS value FROM sales.transactions
          WHERE _branch_id = 1 AND sale_date BETWEEN $1 AND $2 AND rsoname = 'Person-42'`, [JUNE.from, JUNE.to]);
    assert.equal(Number(mine.totals.value) + Number(mine.totals.unlinkedValue), Number(ownSales.value));

    /* The other RSO at the same showroom: their own bills, the shared one too. */
    const theirs = await newVsExistingSummary({ user: { role: 'user', emp_code: 'E77', branch_ids: [1] }, ...JUNE, basis: 'sunaar' });
    assert.equal(theirs.totals.bills, 2, 'J3 and the shared J4');
    assert.equal(Number(theirs.totals.value), 2700, 'J3 1,300 + their own 1,400 of J4');
    assert.equal(Number(theirs.buckets.new.value), 2700);
    assert.equal(theirs.buckets.new.customers, 3, 'D3, D4 and D6 (Kitty)');
    assert.equal(theirs.buckets.existing.customers, 0);
    assert.equal(theirs.totals.kittyAccounts, 1);
    assert.equal(theirs.totals.unlinkedBills, 1);
    assert.equal(Number(theirs.totals.unlinkedValue), 1600);

    /* The manager reads the whole showroom, as before: every RSO's bills. */
    const manager = await newVsExistingSummary({ user: aaManager, ...JUNE, basis: 'sunaar' });
    assert.equal('customerScope' in manager, false, 'no own-customer label for a manager');
    assert.equal(manager.totals.bills, 4);
    assert.equal(Number(manager.totals.value), 6500);
    assert.equal(manager.buckets.new.customers, 5, 'D2, D3, D4, D5, D6');
    assert.equal(manager.buckets.new.bills, 3);
    assert.equal(manager.buckets.existing.customers, 1);
    assert.equal(manager.totals.kittyAccounts, 2);
    assert.equal(manager.totals.unlinkedBills, 2);
    assert.equal(Number(manager.totals.unlinkedValue), 3300);
    /* And the admin reads the whole firm, BB included. */
    const admin = await newVsExistingSummary({ user: superAdmin, ...JUNE, basis: 'sunaar' });
    assert.equal('customerScope' in admin, false);
    assert.equal(admin.totals.bills, 5);
    assert.equal(Number(admin.totals.value), 8300);
    assert.equal(admin.buckets.new.customers, 6);
    assert.equal(admin.totals.unlinkedBills, 2);
    /* An RSO's figure is always inside their showroom's. */
    for (const key of ['new', 'existing', 'history_unknown']) {
        assert.ok(mine.buckets[key].bills <= manager.buckets[key].bills);
        assert.ok(Number(mine.buckets[key].value) <= Number(manager.buckets[key].value));
        /* Each line is one RSO's, so the two RSOs' values add up to the
           showroom's, the shared bill included (its bill COUNT is on both). */
        assert.equal(Number(mine.buckets[key].value) + Number(theirs.buckets[key].value), Number(manager.buckets[key].value));
    }
    assert.equal(Number(mine.totals.value) + Number(theirs.totals.value), Number(manager.totals.value));
    assert.equal(Number(mine.totals.unlinkedValue) + Number(theirs.totals.unlinkedValue), Number(manager.totals.unlinkedValue));
});

test('PG: an RSO with no bills in the window reads a real zero, not a refusal and not a gap', { skip }, async () => {
    /* A quiet window for 42, and a June for an RSO who sold nothing at all:
       the data truly says zero, so the figures are 0 (the card then says "No
       observed customer business"). A failed read is a failure, never this. */
    for (const [user, window] of [
        [rso, { from: '2026-07-01', to: '2026-07-31' }],
        [{ role: 'user', emp_code: '55', branch_ids: [1] }, { from: '2026-06-01', to: '2026-06-30' }],
    ]) {
        const report = await newVsExistingSummary({ user, ...window });
        assert.equal(report.customerScope.label, 'My customers');
        assert.equal(report.totals.bills, 0);
        assert.equal(Number(report.totals.value), 0);
        assert.equal(report.totals.customers, 0);
        assert.equal(report.totals.kittyAccounts, 0);
        assert.equal(report.totals.unlinkedBills, 0);
        for (const key of ['new', 'existing', 'history_unknown']) {
            assert.equal(report.buckets[key].customers, 0);
            assert.equal(report.buckets[key].bills, 0);
            assert.equal(Number(report.buckets[key].value), 0);
        }
    }
});
