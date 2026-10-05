import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { readCategoryNormGrid } from '../src/services/categoryNormRead.service.js';
import { categoryProductAutoNormSlabs } from '../src/services/categoryNormAuto.rules.js';
import { stockReadDb, stockContext } from '../src/services/stockReadContext.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* The helper refuses ?host= overrides and non-loopback hosts, requires
   DOTENV_CONFIG_PATH=NUL, skips a database that is not empty (schemas and
   views as well as tables), and, because the service reads through the
   application pool, requires DB_HOST/DB_PORT/DB_NAME to target the same
   database and proves that pool is connected to it. */
const disposable = await requireDisposableUrl('CATEGORY_NORM_TEST_URL', /^sunaar_category_norm_test_\d+$/, { appPool: pool });
after(() => disposable.close());
test('owned PostgreSQL category norms: readonly configuration, source proof, units, scope and coherent reads', { skip: disposable.skip }, async t => {
    const client = new pg.Client(disposable.connection); await client.connect();
    const date = '2026-09-13', admin = { role: 'admin', account_type: 'admin', sub: 1 };
    const read = (main = 'gold-plain', extra = {}) => readCategoryNormGrid({ main_category: main, date, norm_type: 'product', user: admin, ...extra });
    const proof = async branch => {
        const row = (await client.query(`SELECT COUNT(*)::integer AS pieces,md5(COALESCE(string_agg((to_jsonb(ss)-'id'-'created_at'-'source')::text,E'\n' ORDER BY _tag_id),'')) AS fingerprint
            FROM inventory.stock_snapshots ss WHERE snapshot_date=$1::date AND _branch_id=$2`, [date, branch])).rows[0];
        await client.query(`INSERT INTO audit.stock_order_events(event_type,reason,after_state) VALUES('capacity_stock_source_published','Isolated reviewed source fixture',$1::jsonb)`,
        [JSON.stringify({ branch_id: branch, snapshot_date: date, complete: true, coverage_contract: 'sunaar.stock.v1', distinct_tags: row.pieces,
            fingerprint: row.fingerprint, source_columns: { tag: '_tag_id', branch: '_branch_id', category: '_category' }, as_of: `${date}T10:00:00Z`, valid_until: `${date}T20:00:00Z` })]);
    };
    try {
        await client.query(`CREATE SCHEMA core;CREATE SCHEMA inventory;CREATE SCHEMA audit;CREATE SCHEMA sales;
            CREATE TABLE core.branches(id integer PRIMARY KEY,code text,name text,is_active boolean,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE core.categories(category_name text,main_category text);
            CREATE TABLE inventory.stock_snapshots(id serial,snapshot_date date,_tag_id text,_branch_id integer,_category text,_main_category text,"Product" text,"MFG_Type" text,"NW" text,"Carat" text);
            CREATE TABLE audit.stock_order_events(id bigserial,event_type text,reason text,after_state jsonb);
            CREATE TABLE inventory.stock_norm_products(id integer PRIMARY KEY,name text,main_category text,norm_type text,parent_product_id integer,is_active boolean,is_hidden boolean,sort_order integer,stock_turn_divisor integer);
            CREATE TABLE inventory.stock_norm_slabs(id integer PRIMARY KEY,product_id integer,avg_weight numeric);
            CREATE TABLE inventory.stock_norm_values(slab_id integer,branch_id integer,norm_pcs integer);
            CREATE TABLE inventory.stock_norm_mfg_values(slab_id integer,branch_id integer,mfg_type_id integer,norm_pcs integer);
            CREATE TABLE inventory.stock_cat_norm_values(product_id integer,branch_id integer,norm_value numeric);
            CREATE TABLE sales.transactions(_branch_id integer,_main_category text,sale_date date,cat text,productcat text,mfg_type text,qty text,nw text,dmdwt text);
            INSERT INTO core.branches VALUES(4,'A','Observed',TRUE,'2020-01-01'),(5,'B','Missing',TRUE,'2020-01-01'),(6,'C','Registered',TRUE,NULL),
                (7,'D','Future',TRUE,'2027-01-01'),(8,'E','Tomorrow',TRUE,'2026-09-14'),(9,'F','Inactive',FALSE,'2020-01-01'),(10,'G','Certified empty',TRUE,'2020-01-01');
            INSERT INTO core.categories VALUES('CONFLICT','diamond-jewellery');
            INSERT INTO inventory.stock_norm_products VALUES
                (1,'RING','gold-plain','product',NULL,TRUE,FALSE,1,2),(2,'HIDDEN','gold-plain','product',NULL,TRUE,TRUE,0,NULL),
                (3,'INACTIVE','gold-plain','product',NULL,FALSE,FALSE,2,NULL),(4,'DIA','diamond-jewellery','product',NULL,TRUE,FALSE,0,NULL),
                (5,'NO AVG','gold-plain','product',NULL,TRUE,FALSE,3,NULL),(6,'ZERO','gold-plain','product',NULL,TRUE,FALSE,4,NULL),
                (20,'CAST','gold-plain','mfg_type',NULL,TRUE,FALSE,0,NULL);
            INSERT INTO inventory.stock_norm_slabs VALUES(11,1,1.123456789012345678),(12,2,1),(13,5,NULL),(14,6,1);
            INSERT INTO inventory.stock_norm_values VALUES(11,4,3),(12,4,1),(13,4,2),(14,4,0);
            INSERT INTO inventory.stock_cat_norm_values VALUES(1,4,4.123456789012345678),(6,4,0);
            INSERT INTO inventory.stock_norm_mfg_values VALUES(11,4,20,2);
            INSERT INTO sales.transactions VALUES(4,'gold-plain','2025-08-01','RING','','CAST','-2','-0.400000000000000001','0'),
                (4,'gold-plain','2019-08-01','RING','','CAST','999','999','0'),(8,'gold-plain','2025-08-01','RING','','CAST','999','999','0');`);
        await client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_category,_main_category,"Product","MFG_Type","NW","Carat") VALUES
            ($1,'G1',4,'CONFLICT','gold-plain','RING','CAST','1.234567890123456789','0.5001'),
            ($1,'G2',4,'CONFLICT','diamond-jewellery','DIA','CAST','99','0.333333333333333333'),
            ($1,'G3',4,'CONFLICT',NULL,'UNKNOWN','CAST','2.5','0'),
            ($1,'G4',4,'GOLD','gold-plain','NEW SOURCE','CAST','5','0'),
            ($1,'G5',4,'GOLD','gold-plain','INACTIVE','CAST','7','0'),
            ($1,'G6',8,'GOLD','gold-plain','RING','CAST','999','0'),
            ($1,'G7',9,'GOLD','gold-plain','RING','CAST','999','0')`, [date]);
        assert.deepEqual((await client.query('SELECT id,is_active FROM core.v_active_branches WHERE id=9')).rows, [{ id: 9, is_active: false }]);

        await t.test('readonly transaction retains roster/openings and never creates source names as norm products', async () => {
            let mode; const original = stockReadDb.query;
            stockReadDb.query = async (...args) => { mode = (await stockContext().client.query('SHOW transaction_read_only')).rows[0].transaction_read_only; return original(...args); };
            let result; try { result = await read(); } finally { stockReadDb.query = original; }
            assert.equal(mode, 'on'); assert.deepEqual(result.branches.map(branch => branch.id), [4, 5, 6, 7, 8, 10]);
            assert.equal(result.actuals[1][4], '1.234567890123456789'); assert.equal(result.actuals[1][5], null);
            assert.equal(result.actualStates[1][4].state, 'unverified'); assert.equal(result.actualStates[1][6].state, 'not_trading');
            assert.equal(result.actualStates[1][7].state, 'not_open'); assert.equal(result.actuals[1][8], null);
            const discovered = result.products.find(product => product.name === 'NEW SOURCE'); assert.equal(discovered.configured, false);
            assert.ok(!result.products.some(product => product.name === 'INACTIVE')); assert.equal(result.products.find(product => product.id === 2).is_hidden, true);
            assert.equal(result.products[0].id, 2); assert.equal(result.products.find(product => product.id === 1).stock_turn_divisor, 2);
            assert.equal((await client.query('SELECT COUNT(*)::integer AS n FROM inventory.stock_norm_products')).rows[0].n, 7);
        });
        await t.test('certified empty establishes zero; missing branches remain null', async () => {
            await proof(4); await proof(10); const result = await read();
            assert.equal(result.actuals[1][10], '0'); assert.equal(result.actuals[1][5], null); assert.equal(result.actuals[2][4], '0');
            assert.equal(result.actualStates[1][10].complete, true); assert.equal(result.coverage.complete, false);
        });
        await t.test('authoritative snapshot category prevents conflicting category-master double counting; Others retains null source bucket', async () => {
            const gold = await read(), diamond = await read('diamond-jewellery'), other = await read('others');
            assert.equal(gold.actuals[1][4], '1.234567890123456789');
            assert.equal(diamond.actuals[4][4], '0.333333333333333333'); assert.ok(!diamond.products.some(product => product.name === 'RING'));
            const unclassified = other.products.find(product => product.name === 'UNKNOWN'); assert.equal(other.actuals[unclassified.id][4], '2.5');
        });
        /* Audit of 5-Oct-2026: the JS name key used trim(), which also strips a tab or a
           no-break space, while SQL BTRIM strips spaces only. A POS name "RING<tab>" was
           then shown as a second RING row repeating RING's stock, and its own stock was lost. */
        await t.test('a POS name with a trailing tab or no-break space keeps its own row and never repeats a clean product', async () => {
            await client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_category,_main_category,"Product","MFG_Type","NW","Carat") VALUES
                ($1,'W1',4,'GOLD','gold-plain',$2,'CAST','3','0'),($1,'W2',4,'GOLD','gold-plain',$3,'CAST','0.75','0')`, [date, 'RING\t', 'NOSE PIN\u00a0']);
            try {
                const result = await read();
                assert.equal(result.actuals[1][4], '1.234567890123456789', 'RING keeps its own stock only');
                const tabbed = result.products.find(product => product.name === 'RING\t');
                const spaced = result.products.find(product => product.name === 'NOSE PIN\u00a0');
                assert.equal(tabbed?.configured, false); assert.equal(result.actuals[tabbed.id][4], '3', 'its own 3 g, not RING\'s');
                assert.equal(spaced?.configured, false); assert.equal(result.actuals[spaced.id][4], '0.75', 'its own stock, never a false 0');
            } finally {
                await client.query("DELETE FROM inventory.stock_snapshots WHERE _tag_id IN ('W1','W2')");
            }
        });
        await t.test('carats never fall back to grams and malformed known-group measurements remain unknown', async () => {
            await client.query('ALTER TABLE inventory.stock_snapshots RENAME COLUMN "Carat" TO "AbsentCarat"');
            const result = await read('diamond-jewellery'); assert.equal(result.actuals[4][4], null); assert.equal(result.meta.weightColumn, null); assert.equal(result.meta.unit, 'ct');
            await client.query('ALTER TABLE inventory.stock_snapshots RENAME COLUMN "AbsentCarat" TO "Carat"');
            await client.query('UPDATE inventory.stock_snapshots SET "NW"=$1 WHERE _tag_id=$2', ['malformed', 'G1']);
            const malformed = await read(); assert.equal(malformed.actuals[1][4], null); assert.equal(malformed.actualStates[1][4].state, 'measurement_unknown');
            await client.query('UPDATE inventory.stock_snapshots SET "NW"=$1 WHERE _tag_id=$2', ['1.234567890123456789', 'G1']);
        });
        await t.test('stored norm/average precision and explicit zero survive; missing norm/average stays not set', async () => {
            const result = await read(); assert.equal(result.norms[1][4], '4.123456789012345678'); assert.equal(result.autoNorms[1][4], '3.370370367037037034');
            assert.equal(result.autoNorms[5][4], null); assert.equal(result.autoNorms[1][5], null); assert.equal(result.autoNorms[6][4], '0'); assert.equal(result.norms[6][4], '0');
            /* PREMISE CHANGED OPENLY (5-Oct-2026, OWNER_DECISIONS batch 26): an MFG type now sums the
               slabs that have its target, as a product does. CAST has 2 pcs on slab 11 (1.123456789012345678)
               at showroom 4 and no target on the other three slabs: 2 × 1.123456789012345678, counted 1 of 4.
               A slab without a target is still never read as zero; it is left out and disclosed in the count. */
            const mfg = await read('gold-plain', { norm_type: 'mfg_type' });
            assert.equal(mfg.autoNorms[20][4], '2.246913578024691356');
            assert.deepEqual(mfg.autoNormSlabs[20][4], { counted: 1, total: 4 });
            assert.equal(mfg.autoNorms[20][5], null, 'no target at all: null, never 0');
            assert.deepEqual(mfg.autoNormSlabs[20][5], { counted: 0, total: 4 });
        });
        /* Partial-norm disclosure (24-Sep-2026): product-mode auto norms skip
           incomplete slabs, so each cell also reports counted / total slabs from
           the same SQL predicate as its value. Fixture rows are added and removed
           here so the other subtests see the original fixture. */
        await t.test('auto norm reports counted of total slabs; partial equals the complete slabs, none is null not 0', async () => {
            await client.query(`INSERT INTO inventory.stock_norm_products VALUES(40,'PARTIAL','gold-plain','product',NULL,TRUE,FALSE,5,NULL);
                INSERT INTO inventory.stock_norm_slabs VALUES(41,40,4),(42,40,10.5),(43,40,NULL),(44,40,2),(45,40,'NaN');
                INSERT INTO inventory.stock_norm_values VALUES(41,4,12),(42,4,2),(43,4,6),(45,4,1)`);
            try {
                const result = await read();
                // 5 slabs: 43 has no average, 44 has no piece target at showroom 4, 45's average is NaN.
                assert.deepEqual(result.autoNormSlabs[40][4], { counted: 2, total: 5 });
                assert.equal(result.autoNorms[40][4], '69.0', '12 × 4 + 2 × 10.5 - the complete slabs alone');
                // The JS mirror, fed the same rows, agrees on value and counts.
                const rows = (await client.query(`SELECT v.norm_pcs,s.avg_weight::text AS avg_weight FROM inventory.stock_norm_slabs s
                    LEFT JOIN inventory.stock_norm_values v ON v.slab_id=s.id AND v.branch_id=4 WHERE s.product_id=40`)).rows;
                assert.deepEqual(categoryProductAutoNormSlabs(rows), { value: '69.0', counted: 2, total: 5 });
                // No usable slab at all: null, never 0, and counted 0.
                assert.deepEqual(result.autoNormSlabs[40][5], { counted: 0, total: 5 }); assert.equal(result.autoNorms[40][5], null);
                assert.deepEqual(result.autoNormSlabs[5][4], { counted: 0, total: 1 }); assert.equal(result.autoNorms[5][4], null);
                // Every slab complete: complete. A real zero is counted and stays zero.
                assert.deepEqual(result.autoNormSlabs[1][4], { counted: 1, total: 1 });
                assert.deepEqual(result.autoNormSlabs[6][4], { counted: 1, total: 1 }); assert.equal(result.autoNorms[6][4], '0');
                // Unconfigured source names have no slabs: no counts.
                assert.equal(result.autoNormSlabs[result.products.find(product => product.name === 'NEW SOURCE').id][4], null);
                // Value and counts never disagree anywhere in the grid.
                for (const product of result.products) for (const branch of result.branches) {
                    const slabs = result.autoNormSlabs[product.id][branch.id], value = result.autoNorms[product.id][branch.id];
                    if (slabs) assert.equal(slabs.counted === 0, value === null, `${product.name}@${branch.id}`);
                    else assert.equal(value, null, `${product.name}@${branch.id}`);
                }
                // MFG mode (since 5-Oct-2026, batch 26) follows the same rule and reports its counts: PARTIAL's
                // five slabs carry no CAST target, so they add to the total only.
                const mfg = await read('gold-plain', { norm_type: 'mfg_type' });
                assert.equal(mfg.autoNorms[20][4], '2.246913578024691356'); assert.deepEqual(mfg.autoNormSlabs[20][4], { counted: 1, total: 9 });
            } finally {
                await client.query('DELETE FROM inventory.stock_norm_values WHERE slab_id BETWEEN 41 AND 45; DELETE FROM inventory.stock_norm_slabs WHERE product_id=40; DELETE FROM inventory.stock_norm_products WHERE id=40');
            }
        });
        /* Warehouse flag (24-Sep-2026): KHO's stock was counted as surplus against
           a zero selling norm. Each branch now carries sells; only an explicit
           FALSE is a warehouse, NULL stays a selling showroom. */
        await t.test('each branch carries a strict sells flag: explicit FALSE is a warehouse, NULL is not', async () => {
            const plain = await read();
            assert.ok(plain.branches.every(branch => branch.sells === true), 'the fixture view says TRUE for every showroom');
            await client.query(`CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since,
                CASE WHEN b.id=10 THEN FALSE WHEN b.id=5 THEN NULL ELSE TRUE END AS sells FROM core.branches b`);
            try {
                const result = await read(), sells = Object.fromEntries(result.branches.map(branch => [branch.id, branch.sells]));
                assert.deepEqual(sells, { 4: true, 5: true, 6: true, 7: true, 8: true, 10: false });
            } finally {
                await client.query('CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b');
            }
        });
        await t.test('previous FY observed signed values remain unverified; absent and pre-opening sales are unavailable', async () => {
            const result = await read(); assert.equal(result.sales[1][4].qty, '-2'); assert.equal(result.sales[1][4].netWeight, '-0.400000000000000001');
            assert.equal(result.sales[1][10], null); assert.equal(result.sales[1][8], null); assert.equal(result.meta.salesSource.completeness, 'unverified');
            assert.deepEqual(result.meta.salesRange, { from: '2025-04-01', to: '2026-03-31' });
        });
        await t.test('case-colliding configured names retain identities without double-counting source metrics', async () => {
            await client.query("INSERT INTO inventory.stock_norm_products VALUES(30,'ring','gold-plain','product',NULL,TRUE,FALSE,10,NULL)");
            const result = await read(); assert.equal(result.actuals[1][4], null); assert.equal(result.actuals[30][4], null);
            assert.equal(result.actualStates[1][4].state, 'ambiguous_name'); assert.equal(result.sales[1][4].qty, null);
            await client.query('DELETE FROM inventory.stock_norm_products WHERE id=30');
        });
        await t.test('actor and selected-showroom scope apply to every map and roster', async () => {
            const result = await read('gold-plain', { user: { role: 'inventory', branch_ids: [5] } });
            assert.deepEqual(result.branches.map(branch => branch.id), [5]); assert.deepEqual(Object.keys(result.actuals[1]), ['5']);
            assert.deepEqual(Object.keys(result.norms[1]), ['5']); assert.deepEqual(Object.keys(result.sales[1]), ['5']);
            const denied = await read('gold-plain', { user: { role: 'inventory', branch_ids: [5] }, branchCode: 'A' }); assert.equal(denied.branches.length, 0);
            await assert.rejects(read('gold-plain', { date: '2026-02-30' }), error => error.status === 400);
        });
        await t.test('required source query failures propagate instead of yielding successful empty metric maps', async () => {
            await client.query('ALTER TABLE inventory.stock_snapshots RENAME COLUMN _main_category TO _missing_category');
            await assert.rejects(read(), error => error.code === '42703');
            await client.query('ALTER TABLE inventory.stock_snapshots RENAME COLUMN _missing_category TO _main_category');
        });
        await t.test('one repeatable snapshot binds configuration, stock actuals and source metadata during concurrent change', async () => {
            let release, reached; const paused = new Promise(resolve => { reached = resolve; }), resume = new Promise(resolve => { release = resolve; });
            const original = stockReadDb.query;
            stockReadDb.query = async (...args) => { const value = await original(...args); if (String(args[0]).includes('FROM inventory.stock_norm_products p WHERE')) { reached(); await resume; } return value; };
            const pending = read(); await paused;
            try {
                await client.query("UPDATE inventory.stock_norm_values SET norm_pcs=8 WHERE slab_id=11 AND branch_id=4; UPDATE inventory.stock_snapshots SET \"NW\"='99' WHERE _tag_id='G1'");
                release(); const result = await pending; assert.equal(result.autoNorms[1][4], '3.370370367037037034'); assert.equal(result.actuals[1][4], '1.234567890123456789');
            } finally { release(); stockReadDb.query = original; }
            const current = await read(); assert.equal(current.actuals[1][4], '99'); assert.equal(current.autoNorms[1][4], '8.987654312098765424');
        });
        await t.test('legacy missing config fields/tables return explicit unavailable state without DDL or discovery inserts', async () => {
            await client.query('ALTER TABLE inventory.stock_norm_products DROP COLUMN stock_turn_divisor; ALTER TABLE inventory.stock_norm_slabs DROP COLUMN avg_weight; DROP TABLE inventory.stock_cat_norm_values');
            const result = await read(); assert.equal(result.products.find(product => product.id === 1).stock_turn_divisor, null);
            assert.equal(result.autoNorms[1][4], null); assert.equal(result.norms[1][4], null); assert.ok(result.meta.configuration.legacyDefaults.includes('stock_turn_divisor'));
            assert.equal((await client.query("SELECT to_regclass('inventory.stock_cat_norm_values') AS table")).rows[0].table, null);
            await client.query('DROP TABLE inventory.stock_norm_products');
            const unconfigured = await read(); assert.equal(unconfigured.meta.configuration.available, false); assert.ok(unconfigured.products.every(product => product.configured === false));
        });
    } finally { await pool.end(); await client.query('DROP SCHEMA inventory CASCADE;DROP SCHEMA core CASCADE;DROP SCHEMA audit CASCADE;DROP SCHEMA sales CASCADE'); await client.end(); }
});
