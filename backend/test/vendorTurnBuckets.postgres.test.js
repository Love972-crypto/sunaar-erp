/* Vendor Turn on real PostgreSQL — missing is never zero, the verdict rules
 * are unchanged, and the Dead bucket (owner decision 24-Sep-2026).
 *
 * Runs the real vendor-turn SQL on a disposable database: eight synthetic
 * vendors, each built to land on one case (dates are relative to
 * CURRENT_DATE so the months of relationship never drift):
 *   FAST CO        Fast; stock with a value; 0% dead is a measured 0
 *   OK CO          OK; one stock piece has no Stock_Value → ₹ stuck unknown
 *   SLOW CO        Slow (turn < 1.5), no dead stock → stays Slow
 *   DEAD CO        Slow by turn AND dead ≥ 25% → Dead
 *   DEADONLY CO    Slow only through dead ≥ 25% → Dead
 *   GREENDEAD CO   Fast with 100% dead stock → stays Fast (Dead splits Slow only)
 *   ZERO CO        one sale + one return, no stock: nothing net received →
 *                  sell-through / turn / stuck / dead unknown; verdict Slow as
 *                  it always was; ₹ stuck and revenue a real ₹0
 *   NOPRICE CO     one sale line without a price → revenue unknown
 * Runs only with VENDOR_TURN_TEST_URL naming a newly created, empty loopback
 * database sunaar_vendor_turn_test_*, with DB_* pointing at the same database;
 * otherwise it skips.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import { vendorTurnList, vendorTurnExportXlsx } from '../src/services/salesInsights.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('VENDOR_TURN_TEST_URL', /^sunaar_vendor_turn_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => {
    await disposable.close();
    await pool.end().catch(() => {});
});

const ADMIN = { role: 'super_admin', branch_ids: [] };

/* The verdict exactly as the SQL wrote it before 24-Sep-2026, when every
   ratio was COALESCE'd to 0. The four verdicts must reproduce it. */
const oldVerdict = (row) => {
    const turn = row.turnPctPerMonth ?? 0;
    const sell = row.sellThroughPct ?? 0;
    const dead = row.deadStockPct ?? 0;
    const rot = row.avgRotationDays;
    if (turn >= 3 && ((rot != null && rot >= 0 && rot <= 90) || (rot == null && sell >= 99.5))) return 'green';
    if (turn < 1.5 || (rot != null && rot > 270) || dead >= 25) return 'red';
    return 'amber';
};

let window = null;

const seed = async (db) => {
    await db.query(`CREATE SCHEMA core; CREATE SCHEMA sales; CREATE SCHEMA inventory;
        CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b;
        CREATE TABLE sales.branch_day_sync(sale_date DATE NOT NULL, branch_code TEXT NOT NULL,
            last_sync_at TIMESTAMPTZ NOT NULL, PRIMARY KEY (sale_date, branch_code));
        CREATE TABLE sales.transactions(vendorname TEXT, qty INTEGER, sale_date DATE, finalsalepricewithtax NUMERIC,
            age_in_ho INTEGER, nw NUMERIC, dmdwt NUMERIC, _branch_id INTEGER, _main_category TEXT, rsoname TEXT);
        CREATE TABLE inventory.stock_snapshots(snapshot_date DATE, "VENDERNAME" TEXT, "QTY" TEXT, "Stock_Value" TEXT,
            "AGE_HO" TEXT, "NW" TEXT, "Carat" TEXT, _branch_id INTEGER, _main_category TEXT);
        INSERT INTO core.branches VALUES (12, '0012', 'Zero Twelve', TRUE, '2020-01-01');`);
    /* sale(vendor, pieces, days ago, age_in_ho, price) and stock(vendor,
       pieces, AGE_HO, Stock_Value) on the latest snapshot (yesterday). */
    const sale = (vendor, n, daysAgo, age, price, qty = 1) => db.query(
        `INSERT INTO sales.transactions (vendorname, qty, sale_date, finalsalepricewithtax, age_in_ho, _branch_id, _main_category)
         SELECT $1::text, $6::int, CURRENT_DATE - $3::int, $5::numeric, $4::int, 12, 'gold-plain' FROM generate_series(1, $2::int)`,
        [vendor, n, daysAgo, age, price, qty]);
    const stock = (vendor, n, ageHo, value) => db.query(
        `INSERT INTO inventory.stock_snapshots (snapshot_date, "VENDERNAME", "QTY", "Stock_Value", "AGE_HO", "NW", "Carat", _branch_id, _main_category)
         SELECT CURRENT_DATE - 1, $1::text, '1', $4::text, $3::text, '5', '0', 12, 'gold-plain' FROM generate_series(1, $2::int)`,
        [vendor, n, String(ageHo), value]);

    await sale('FAST CO', 9, 5, 10, 1000);
    await stock('FAST CO', 1, 14, '5000');

    await sale('OK CO', 10, 500, 100, 2000);
    await stock('OK CO', 9, 30, '700');
    await stock('OK CO', 1, 30, '');                 // no value reported for this piece

    await sale('SLOW CO', 2, 300, 300, 500);
    await stock('SLOW CO', 18, 100, '500');

    await sale('DEAD CO', 2, 400, 50, 100);
    await stock('DEAD CO', 4, 400, '100');
    await stock('DEAD CO', 4, 20, '100');

    await sale('DEADONLY CO', 6, 100, 120, 100);
    await stock('DEADONLY CO', 2, 400, '250');
    await stock('DEADONLY CO', 2, 20, '250');

    await sale('GREENDEAD CO', 18, 10, 10, 100);
    await stock('GREENDEAD CO', 2, 400, '300');

    await sale('ZERO CO', 1, 30, 10, 1000);
    await sale('ZERO CO', 1, 29, 10, -1000, -1);      // the return nets the sale out

    await sale('NOPRICE CO', 4, 10, 10, 100);
    await sale('NOPRICE CO', 1, 10, 10, null);        // a sale line without a price
    await stock('NOPRICE CO', 5, 10, '50');

    /* An older snapshot must never be read (a stale value for OK CO). */
    await db.query(`INSERT INTO inventory.stock_snapshots VALUES (CURRENT_DATE - 9, 'OK CO', '1', '999', '30', '5', '0', 12, 'gold-plain')`);

    const { rows } = await db.query(`SELECT (CURRENT_DATE - 60)::text AS "from", CURRENT_DATE::text AS "to"`);
    window = rows[0];
};

test('real PostgreSQL: missing figures are null, real zeros stay 0, and the verdict rules are unchanged', {
    skip: disposable.skip,
    timeout: 60000,
}, async (t) => {
    await seed(disposable.pool);
    const list = (args = {}) => vendorTurnList({ user: ADMIN, ...window, minPieces: 0, perPage: 50, ...args });

    const all = await list();
    const byVendor = Object.fromEntries(all.rows.map((row) => [row.vendor, row]));
    assert.equal(all.total, 8, `eight vendors: ${Object.keys(byVendor)}`);

    await t.test('missing is null, a measured 0 stays 0', () => {
        const zero = byVendor['ZERO CO'];
        assert.equal(zero.received, 0);
        for (const field of ['sellThroughPct', 'turnPctPerMonth', 'stuckPct', 'deadStockPct', 'avgAgeToday']) {
            assert.equal(zero[field], null, `ZERO CO ${field}: nothing to divide by, so null (it used to read 0)`);
        }
        assert.equal(zero.stockValue, 0, 'no stock row: a known ₹0 stuck');
        assert.equal(zero.valueLifetime, 0, 'the return nets the sale: a real ₹0');
        assert.equal(zero.valueWindow, 0);

        assert.equal(byVendor['OK CO'].stockValue, null, 'one piece without a value: ₹ stuck unknown (it used to read ₹6,300)');
        assert.equal(byVendor['OK CO'].inStock, 10, 'the latest snapshot only');
        assert.equal(byVendor['NOPRICE CO'].valueLifetime, null, 'a sale line without a price: revenue unknown');
        assert.equal(byVendor['NOPRICE CO'].valueWindow, null);
        assert.equal(byVendor['SLOW CO'].valueWindow, 0, 'no sale in the window: a real ₹0');

        assert.equal(byVendor['FAST CO'].deadStockPct, 0, 'stock with nothing dead: a measured 0%');
        assert.equal(byVendor['FAST CO'].stockValue, 5000);
        assert.equal(byVendor['FAST CO'].sellThroughPct, 90);
        assert.equal(byVendor['FAST CO'].turnPctPerMonth, 90);
    });

    await t.test('four disjoint verdicts; red + dead is exactly the old Slow set', () => {
        assert.deepEqual(Object.fromEntries(all.rows.map((row) => [row.vendor, row.verdict])), {
            'FAST CO': 'green', 'OK CO': 'amber', 'SLOW CO': 'red', 'DEAD CO': 'dead', 'DEADONLY CO': 'dead',
            'GREENDEAD CO': 'green', 'ZERO CO': 'red', 'NOPRICE CO': 'green',
        });
        for (const row of all.rows) {
            const old = oldVerdict(row);
            const split = row.verdict === 'dead' ? 'red' : row.verdict;
            assert.equal(split, old, `${row.vendor}: ${row.verdict} must fold back to the old ${old}`);
            if (row.verdict === 'dead') assert.ok(row.deadStockPct >= 25, `${row.vendor}: Dead only through the dead-stock trigger`);
            if (row.verdict === 'red') assert.ok(!((row.deadStockPct ?? 0) >= 25), `${row.vendor}: Slow never carries the dead trigger`);
        }
        assert.ok(byVendor['GREENDEAD CO'].deadStockPct >= 25, 'a Fast vendor with dead stock stays Fast');
    });

    await t.test('buckets: count and ₹ stuck at once, sum of known values with coverage', () => {
        assert.deepEqual(all.summary.buckets, {
            all:   { count: 8, stuckRs: 16650, stuckKnown: 7 },
            green: { count: 3, stuckRs: 5850, stuckKnown: 3 },
            amber: { count: 1, stuckRs: null, stuckKnown: 0 },
            red:   { count: 2, stuckRs: 9000, stuckKnown: 2 },
            dead:  { count: 2, stuckRs: 1800, stuckKnown: 2 },
        });
        assert.equal(all.summary.totalStockValue, 16650);
        assert.equal(all.summary.stockValueVendors, 7);
        assert.equal(all.summary.totalRevenue, 32600, 'the sum of the 7 vendors that reported revenue');
        assert.equal(all.summary.revenueVendors, 7);
        assert.equal(all.summary.avgTurn, null, 'no vendor reaches 100 pieces: no average, not 0');
        assert.deepEqual([all.summary.countGreen, all.summary.countAmber, all.summary.countRed, all.summary.countDead], [3, 1, 2, 2]);
    });

    await t.test('selecting a bucket filters the list, never the buckets', async () => {
        const dead = await list({ verdicts: ['dead'] });
        assert.deepEqual(dead.rows.map((row) => row.vendor).sort(), ['DEAD CO', 'DEADONLY CO']);
        assert.equal(dead.total, 2);
        assert.equal(dead.summary.vendorCount, 2);
        assert.equal(dead.summary.totalStockValue, 1800);
        assert.deepEqual(dead.summary.buckets, all.summary.buckets, 'the tiles do not change when a tile is selected');

        const slow = await list({ verdicts: ['red'] });
        assert.deepEqual(slow.rows.map((row) => row.vendor).sort(), ['SLOW CO', 'ZERO CO'], 'Slow no longer holds the Dead vendors');
        const every = await list({ verdicts: ['green', 'amber', 'red', 'dead'] });
        assert.equal(every.total, 8, 'all four verdicts = no filter');

        /* The buckets follow every other filter, like the list. */
        const minTen = await list({ minPieces: 10 });
        assert.equal(minTen.summary.buckets.all.count, 7, 'ZERO CO (0 received) drops out');
        assert.deepEqual(minTen.summary.buckets.red, { count: 1, stuckRs: 9000, stuckKnown: 1 });
        const named = await list({ q: 'dead' });
        assert.deepEqual([named.summary.buckets.all.count, named.summary.buckets.green.count, named.summary.buckets.dead.count], [3, 1, 2]);
    });

    await t.test('every nullable sort puts the unreported vendor last', async () => {
        for (const [sortBy, vendor] of [['stockvalue', 'OK CO'], ['revenue', 'NOPRICE CO'], ['window', 'NOPRICE CO'],
            ['sellthru', 'ZERO CO'], ['turn', 'ZERO CO'], ['stuck', 'ZERO CO'], ['dead', 'ZERO CO']]) {
            const sorted = await list({ sortBy });
            assert.equal(sorted.rows.at(-1).vendor, vendor, `${sortBy}: ${sorted.rows.map((row) => row.vendor)}`);
        }
        const byValue = await list({ sortBy: 'stockvalue' });
        assert.deepEqual(byValue.rows.slice(0, 2).map((row) => row.vendor), ['SLOW CO', 'FAST CO']);
    });

    await t.test('the workbook: blank for unknown, 0 for a measured zero, Dead named, buckets stated', async () => {
        const file = await vendorTurnExportXlsx({ user: ADMIN, ...window, minPieces: 0, generatedAt: new Date('2026-09-24T06:30:00Z') });
        const book = XLSX.read(file.buffer, { type: 'buffer' });
        const rows = XLSX.utils.sheet_to_json(book.Sheets.Overall, { header: 1, raw: true, defval: null });
        const cell = (vendor, header) => rows.find((row) => row[0] === vendor)[rows[0].indexOf(header)];
        assert.equal(cell('OK CO', 'Stuck capital (₹)'), null);
        assert.equal(cell('ZERO CO', 'Sell-through %'), null);
        assert.equal(cell('ZERO CO', 'Dead stock %'), null);
        assert.equal(cell('ZERO CO', 'Stuck capital (₹)'), 0);
        assert.equal(cell('FAST CO', 'Dead stock %'), 0);
        assert.equal(cell('NOPRICE CO', 'Lifetime revenue (₹)'), null);
        assert.equal(cell('DEAD CO', 'Verdict'), 'Dead');
        assert.equal(cell('SLOW CO', 'Verdict'), 'Slow');
        const info = new Map(XLSX.utils.sheet_to_json(book.Sheets['Report info'], { header: 1, raw: true }).slice(1));
        assert.equal(info.get('Verdict buckets (Overall sheet filters, every verdict)'),
            'All: 8 vendors, ₹16,650 stuck (7 of 8 vendors have a stock value) · Fast: 3 vendors, ₹5,850 stuck · '
            + 'OK: 1 vendor, ₹ stuck not reported · Slow: 2 vendors, ₹9,000 stuck · Dead: 2 vendors, ₹1,800 stuck');
        assert.equal(info.get('Stock snapshot coverage'), '1 of 1 active showroom is in the latest stock snapshot.');
    });

    /* Added after the eight-vendor assertions above so their counts hold:
         NOAGE CO    sold out, no sale row carries age_in_ho, no stock → no
                     first arrival. Months and turn are unknown (they used to
                     read 1 month and 100%/mo); its verdict stays Fast, the
                     verdict it always had (turn 100 ÷ 1, sold out).
         WTNULL CO   one sale line without a net weight → weight sold unknown.
         WTBLANK CO  one stock piece with a blank "NW" → weight in stock unknown.
         WTSTOCK CO  stock only → weight sold is a measured 0 g.
       plus an active showroom (N18) missing from the latest snapshot. */
    await t.test('no first arrival and a missing weight are unknown, never 1 month or 0 g; verdicts unchanged', async () => {
        const db = disposable.pool;
        await db.query(`INSERT INTO sales.transactions (vendorname, qty, sale_date, finalsalepricewithtax, age_in_ho, nw, _branch_id, _main_category)
            SELECT 'NOAGE CO', 1, CURRENT_DATE - 20, 100, NULL, 2, 12, 'gold-plain' FROM generate_series(1, 3);
            INSERT INTO sales.transactions (vendorname, qty, sale_date, finalsalepricewithtax, age_in_ho, nw, _branch_id, _main_category) VALUES
                ('WTNULL CO', 1, CURRENT_DATE - 5, 100, 10, 3, 12, 'gold-plain'),
                ('WTNULL CO', 1, CURRENT_DATE - 5, 100, 10, NULL, 12, 'gold-plain'),
                ('WTBLANK CO', 1, CURRENT_DATE - 5, 100, 10, 3, 12, 'gold-plain');
            INSERT INTO inventory.stock_snapshots (snapshot_date, "VENDERNAME", "QTY", "Stock_Value", "AGE_HO", "NW", "Carat", _branch_id, _main_category) VALUES
                (CURRENT_DATE - 1, 'WTNULL CO', '1', '100', '20', '5', '0', 12, 'gold-plain'),
                (CURRENT_DATE - 1, 'WTBLANK CO', '1', '100', '20', '5', '0', 12, 'gold-plain'),
                (CURRENT_DATE - 1, 'WTBLANK CO', '1', '100', '20', '', '0', 12, 'gold-plain'),
                (CURRENT_DATE - 1, 'WTSTOCK CO', '1', '100', '20', '4', '0', 12, 'gold-plain');
            INSERT INTO core.branches VALUES (13, 'N18', 'Showroom N18', TRUE, '2026-08-15');`);

        const noAge = (await list({ q: 'NOAGE' })).rows[0];
        assert.equal(noAge.firstArrival, null);
        assert.equal(noAge.monthsRel, null, 'no first arrival: months unknown (it used to read 1)');
        assert.equal(noAge.turnPctPerMonth, null, 'no first arrival: turn unknown (it used to read 100%/mo)');
        assert.equal(noAge.sellThroughPct, 100, 'sell-through does not need a first arrival');
        assert.equal(noAge.verdict, 'green', 'the verdict still reads turn 100 ÷ 1, as it always has');
        const byRelationship = await list({ sortBy: 'relationship' });
        assert.equal(byRelationship.rows.at(-1).vendor, 'NOAGE CO', 'an unknown relationship sorts last');
        const byTurn = await list({ sortBy: 'turn' });
        assert.notEqual(byTurn.rows[0].vendor, 'NOAGE CO', 'a made-up turn no longer tops the default sort');
        assert.equal(byTurn.rows.at(-1).turnPctPerMonth, null);

        const weight = await list({ mainCategories: ['gold-plain'], q: 'WT' });
        const w = Object.fromEntries(weight.rows.map((row) => [row.vendor, row]));
        assert.equal(weight.weightAvailable, true);
        assert.equal(w['WTNULL CO'].wtSoldLifetime, null, 'a sale line without weight: weight sold unknown (it used to read 3 g)');
        assert.equal(w['WTNULL CO'].wtSellThroughPct, null);
        assert.equal(w['WTNULL CO'].wtInStock, 5);
        assert.equal(w['WTBLANK CO'].wtInStock, null, 'a stock piece without weight: weight in stock unknown (it used to read 5 g)');
        assert.equal(w['WTBLANK CO'].wtNormal, null, 'its age bucket too');
        assert.equal(w['WTBLANK CO'].wtDead, 0, 'an empty age bucket is a measured 0');
        assert.equal(w['WTBLANK CO'].wtSoldLifetime, 3);
        assert.equal(w['WTSTOCK CO'].wtSoldLifetime, 0, 'no sale row: a measured 0 g sold');
        assert.equal(w['WTSTOCK CO'].wtSellThroughPct, 0);
        assert.equal(w['WTSTOCK CO'].wtInStock, 4);

        const file = await vendorTurnExportXlsx({ user: ADMIN, ...window, minPieces: 0, generatedAt: new Date('2026-09-24T06:30:00Z') });
        const book = XLSX.read(file.buffer, { type: 'buffer' });
        const rows = XLSX.utils.sheet_to_json(book.Sheets.Overall, { header: 1, raw: true, defval: null });
        const noAgeRow = rows.find((row) => row[0] === 'NOAGE CO');
        assert.equal(noAgeRow[rows[0].indexOf('Relationship (months)')], null, 'the workbook leaves the relationship blank');
        assert.equal(noAgeRow[rows[0].indexOf("Turn % / month (Sir's formula)")], null);
        assert.equal(noAgeRow[rows[0].indexOf('Verdict')], 'Fast');
        const info = new Map(XLSX.utils.sheet_to_json(book.Sheets['Report info'], { header: 1, raw: true }).slice(1));
        assert.match(info.get('Stock snapshot coverage'), /^1 of 2 active showrooms are in the latest stock snapshot; missing: N18\./,
            'the workbook names the showroom missing from the stock snapshot, like the page banner');
    });
});
