/* W3-02: norm grids report proven coverage with canonical columns, norm GETs
 * run read-only, slab writes refuse overlaps and stranded commitments, and the
 * norm schema consolidation migration is idempotent.
 *
 * Runs only against a newly created EMPTY loopback database named
 * sunaar_norm_grid_test_* (NORM_GRID_TEST_URL, with DB_* naming the same
 * database). The suite creates its own schemas and drops only those. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { EMPTY_STOCK_FINGERPRINT, STOCK_FINGERPRINT_VERSION, stockContentFingerprintSql } from '../src/services/stockSnapshotProof.service.js';
import { lockCapacityTx, republishScopeFromCertifiedSnapshotTx } from '../src/services/orderCapacity.service.js';
import { bulkCreateProducts, buildProductNormOveragesXlsx, buildProductNormShortagesXlsx, createSlab, getMfgTypeGrid, getProductGrid,
    getProductNormOverages, getProductNormShortages, listProducts, updateProduct, updateSlab } from '../src/services/norm.service.js';
import { readCategoryNormGrid } from '../src/services/categoryNormRead.service.js';
import { getNormGrid } from '../src/controllers/org.controller.js';

const disposable = await requireDisposableUrl('NORM_GRID_TEST_URL', /^sunaar_norm_grid_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => {
    if (!disposable.enabled) return;
    await pool.end();
    await disposable.close();
});

const istDay = (offsetDays) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offsetDays * 86400000));
const DATE = istDay(-1);
const TODAY = istDay(0);
const previousFyMid = (() => {
    const [year, month] = DATE.split('-').map(Number);
    const fyStart = (month >= 4 ? year : year - 1) - 1;
    return `${fyStart}-10-01`;
})();
const ADMIN = Object.freeze({ role: 'admin', account_type: 'admin', sub: 1, full_name: 'Admin QA', branch_ids: [] });
const MANAGER_E = Object.freeze({ role: 'manager', account_type: 'employee', sub: 9, full_name: 'Manager QA', branch_ids: [5] });
const INVENTORY = Object.freeze({ role: 'inventory', account_type: 'employee', sub: 7, full_name: 'Inventory QA', branch_ids: [1, 2, 3, 5] });
const WHY = 'W3-02 fixture change';
const MIGRATION = new URL('../db/migrations/2026_09_16_norm_schema_consolidation.sql', import.meta.url);

/* Legacy shape before the consolidation: slabs without avg_weight, nested and
   case-duplicated MFG types, and schema.sql's expression unique index. */
const FIXTURE_DDL = `CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA sales;
    CREATE TABLE core.branches(id integer PRIMARY KEY, code text NOT NULL, name text, city text, is_active boolean NOT NULL DEFAULT TRUE,
        opened_on date, active_since date, sells BOOLEAN NOT NULL DEFAULT TRUE);
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.city, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE
    CREATE TABLE inventory.stock_snapshots(id bigserial PRIMARY KEY, snapshot_date date NOT NULL, source text, created_at timestamptz NOT NULL DEFAULT NOW(),
        _tag_id text, _branch_code text, _branch_id integer, _category text, _main_category text, "Product" text, "MFG_Type" text, "NW" text, "Carat" text);
    CREATE TABLE inventory.stock_norm_products(id serial PRIMARY KEY, main_category varchar(40) NOT NULL, name varchar(120) NOT NULL,
        is_active boolean NOT NULL DEFAULT TRUE, sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT NOW(),
        updated_at timestamptz NOT NULL DEFAULT NOW(), is_hidden boolean NOT NULL DEFAULT FALSE, norm_type varchar(20) NOT NULL DEFAULT 'product',
        parent_product_id integer REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE, stock_turn_divisor integer);
    CREATE UNIQUE INDEX uq_norm_products_scope_name ON inventory.stock_norm_products (main_category, norm_type, COALESCE(parent_product_id, 0), name);
    CREATE TABLE inventory.stock_norm_slabs(id serial PRIMARY KEY, product_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
        min_weight numeric(12,3) NOT NULL, max_weight numeric(12,3) NOT NULL, sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT NOW(), updated_at timestamptz NOT NULL DEFAULT NOW(), CHECK (max_weight >= min_weight));
    CREATE TABLE inventory.stock_norm_values(id serial PRIMARY KEY, slab_id integer NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE CASCADE,
        branch_id integer NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE, norm_pcs integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT NOW(), UNIQUE (slab_id, branch_id));
    CREATE TABLE inventory.stock_norm_mfg_values(id serial PRIMARY KEY, slab_id integer NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE CASCADE,
        branch_id integer NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE, mfg_type_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
        norm_pcs integer NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT NOW(), UNIQUE (slab_id, branch_id, mfg_type_id));
    CREATE TABLE inventory.stock_cat_norm_values(id serial PRIMARY KEY, product_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
        branch_id integer NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE, norm_value numeric(14,3) NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT NOW(), updated_at timestamptz NOT NULL DEFAULT NOW(), UNIQUE (product_id, branch_id));
    -- Approved capacity tables, limited to the columns the norm guards and the
    -- capacity engine's scope stock count (republishScopeFromCertifiedSnapshotTx) read and write.
    CREATE TABLE inventory.order_capacity_scopes(id bigserial PRIMARY KEY, branch_id integer NOT NULL REFERENCES core.branches(id),
        norm_product_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE RESTRICT,
        norm_slab_id integer NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE RESTRICT,
        min_weight numeric(12,3) NOT NULL, max_weight numeric(12,3) NOT NULL, upper_inclusive boolean NOT NULL,
        state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','review_required','inactive')),
        stock_state text NOT NULL DEFAULT 'unavailable' CHECK (stock_state IN ('unavailable','incomplete','complete')),
        stock_product_column text, stock_measurement_column text, stock_product_value text, stock_category_value text,
        stock_pcs integer, stock_snapshot_date date, stock_as_of timestamptz, stock_valid_until timestamptz,
        stock_source_reference text, stock_snapshot_fingerprint text,
        updated_at timestamptz NOT NULL DEFAULT NOW(), UNIQUE (branch_id, norm_slab_id));
    CREATE TABLE inventory.vendor_product_norm_mappings(id bigserial PRIMARY KEY,
        norm_product_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE RESTRICT);
    CREATE TABLE inventory.order_commitments(id bigserial PRIMARY KEY, scope_id bigint NOT NULL REFERENCES inventory.order_capacity_scopes(id) ON DELETE RESTRICT,
        committed_pcs integer NOT NULL CHECK (committed_pcs > 0), cancelled_pcs integer NOT NULL DEFAULT 0, reflected_pcs integer NOT NULL DEFAULT 0,
        CHECK (cancelled_pcs + reflected_pcs <= committed_pcs));
    CREATE TABLE audit.stock_order_events(id bigserial PRIMARY KEY, event_type text NOT NULL, actor_type text NOT NULL, actor_id integer,
        order_id integer, scope_id bigint, reason text, before_state jsonb, after_state jsonb, created_at timestamptz NOT NULL DEFAULT NOW());
    CREATE TABLE sales.transactions(_branch_id integer, _main_category text, sale_date date, cat text, productcat text, mfg_type text,
        qty numeric, nw numeric, dmdwt numeric);`;

const FIXTURE_ROWS = `INSERT INTO core.branches(id, code, name, city, is_active, active_since) VALUES
        (1,'A','Proven','Fixture',TRUE,'2020-01-01'), (2,'B','Unproven','Fixture',TRUE,'2020-01-01'),
        (3,'N18','Opens today','Fixture',TRUE,'${TODAY}'), (4,'OLD','Closed','Fixture',FALSE,'2020-01-01'),
        (5,'E','Certified empty','Fixture',TRUE,'2020-01-01'), (6,'NEW','Registered','Fixture',TRUE,NULL);
    INSERT INTO inventory.stock_norm_products(id, main_category, name, norm_type, parent_product_id) VALUES
        (1,'gold-plain','RING','product',NULL), (2,'diamond-jewellery','DIA RING','product',NULL), (3,'gold-plain','CHAIN','product',NULL),
        (10,'gold-plain','CAST','mfg_type',1), (11,'gold-plain','Cast','mfg_type',3), (12,'gold-plain','CAST','mfg_type',3);
    SELECT setval(pg_get_serial_sequence('inventory.stock_norm_products','id'), 100);
    INSERT INTO inventory.stock_norm_slabs(id, product_id, min_weight, max_weight) VALUES
        (11,1,0,5), (12,1,5,10), (13,1,12,20), (21,2,0,1), (31,3,0,50);
    SELECT setval(pg_get_serial_sequence('inventory.stock_norm_slabs','id'), 100);
    INSERT INTO inventory.stock_norm_values(slab_id, branch_id, norm_pcs) VALUES (11,1,4), (12,1,1), (13,1,0), (12,2,3), (11,5,2), (21,1,1), (13,4,7);
    INSERT INTO inventory.stock_norm_mfg_values(slab_id, branch_id, mfg_type_id, norm_pcs, updated_at) VALUES
        (11,1,10,2,NOW() - INTERVAL '2 days'), (11,1,11,9,NOW()), (12,1,11,5,NOW() - INTERVAL '1 day'), (12,1,12,6,NOW());
    INSERT INTO inventory.stock_cat_norm_values(product_id, branch_id, norm_value) VALUES (12,5,1.5);`;

const STOCK_ROWS = [
    // [date, branch, tag, product, mfg, nw, carat, main]
    [DATE, 1, 'T1', 'RING', 'CAST', '4.999', null, 'gold-plain'],
    [DATE, 1, 'T2', 'RING', 'CAST', '5.000', null, 'gold-plain'],
    [DATE, 1, 'T3', 'RING', 'CAST', '20.000', null, 'gold-plain'],
    [DATE, 1, 'T4', 'RING', 'CAST', '11', null, 'gold-plain'],
    [DATE, 1, 'T5', 'RING', 'HANDMADE', '1', null, 'gold-plain'],
    [DATE, 1, 'T6', 'TOE RING', 'CAST', '2', null, 'gold-plain'],
    [DATE, 1, 'T7', 'DIA RING', 'CAST', '3', '0.5', 'diamond-jewellery'],
    [DATE, 2, 'T8', 'RING', 'CAST', '6', null, 'gold-plain'],
    [DATE, 3, 'T9', 'RING', 'CAST', '6', null, 'gold-plain'],
    [DATE, 4, 'T10', 'RING', 'CAST', '6', null, 'gold-plain'],
    [TODAY, 1, 'D1', 'RING', 'CAST', '4', null, 'gold-plain'],
    [TODAY, 1, 'D2', 'TOE RING', 'CAST', '2', null, 'gold-plain'],
];

const response = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return res; } };
    return { state, res };
};

test('owned PostgreSQL: norm coverage, read-only GETs, slab guards and idempotent norm migration', {
    skip: disposable.skip,
    timeout: 180000,
}, async (t) => {
    const db = disposable.pool;
    const count = async (sql, params) => Number((await db.query(sql, params)).rows[0].count);
    const publishProof = async (branchId, date, { asOf, validUntil }) => {
        const { rows: [facts] } = await db.query(`SELECT COUNT(*)::int AS pieces, ${stockContentFingerprintSql('ss')} AS fingerprint
            FROM inventory.stock_snapshots ss WHERE ss.snapshot_date = $1::date AND ss._branch_id = $2`, [date, branchId]);
        await db.query(`INSERT INTO audit.stock_order_events(event_type, actor_type, reason, after_state)
            VALUES ('capacity_stock_source_published', 'system', 'Fixture source proof', $1::jsonb)`, [JSON.stringify({
            branch_id: branchId, snapshot_date: date, complete: true, coverage_contract: 'sunaar.stock.v1',
            distinct_tags: facts.pieces, fingerprint: facts.pieces ? facts.fingerprint : EMPTY_STOCK_FINGERPRINT,
            fingerprint_version: STOCK_FINGERPRINT_VERSION, source_columns: { tag: '_tag_id', branch: '_branch_id', category: '_category' },
            as_of: asOf, valid_until: validUntil,
        })]);
    };
    try {
        await db.query(FIXTURE_DDL);
        await db.query(FIXTURE_ROWS);

        await t.test('the consolidation migration dedupes MFG types, adds the exact unique index and backfills averages once', async () => {
            const sql = await readFile(MIGRATION, 'utf8');
            await db.query(sql);
            await db.query(sql);
            assert.deepEqual((await db.query(`SELECT id, parent_product_id FROM inventory.stock_norm_products
                WHERE norm_type = 'mfg_type' ORDER BY id`)).rows, [{ id: 10, parent_product_id: null }]);
            assert.deepEqual((await db.query(`SELECT slab_id, norm_pcs FROM inventory.stock_norm_mfg_values
                WHERE branch_id = 1 ORDER BY slab_id`)).rows, [{ slab_id: 11, norm_pcs: 2 }, { slab_id: 12, norm_pcs: 6 }],
            'the kept cell stays, and the newest duplicate value moves to the kept MFG type');
            assert.equal(await count(`SELECT COUNT(*) FROM inventory.stock_norm_mfg_values WHERE mfg_type_id <> 10`), 0);
            assert.equal(await count(`SELECT COUNT(*) FROM inventory.stock_cat_norm_values WHERE product_id = 10 AND branch_id = 5`), 1);
            const indexes = (await db.query(`SELECT indexname, indexdef FROM pg_indexes
                WHERE schemaname = 'inventory' AND tablename = 'stock_norm_products' AND indexdef LIKE 'CREATE UNIQUE%' ORDER BY indexname`)).rows;
            assert.deepEqual(indexes.map((row) => row.indexname), ['stock_norm_products_pkey', 'uq_norm_products_scope_name', 'uq_norm_products_type_name'],
                'the expression index is never dropped and one exact-column index is added');
            assert.match(indexes[2].indexdef, /\(main_category, norm_type, name\)$/);
            assert.deepEqual((await db.query('SELECT id, avg_weight::text FROM inventory.stock_norm_slabs WHERE product_id = 1 ORDER BY id')).rows,
                [{ id: 11, avg_weight: '4.000' }, { id: 12, avg_weight: '8.000' }, { id: 13, avg_weight: '14.400' }]);
            assert.equal(await count(`SELECT COUNT(*) FROM inventory.stock_norm_migrations WHERE flag = 'backfill_avg_weight_v1'`), 1);
            await db.query('UPDATE inventory.stock_norm_slabs SET avg_weight = NULL WHERE id = 31');
            await db.query(sql);
            assert.equal((await db.query('SELECT avg_weight FROM inventory.stock_norm_slabs WHERE id = 31')).rows[0].avg_weight, null,
                'a NULL average after the one-time backfill is left alone');
            const bulk = await bulkCreateProducts({ main_category: 'gold-plain', names: ['CHAIN', 'ANKLET'], reason: WHY }, INVENTORY);
            assert.equal(bulk.added, 1, 'ON CONFLICT (main_category, norm_type, name) is inferable after the migration');
        });

        for (const [date, branch, tag, product, mfg, nw, carat, main] of STOCK_ROWS) {
            await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date, _tag_id, _branch_code, _branch_id, _category, _main_category,
                "Product", "MFG_Type", "NW", "Carat") VALUES ($1, $2, $3, $4, 'FIXTURE', $5, $6, $7, $8, $9)`,
            [date, tag, `C${branch}`, branch, main, product, mfg, nw, carat]);
        }
        await db.query(`INSERT INTO sales.transactions VALUES (1, 'gold-plain', $1, 'RING', '', 'CAST', 1, 6, 0)`, [previousFyMid]);
        const dayProof = { asOf: `${DATE}T06:00:00.000Z`, validUntil: `${DATE}T20:00:00.000Z` };
        await publishProof(1, DATE, dayProof);
        await publishProof(5, DATE, dayProof);

        await t.test('listProducts runs READ ONLY, inserts nothing and returns unconfigured names with string ids', async () => {
            const originalConnect = pool.connect;
            let readOnly = null;
            pool.connect = async () => {
                const client = await originalConnect.call(pool);
                return { release: (...args) => client.release(...args), query: async (...args) => {
                    const result = await client.query(...args);
                    if (/^BEGIN/.test(String(args[0]))) readOnly = (await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only;
                    return result;
                } };
            };
            const before = await count('SELECT COUNT(*) FROM inventory.stock_norm_products');
            let products;
            try { products = await listProducts({ main_category: 'gold-plain' }); } finally { pool.connect = originalConnect; }
            assert.equal(readOnly, 'on');
            assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_products'), before);
            const ring = products.find((row) => row.name === 'RING');
            assert.equal(ring.configured, true);
            assert.equal(ring.norm_total, 10, 'active showrooms count 4 + 1 + 0 + 3 + 2; the closed showroom\'s saved 7 does not');
            assert.equal(ring.actual_total, null, 'today has no proof, so the actual total is unknown');
            assert.equal(ring.actual_state, 'incomplete');
            const toe = products.find((row) => row.name === 'TOE RING');
            assert.equal(toe.configured, false);
            assert.equal(toe.id, 'unconfigured:product:TOE%20RING');
            assert.equal(Number.isSafeInteger(Number(toe.id)), false);
            const now = { asOf: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 86400000).toISOString() };
            for (const branch of [1, 2, 3, 5]) await publishProof(branch, TODAY, now);
            const complete = (await listProducts({ main_category: 'gold-plain' })).find((row) => row.name === 'RING');
            assert.equal(complete.actual_state, 'complete');
            assert.equal(complete.actual_total, 1);
        });

        await t.test('the product grid counts only proven showrooms with the capacity slab rule and reports gaps', async () => {
            const grid = await getProductGrid(1, DATE);
            assert.deepEqual(grid.branches.map((branch) => branch.code), ['A', 'B', 'E', 'N18', 'NEW'], 'the closed showroom is not in the roster');
            assert.deepEqual(grid.coverage, { 1: true, 2: false, 3: false, 5: true, 6: false });
            assert.deepEqual(grid.coverageStates, { 1: 'complete', 2: 'unverified', 3: 'not_open', 5: 'complete', 6: 'not_trading' });
            assert.equal(grid.actuals[11][1], 2, '4.999 and 1 fall in [0,5)');
            assert.equal(grid.actuals[12][1], 1, '5.000 falls in [5,10), not [0,5)');
            assert.equal(grid.actuals[13][1], 1, 'the top slab includes its maximum');
            assert.equal(grid.actuals[11][2], null, 'rows without proof are not actuals');
            assert.equal(grid.actuals[11][5], 0, 'certified empty stock is a measured zero');
            assert.equal(grid.actualsTotals.byBranch[1], 4);
            assert.equal(grid.actualsTotals.byBranch[2], null);
            assert.equal(grid.actualsTotals.grand, null);
            assert.deepEqual(grid.meta.slabGaps, [{ from: 10, to: 12 }]);
            assert.equal(grid.meta.topSlabId, 13);
            assert.equal(grid.meta.capacityRelevant, true);
            assert.deepEqual({ ...grid.meta.sourceCoverage, date: undefined },
                { date: undefined, expectedBranches: 3, coveredBranches: 3, completeBranches: 2, complete: false });
            assert.equal(grid.sales3m[12][1].qty, 1);
        });

        await t.test('grid actuals equal the capacity engine\'s own stock count for reviewed scopes on the same stock', async () => {
            /* Today's boundary pieces for showroom A: 10.000 and 11 fall in the
               [10,12) gap, 20.000 is the top slab's included maximum, 20.001 is
               above every slab. Today's source proof is republished to cover them. */
            const pieces = [['C1', '4.999'], ['C2', '5.000'], ['C3', '9.999'], ['C4', '10.000'], ['C5', '11'], ['C6', '12.000'], ['C7', '20.000'], ['C8', '20.001']];
            for (const [tag, nw] of pieces) {
                await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date, _tag_id, _branch_code, _branch_id, _category, _main_category,
                    "Product", "MFG_Type", "NW") VALUES ($1, $2, 'C1', 1, 'FIXTURE', 'gold-plain', 'RING', 'CAST', $3)`, [TODAY, tag, nw]);
            }
            await publishProof(1, TODAY, { asOf: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 86400000).toISOString() });
            /* Reviewed scopes as reviewCapacityScope stores them: the slab's bounds,
               upper_inclusive only for the top slab, and the canonical source columns. */
            const { rows: scopes } = await db.query(`INSERT INTO inventory.order_capacity_scopes
                    (branch_id, norm_product_id, norm_slab_id, min_weight, max_weight, upper_inclusive,
                     stock_product_column, stock_measurement_column, stock_product_value, stock_category_value)
                SELECT 1, s.product_id, s.id, s.min_weight, s.max_weight, s.max_weight = MAX(s.max_weight) OVER (),
                       'Product', 'NW', 'RING', 'gold-plain'
                  FROM inventory.stock_norm_slabs s WHERE s.product_id = 1
             RETURNING id, norm_slab_id, upper_inclusive`);
            const client = await db.connect();
            const capacity = {};
            try {
                assert.deepEqual(Object.fromEntries(scopes.map((scope) => [scope.norm_slab_id, scope.upper_inclusive])), { 11: false, 12: false, 13: true });
                await client.query('BEGIN');
                await lockCapacityTx(client);
                for (const scope of scopes) {
                    const counted = await republishScopeFromCertifiedSnapshotTx(client, { scopeId: scope.id, reason: WHY });
                    assert.equal(counted.republished, true, `scope for slab ${scope.norm_slab_id}: ${counted.code}`);
                    capacity[scope.norm_slab_id] = counted.stock_pcs;
                }
                await client.query('COMMIT');
            } catch (error) {
                await client.query('ROLLBACK').catch(() => {});
                throw error;
            } finally {
                client.release();
                await db.query('DELETE FROM inventory.order_capacity_scopes WHERE id = ANY($1::bigint[])', [scopes.map((scope) => scope.id)]);
            }
            assert.deepEqual(capacity, { 11: 2, 12: 2, 13: 2 }, '4 and 4.999 | 5.000 and 9.999 | 12.000 and 20.000');
            const grid = await getProductGrid(1, TODAY);
            assert.equal(grid.coverageStates[1], 'complete');
            assert.deepEqual(Object.fromEntries(grid.slabs.map((slab) => [slab.id, grid.actuals[slab.id][1]])), capacity,
                'the norm grid and the capacity engine count the same pieces per slab');
        });

        await t.test('a diamond product without a Carat column has unknown actuals and a warning, never grams', async () => {
            assert.equal((await getProductGrid(2, DATE)).actuals[21][1], 1);
            await db.query('ALTER TABLE inventory.stock_snapshots RENAME COLUMN "Carat" TO "CaratMissing"');
            try {
                const grid = await getProductGrid(2, DATE);
                assert.equal(grid.actuals[21][1], null);
                assert.equal(grid.coverageStates[1], 'source_field_missing');
                assert.equal(grid.meta.weightColumn, null);
                assert.equal(grid.meta.unit, 'ct');
                assert.ok(grid.meta.warnings.some((text) => /carat field is unavailable/.test(text)));
            } finally { await db.query('ALTER TABLE inventory.stock_snapshots RENAME COLUMN "CaratMissing" TO "Carat"'); }
        });

        await t.test('a failing grid query returns 500 instead of zeros', async () => {
            await db.query('ALTER TABLE inventory.stock_snapshots RENAME COLUMN _main_category TO _main_category_missing');
            const reply = response();
            const originalError = console.error;
            console.error = () => {};
            try { await getNormGrid({ user: ADMIN, params: { id: '1' }, query: { date: DATE } }, reply.res); } finally {
                console.error = originalError;
                await db.query('ALTER TABLE inventory.stock_snapshots RENAME COLUMN _main_category_missing TO _main_category');
            }
            assert.equal(reply.state.status, 500);
            assert.equal(reply.state.body.actuals, undefined);
        });

        await t.test('the MFG grid inserts nothing, lists unconfigured names and is monitoring-only', async () => {
            const before = await count('SELECT COUNT(*) FROM inventory.stock_norm_products');
            const grid = await getMfgTypeGrid(1, DATE);
            assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_products'), before);
            assert.deepEqual(grid.mfgTypes.map((mfg) => mfg.id), [10]);
            assert.deepEqual(grid.meta.unconfiguredMfgTypes, ['HANDMADE']);
            assert.equal(grid.meta.capacityRelevant, false);
            assert.deepEqual(grid.branches.map((branch) => branch.code), ['A', 'B', 'E', 'N18', 'NEW']);
            assert.equal(grid.actuals[10][11][1], 1);
            assert.equal(grid.actuals[10][12][1], 1);
            assert.equal(grid.actuals[10][11][2], null);
            assert.equal(grid.values[10][12][1], 6);
            assert.match(grid.revisions[10][12][1], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
            assert.equal(grid.coverage[2], false);
            const category = await readCategoryNormGrid({ main_category: 'gold-plain', norm_type: 'product', date: DATE, user: ADMIN });
            assert.equal(category.meta.capacityRelevant, false);
        });

        await t.test('the variance report uses proven showrooms open on the date and exports blank unknown values', async () => {
            const below = await getProductNormShortages({ user: ADMIN, cat: 'gold-plain', date: DATE });
            assert.deepEqual(below.rows.map((row) => [row.branchCode, row.slabId, row.actualPcs, row.shortagePcs]),
                [['A', 11, 2, 2], ['E', 11, 0, 2]]);
            assert.equal(below.coverage.eligibleShowrooms, 3, 'N18 opens after the date and NEW is not trading');
            assert.equal(below.coverage.coveredShowrooms, 2);
            assert.deepEqual(below.coverage.missingShowrooms, [{ branchId: 2, branchCode: 'B', branchName: 'Unproven', state: 'unverified' }]);
            assert.equal(below.coverage.complete, false);
            await db.query('UPDATE inventory.stock_norm_slabs SET avg_weight = NULL WHERE id = 11');
            try {
                const { buffer } = await buildProductNormShortagesXlsx({ user: ADMIN, cat: 'gold-plain', date: DATE });
                const workbook = XLSX.read(buffer, { type: 'buffer' });
                const details = XLSX.utils.sheet_to_json(workbook.Sheets['Below Norm'], { header: 1, raw: true });
                const normWeight = details[0].indexOf('Norm Weight (g)');
                assert.equal(details[1][normWeight], undefined, 'an unknown norm weight is a blank cell');
                /* W5-04: the below-norm column carries the Norm Coverage label. */
                assert.equal(details[1][details[0].indexOf('Physical Gap PCS (norm − stock)')], 2);
                assert.equal(details[0].includes('Shortage PCS'), false);
                const summary = new Map(XLSX.utils.sheet_to_json(workbook.Sheets.Summary, { header: 1, raw: true }));
                assert.equal(summary.get('Norm Weight (g)'), undefined);
                assert.equal(summary.get('Covered Showrooms'), 2);
            } finally { await db.query('UPDATE inventory.stock_norm_slabs SET avg_weight = 4 WHERE id = 11'); }
        });

        /* U053: the above-norm report in real SQL (moved from the retired
           normVariance PostgreSQL test). Showroom A's pieces on DATE: 1 and
           4.999 in slab 11 [0,5), 5.000 in slab 12 [5,10), 20.000 in the top
           slab 13 [12,20] whose maximum is included. With A's norms set to 2,
           0 and 0 for the run, the report must list slab 12 (5.000 counted in
           [5,10), explicit zero norm) and slab 13, and never slab 11 (2 = 2:
           strictly greater only). A legacy exact-weight slab (created before
           OQ-12 refused new zero-width slabs, U180) keeps counting. A product
           with stock but no norm value, and a showroom outside the viewer's
           scope, are not listed. */
        await t.test('the above-norm report: strict greater-than, explicit zero, slab boundaries, missing norm values, scope and its workbook', async () => {
            const { rows: [legacy] } = await db.query(`INSERT INTO inventory.stock_norm_products(main_category, name, norm_type)
                VALUES ('gold-plain', 'LEGACY PIN', 'product') RETURNING id`);
            const { rows: [legacySlab] } = await db.query(`INSERT INTO inventory.stock_norm_slabs(product_id, min_weight, max_weight, avg_weight)
                VALUES ($1, 15, 15, 15) RETURNING id`, [legacy.id]);
            await db.query('INSERT INTO inventory.stock_norm_values(slab_id, branch_id, norm_pcs) VALUES ($1, 1, 0)', [legacySlab.id]);
            for (const [tag, product, nw] of [['V1', 'LEGACY PIN', '15'], ['V2', 'CHAIN', '3']]) {
                await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date, _tag_id, _branch_code, _branch_id, _category, _main_category,
                    "Product", "MFG_Type", "NW") VALUES ($1, $2, 'C1', 1, 'FIXTURE', 'gold-plain', $3, 'CAST', $4)`, [DATE, tag, product, nw]);
            }
            await publishProof(1, DATE, dayProof);
            await db.query('UPDATE inventory.stock_norm_values SET norm_pcs = 2 WHERE slab_id = 11 AND branch_id = 1');
            await db.query('UPDATE inventory.stock_norm_values SET norm_pcs = 0 WHERE slab_id = 12 AND branch_id = 1');
            try {
                const above = await getProductNormOverages({ user: ADMIN, cat: 'gold-plain', date: DATE });
                const listed = above.rows.map((row) => [row.branchCode, row.slabId, row.normPcs, row.actualPcs, row.excessPcs])
                    .sort((left, right) => left[1] - right[1]);
                assert.deepEqual(listed, [['A', 12, 0, 1, 1], ['A', 13, 0, 1, 1], ['A', legacySlab.id, 0, 1, 1]],
                    '5.000 is in [5,10); 20.000 is in the top slab; a zero norm with one piece is listed with its excess');
                assert.equal(above.rows.some((row) => row.slabId === 11), false, 'actual PCS equal to the norm is not above it');
                assert.equal(above.rows.some((row) => row.productId === 3), false, 'stock without a norm value row never implies a zero norm');
                assert.equal(above.rows.some((row) => row.branchId === 2 || row.branchId === 3), false, 'unproven and not-yet-open showrooms are not listed');
                assert.equal(above.total, 3);
                assert.equal(above.perPage, PAGINATION_PAGE_SIZE);
                assert.equal(above.summary.excessPcs, 3);
                assert.equal(above.coverage.coveredShowrooms, 2);

                const scoped = await getProductNormOverages({ user: MANAGER_E, cat: 'gold-plain', date: DATE });
                assert.equal(scoped.total, 0, 'showroom A is outside a showroom-E manager\'s scope');
                assert.deepEqual(scoped.rows, []);
                assert.equal(scoped.coverage.eligibleShowrooms, 1);

                const exported = await buildProductNormOveragesXlsx({ user: ADMIN, cat: 'gold-plain', date: DATE });
                assert.equal(exported.filename, `above-norm-gold-plain-${DATE}.xlsx`);
                const workbook = XLSX.read(exported.buffer, { type: 'buffer' });
                assert.deepEqual(workbook.SheetNames, ['Report info', 'Summary', 'Above Norm', 'By Showroom']);
                const details = XLSX.utils.sheet_to_json(workbook.Sheets['Above Norm'], { header: 1, raw: true });
                const excess = details[0].indexOf('Excess PCS');
                assert.ok(excess >= 0);
                assert.deepEqual(details.slice(1).map((row) => row[excess]), [1, 1, 1]);
                assert.equal(details[0].includes('Shortage PCS'), false);
            } finally {
                await db.query('UPDATE inventory.stock_norm_values SET norm_pcs = 4 WHERE slab_id = 11 AND branch_id = 1');
                await db.query('UPDATE inventory.stock_norm_values SET norm_pcs = 1 WHERE slab_id = 12 AND branch_id = 1');
            }
        });

        await t.test('slab overlaps are refused with the database unchanged; commitments block a range change', async () => {
            await assert.rejects(createSlab({ product_id: 1, min_weight: 4, max_weight: 6, avg_weight: 5, reason: WHY }, INVENTORY),
                (error) => error.status === 409 && error.code === 'NORM_SLAB_OVERLAP' && error.details.conflicting_slab_ids.join() === '11,12');
            await assert.rejects(createSlab({ product_id: 1, min_weight: 8, max_weight: 8, reason: WHY }, INVENTORY),
                (error) => error.status === 422 && error.code === 'NORM_SLAB_ZERO_WIDTH');
            assert.equal(await count('SELECT COUNT(*) FROM inventory.stock_norm_slabs WHERE product_id = 1'), 3);

            const { rows: [scope] } = await db.query(`INSERT INTO inventory.order_capacity_scopes
                (branch_id, norm_product_id, norm_slab_id, min_weight, max_weight, upper_inclusive, stock_state)
                VALUES (1, 1, 12, 5, 10, FALSE, 'unavailable') RETURNING id`);
            const { rows: [commitment] } = await db.query(`INSERT INTO inventory.order_commitments(scope_id, committed_pcs) VALUES ($1, 20) RETURNING id`, [scope.id]);
            await assert.rejects(updateSlab(12, { max_weight: 11, reason: WHY }, INVENTORY), (error) => error.status === 409
                && error.code === 'NORM_SLAB_HAS_OBLIGATIONS'
                && JSON.stringify(error.details) === JSON.stringify({ scopes: [{ scope_id: Number(scope.id), outstanding_pcs: 20 }] }));
            assert.deepEqual((await db.query('SELECT min_weight::text, max_weight::text FROM inventory.stock_norm_slabs WHERE id = 12')).rows,
                [{ min_weight: '5.000', max_weight: '10.000' }]);
            assert.equal((await db.query('SELECT state FROM inventory.order_capacity_scopes WHERE id = $1', [scope.id])).rows[0].state, 'active');

            await db.query('UPDATE inventory.order_commitments SET cancelled_pcs = committed_pcs WHERE id = $1', [commitment.id]);
            const updated = await updateSlab(12, { max_weight: 11, reason: WHY }, INVENTORY);
            assert.equal(Number(updated.max_weight), 11);
            assert.deepEqual((await db.query('SELECT state, stock_state FROM inventory.order_capacity_scopes WHERE id = $1', [scope.id])).rows,
                [{ state: 'review_required', stock_state: 'unavailable' }]);
            const event = (await db.query(`SELECT after_state FROM audit.stock_order_events WHERE event_type = 'norm_slab_changed' ORDER BY id DESC LIMIT 1`)).rows[0];
            assert.deepEqual(event.after_state.review_required_scope_ids, [Number(scope.id)]);

            const { rows: [topScope] } = await db.query(`INSERT INTO inventory.order_capacity_scopes
                (branch_id, norm_product_id, norm_slab_id, min_weight, max_weight, upper_inclusive) VALUES (5, 1, 13, 12, 20, TRUE) RETURNING id`);
            await db.query('INSERT INTO inventory.order_commitments(scope_id, committed_pcs) VALUES ($1, 3)', [topScope.id]);
            await assert.rejects(updateProduct(1, { name: 'RING RENAMED', reason: WHY }, INVENTORY),
                (error) => error.status === 409 && error.code === 'NORM_PRODUCT_HAS_OBLIGATIONS');
            assert.equal((await db.query('SELECT name FROM inventory.stock_norm_products WHERE id = 1')).rows[0].name, 'RING');
        });
    } finally {
        await db.query('DROP SCHEMA IF EXISTS sales, audit, vendors, inventory, core CASCADE');
    }
});
