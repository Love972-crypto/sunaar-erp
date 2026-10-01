/* W5-04: norm coverage (RCPT-05), grid capacity rows and above-norm exposure
 * (STOCK-13).
 *
 * The first tests need no database: route guards and input refusals that
 * happen before any connection. The PostgreSQL test runs only against a newly
 * created EMPTY loopback database named sunaar_norm_coverage_test_*
 * (NORM_COVERAGE_TEST_URL, with DB_* naming the same database). It creates its
 * own schemas and drops only those. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { EMPTY_STOCK_FINGERPRINT, STOCK_FINGERPRINT_VERSION, stockContentFingerprintSql } from '../src/services/stockSnapshotProof.service.js';
import { buildNormCoverageXlsx, getNormCoverage, NORM_COVERAGE_DETAIL_HEADERS } from '../src/services/normCoverage.service.js';
import {
    buildProductNormOveragesXlsx, buildProductNormShortagesXlsx, getNormGridCapacity, getProductGrid,
    getProductNormOverages, upsertValues,
} from '../src/services/norm.service.js';
import stockRouter from '../src/routes/stock.routes.js';

const disposable = await requireDisposableUrl('NORM_COVERAGE_TEST_URL', /^sunaar_norm_coverage_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => {
    await pool.end().catch(() => {});
    await disposable.close();
});

const istDay = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date);
const TODAY = istDay(new Date());
const YESTERDAY = istDay(new Date(Date.now() - 86400000));
const FUTURE = istDay(new Date(Date.now() + 30 * 86400000));
const ADMIN = Object.freeze({ role: 'admin', account_type: 'admin', sub: 1, full_name: 'Admin QA', branch_ids: [] });
const MANAGER_B = Object.freeze({ role: 'branch_manager', account_type: 'employee', sub: 21, full_name: 'Manager B', branch_ids: [2] });
const WHY = 'W5-04 fixture norm change';

test('norm coverage routes use the order drawer roles and declare literal paths first', () => {
    const callGuard = (guard, role) => {
        let nextCalled = false;
        const result = { status: 200 };
        const response = { status(code) { result.status = code; return this; }, json() { return this; } };
        guard({ user: { role } }, response, () => { nextCalled = true; });
        return { ...result, nextCalled };
    };
    const paths = stockRouter.stack.map((layer) => layer.route?.path).filter(Boolean);
    for (const path of ['/norm-coverage', '/norm-coverage/export.xlsx', '/norm-coverage/products/:productId/capacity']) {
        const layer = stockRouter.stack.find((candidate) => candidate.route?.path === path);
        assert.ok(layer, `${path} is registered`);
        const guard = layer.route.stack[0].handle;
        assert.equal(callGuard(guard, 'user').status, 403, `${path} refuses the bottom-tier user role`);
        assert.equal(callGuard(guard, 'vendor').status, 403);
        for (const role of ['inventory', 'branch_manager', 'manager', 'floor_manager', 'admin', 'super_admin']) {
            assert.equal(callGuard(guard, role).nextCalled, true, `${path} admits ${role}`);
        }
    }
    assert.ok(paths.indexOf('/norm-coverage/export.xlsx') < paths.indexOf('/norm-coverage'));
    assert.ok(paths.indexOf('/norm-coverage/products/:productId/capacity') < paths.indexOf('/norm-coverage'));
});

test('norm coverage refuses roles, foreign showrooms and bad filters before reading anything', async () => {
    const originalConnect = pool.connect;
    pool.connect = async () => { throw new Error('norm coverage must refuse before connecting'); };
    try {
        await assert.rejects(getNormCoverage({}, { role: 'user', branch_ids: [2] }), (error) => error.status === 403 && error.code === 'NORM_COVERAGE_FORBIDDEN');
        await assert.rejects(getNormCoverage({}, { role: 'manager', branch_ids: [] }), (error) => error.status === 403 && error.code === 'NO_SHOWROOM_SCOPE');
        await assert.rejects(getNormCoverage({ branch_ids: '1,2' }, MANAGER_B),
            (error) => error.status === 403 && error.code === 'NORM_BRANCH_FORBIDDEN' && error.details.branch_ids.join() === '1');
        await assert.rejects(getNormCoverage({ data_health: 'fine' }, ADMIN), (error) => error.status === 400 && error.code === 'INVALID_FILTER');
        await assert.rejects(getNormCoverage({ main_category: 'silver' }, ADMIN), (error) => error.status === 400 && error.code === 'INVALID_CATEGORY');
        await assert.rejects(getNormCoverage({ branch_ids: '1,x' }, ADMIN), (error) => error.status === 400 && error.code === 'INVALID_BRANCH');
        await assert.rejects(getNormCoverage({ over_norm_only: 'maybe' }, ADMIN), (error) => error.status === 400);
        await assert.rejects(getNormCoverage({ page: '0' }, ADMIN), (error) => error.status === 400 && error.code === 'INVALID_PAGE');
        await assert.rejects(getNormGridCapacity(1, { role: 'user', branch_ids: [2] }), (error) => error.status === 403);
    } finally { pool.connect = originalConnect; }
});

/* Production-shaped subsets. The capacity tables are copied column for column
   from db/migrations/2026_09_13_order_capacity.sql. */
const FIXTURE_DDL = `CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA sales;
    CREATE TABLE core.branches(id integer PRIMARY KEY, code text NOT NULL, name text, city text, is_active boolean NOT NULL DEFAULT TRUE,
        opened_on date, active_since date, sells BOOLEAN NOT NULL DEFAULT TRUE);
    CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.city, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE
    CREATE TABLE inventory.stock_snapshots(id bigserial PRIMARY KEY, snapshot_date date NOT NULL, source text, created_at timestamptz NOT NULL DEFAULT NOW(),
        _tag_id text, _branch_code text, _branch_id integer, _category text, _main_category text, "Product" text, "MFG_Type" text, "NW" text, "Carat" text);
    CREATE TABLE inventory.stock_norm_products(id integer PRIMARY KEY, main_category varchar(40) NOT NULL, name varchar(120) NOT NULL,
        is_active boolean NOT NULL DEFAULT TRUE, sort_order integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT NOW(),
        updated_at timestamptz NOT NULL DEFAULT NOW(), is_hidden boolean NOT NULL DEFAULT FALSE, norm_type varchar(20) NOT NULL DEFAULT 'product',
        parent_product_id integer REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE, stock_turn_divisor integer,
        UNIQUE (main_category, norm_type, name));
    CREATE TABLE inventory.stock_norm_slabs(id integer PRIMARY KEY, product_id integer NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
        min_weight numeric(12,3) NOT NULL, max_weight numeric(12,3) NOT NULL, sort_order integer NOT NULL DEFAULT 0, avg_weight numeric(14,3),
        created_at timestamptz NOT NULL DEFAULT NOW(), updated_at timestamptz NOT NULL DEFAULT NOW(), CHECK (max_weight >= min_weight));
    CREATE TABLE inventory.stock_norm_values(id serial PRIMARY KEY, slab_id integer NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE CASCADE,
        branch_id integer NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE, norm_pcs integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT NOW(), UNIQUE (slab_id, branch_id));
    CREATE TABLE vendors.accounts(id integer PRIMARY KEY, is_active boolean NOT NULL DEFAULT TRUE, vendor_name text NOT NULL DEFAULT 'Fixture Vendor',
        contact_person text, main_categories text[] NOT NULL DEFAULT ARRAY[]::text[]);
    CREATE TABLE vendors.products(id integer PRIMARY KEY, vendor_id integer NOT NULL REFERENCES vendors.accounts(id), name text NOT NULL DEFAULT 'Fixture Item',
        vendor_tag_id text, master_category text, gross_weight numeric, net_weight numeric(12,3), diamond_carat numeric(12,3),
        status text NOT NULL DEFAULT 'approved', stock_pcs integer);
    CREATE TABLE vendors.orders(id integer PRIMARY KEY, vendor_id integer REFERENCES vendors.accounts(id), branch_id integer, order_type text,
        status text NOT NULL, submitted_at timestamptz);
    CREATE TABLE vendors.order_items(id integer PRIMARY KEY, order_id integer NOT NULL REFERENCES vendors.orders(id), product_id integer, quantity integer,
        snapshot_net_weight numeric(12,3), snapshot_diamond_carat numeric(12,3), snapshot_master_category text, snapshot_vendor_tag_id text);
    CREATE TABLE inventory.order_capacity_scopes(id BIGSERIAL PRIMARY KEY,
        branch_id INTEGER NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
        norm_product_id INTEGER NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE RESTRICT,
        norm_slab_id INTEGER NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE RESTRICT,
        measurement_basis TEXT NOT NULL CHECK (measurement_basis IN ('net_weight_g', 'diamond_carat')),
        min_weight NUMERIC(12,3) NOT NULL CHECK (min_weight >= 0), max_weight NUMERIC(12,3) NOT NULL CHECK (max_weight >= min_weight),
        upper_inclusive BOOLEAN NOT NULL, stock_product_column TEXT NOT NULL,
        stock_product_value TEXT NOT NULL CHECK (BTRIM(stock_product_value) <> ''), stock_measurement_column TEXT NOT NULL,
        stock_category_value TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','review_required','inactive')),
        reviewed_by_type TEXT NOT NULL, reviewed_by_id INTEGER NOT NULL, review_reason TEXT NOT NULL, reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        stock_state TEXT NOT NULL DEFAULT 'unavailable' CHECK (stock_state IN ('unavailable','incomplete','complete')),
        stock_pcs INTEGER CHECK (stock_pcs >= 0), stock_snapshot_date DATE, stock_as_of TIMESTAMPTZ, stock_valid_until TIMESTAMPTZ,
        stock_source_reference TEXT, stock_snapshot_fingerprint TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (branch_id, norm_slab_id),
        CHECK (stock_state <> 'complete' OR (stock_pcs IS NOT NULL AND stock_snapshot_date IS NOT NULL
            AND stock_as_of IS NOT NULL AND stock_valid_until > stock_as_of
            AND stock_source_reference IS NOT NULL AND stock_snapshot_fingerprint IS NOT NULL)));
    CREATE TABLE inventory.vendor_product_norm_mappings(id BIGSERIAL PRIMARY KEY,
        vendor_id INTEGER NOT NULL REFERENCES vendors.accounts(id) ON DELETE RESTRICT,
        vendor_product_id INTEGER REFERENCES vendors.products(id) ON DELETE RESTRICT, replacement_product_code TEXT,
        norm_product_id INTEGER NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE RESTRICT,
        is_active BOOLEAN NOT NULL DEFAULT TRUE, reviewed_by_type TEXT NOT NULL, reviewed_by_id INTEGER NOT NULL, review_reason TEXT NOT NULL,
        reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK ((vendor_product_id IS NOT NULL AND replacement_product_code IS NULL)
            OR (vendor_product_id IS NULL AND NULLIF(BTRIM(replacement_product_code),'') IS NOT NULL)));
    CREATE TABLE inventory.order_commitments(id BIGSERIAL PRIMARY KEY,
        order_id INTEGER NOT NULL REFERENCES vendors.orders(id) ON DELETE RESTRICT,
        order_line_id INTEGER NOT NULL UNIQUE REFERENCES vendors.order_items(id) ON DELETE RESTRICT,
        scope_id BIGINT NOT NULL REFERENCES inventory.order_capacity_scopes(id) ON DELETE RESTRICT,
        mapping_id BIGINT NOT NULL REFERENCES inventory.vendor_product_norm_mappings(id) ON DELETE RESTRICT,
        committed_pcs INTEGER NOT NULL CHECK (committed_pcs > 0), cancelled_pcs INTEGER NOT NULL DEFAULT 0 CHECK (cancelled_pcs >= 0),
        reflected_pcs INTEGER NOT NULL DEFAULT 0 CHECK (reflected_pcs >= 0), baseline_stock_tag_ids TEXT[], baseline_source_reference TEXT,
        baseline_snapshot_fingerprint TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CHECK (cancelled_pcs + reflected_pcs <= committed_pcs));
    CREATE TABLE audit.stock_order_events(id BIGSERIAL PRIMARY KEY, event_type TEXT NOT NULL, actor_type TEXT NOT NULL, actor_id INTEGER,
        order_id INTEGER REFERENCES vendors.orders(id) ON DELETE RESTRICT,
        scope_id BIGINT REFERENCES inventory.order_capacity_scopes(id) ON DELETE RESTRICT,
        reason TEXT, before_state JSONB, after_state JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
    CREATE INDEX IF NOT EXISTS idx_stock_order_events_slab_history
        ON audit.stock_order_events (event_type, (COALESCE(after_state->>'slab_id', before_state->>'slab_id')));
    CREATE TABLE sales.transactions(_branch_id integer, _main_category text, sale_date date, cat text, productcat text, mfg_type text,
        qty numeric, nw numeric, dmdwt numeric);`;

/* A: trading and proven today. B: trading, no stock publication. N18: registered,
   opens in 30 days. OLD: deactivated. */
const FIXTURE_ROWS = `INSERT INTO core.branches(id, code, name, city, is_active, active_since) VALUES
        (1, 'A', 'Alpha', 'Fixture', TRUE, '2020-01-01'), (2, 'B', 'Beta', 'Fixture', TRUE, '2020-01-01'),
        (3, 'N18', 'Opens later', 'Fixture', TRUE, '${FUTURE}'), (4, 'OLD', 'Closed', 'Fixture', FALSE, '2020-01-01');
    INSERT INTO inventory.stock_norm_products(id, main_category, name, sort_order, is_active, norm_type) VALUES
        (1, 'gold-plain', 'RING', 1, TRUE, 'product'), (2, 'gold-plain', 'CHAIN', 2, TRUE, 'product'),
        (3, 'gold-plain', 'RETIRED', 3, FALSE, 'product'), (4, 'gold-plain', 'CAST', 4, TRUE, 'mfg_type'),
        (5, 'diamond-jewellery', 'DIA RING', 1, TRUE, 'product'), (6, 'gold-plain', 'BANGLE', 5, TRUE, 'product');
    INSERT INTO inventory.stock_norm_slabs(id, product_id, min_weight, max_weight, avg_weight) VALUES
        (11, 1, 2, 4, 3), (12, 1, 4, 6, 5), (13, 1, 6, 8, 7), (14, 1, 8, 12, 10), (15, 1, 12, 16, 14),
        (21, 2, 0, 10, 5), (22, 2, 10, 20, 15), (23, 2, 20, 30, 25), (24, 2, 30, 40, 35),
        (31, 3, 0, 5, 2), (51, 5, 0, 1, 0.5), (61, 6, 10, 20, 15);
    INSERT INTO inventory.stock_norm_values(slab_id, branch_id, norm_pcs) VALUES
        (12, 1, 100), (13, 1, 0), (14, 1, 40), (15, 1, 10), (21, 1, 20), (61, 1, 80), (12, 2, 50), (12, 3, 5), (12, 4, 9), (31, 1, 7);
    INSERT INTO vendors.accounts(id, is_active) VALUES (2, TRUE);
    INSERT INTO vendors.products(id, vendor_id, master_category, net_weight, status, stock_pcs) VALUES
        (3, 2, 'gold-plain', 5, 'approved', 20), (4, 2, 'gold-plain', 25, 'approved', 5),
        (5, 2, 'gold-plain', 5, 'approved', 10), (7, 2, 'gold-plain', 15, 'approved', 40);
    INSERT INTO inventory.vendor_product_norm_mappings(id, vendor_id, vendor_product_id, norm_product_id, reviewed_by_type, reviewed_by_id, review_reason) VALUES
        (9, 2, 3, 1, 'admin', 1, 'Fixture'), (10, 2, 4, 2, 'admin', 1, 'Fixture'),
        (11, 2, 5, 2, 'admin', 1, 'Fixture'), (12, 2, 7, 6, 'admin', 1, 'Fixture');
    INSERT INTO vendors.orders(id, vendor_id, branch_id, order_type, status, submitted_at) VALUES
        (1, 2, 1, 'catalog', 'sent_to_vendor', NOW()), (2, 2, 1, 'catalog', 'completed', NOW()),
        (3, 2, 1, 'catalog', 'confirmed_by_vendor', NOW()), (4, 2, 1, 'catalog', 'dispatched', NOW()),
        (5, 2, 1, 'catalog', 'cancelled_by_manager', NOW());
    INSERT INTO vendors.order_items(id, order_id, product_id, quantity, snapshot_net_weight, snapshot_master_category, snapshot_vendor_tag_id) VALUES
        (1001, 1, 3, 15, 5, 'gold-plain', 'R-1'), (1002, 2, 3, 5, 5, 'gold-plain', 'R-1'), (1003, 3, 5, 6, 5, 'gold-plain', 'C-1'),
        (1004, 4, 7, 30, 15, 'gold-plain', 'B-1'), (1005, 5, 3, 8, 5, 'gold-plain', 'R-1');`;

test('owned PostgreSQL: norm coverage, grid capacity rows and above-norm exposure', {
    skip: disposable.skip,
    timeout: 180000,
}, async (t) => {
    const db = disposable.pool;
    const scope = async ({ id, branch, product, slab, min, max, top = false, source, stock = null }) => {
        const asOf = stock?.asOf ?? null;
        await db.query(`INSERT INTO inventory.order_capacity_scopes(id, branch_id, norm_product_id, norm_slab_id, measurement_basis, min_weight, max_weight,
                upper_inclusive, stock_product_column, stock_product_value, stock_measurement_column, stock_category_value,
                reviewed_by_type, reviewed_by_id, review_reason, stock_state, stock_pcs, stock_snapshot_date, stock_as_of, stock_valid_until,
                stock_source_reference, stock_snapshot_fingerprint)
            VALUES ($1, $2, $3, $4, 'net_weight_g', $5, $6, $7, 'Product', $8, 'NW', 'gold-plain', 'admin', 1, 'Fixture review',
                $9, $10, $11::date, $12::timestamptz, $13::timestamptz, $14, $15)`,
        [id, branch, product, slab, min, max, top, source, stock?.state ?? 'unavailable', stock?.pcs ?? null,
            asOf ? istDay(asOf) : null, asOf ? asOf.toISOString() : null, stock?.validUntil ? stock.validUntil.toISOString() : null,
            stock?.state === 'complete' ? 'fixture-source' : null, stock?.state === 'complete' ? 'fixture-fingerprint' : null]);
    };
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
    const byKey = (report) => new Map(report.rows.map((row) => [row._key, row]));

    try {
        await db.query(FIXTURE_DDL);
        await db.query(FIXTURE_ROWS);
        const now = Date.now();
        const fresh = { state: 'complete', asOf: new Date(now - 60000), validUntil: new Date(now + 86400000) };
        await scope({ id: 101, branch: 1, product: 1, slab: 12, min: 4, max: 6, source: 'RING', stock: { ...fresh, pcs: 70 } });
        await scope({ id: 102, branch: 1, product: 1, slab: 11, min: 2, max: 4, source: 'RING', stock: { ...fresh, pcs: 5 } });
        await scope({ id: 103, branch: 1, product: 1, slab: 13, min: 6, max: 8, source: 'RING', stock: { ...fresh, pcs: 3 } });
        await scope({ id: 104, branch: 1, product: 1, slab: 14, min: 8, max: 12, source: 'RING',
            stock: { state: 'complete', pcs: 30, asOf: new Date(now - 2 * 86400000), validUntil: new Date(now - 86400000) } });
        await scope({ id: 105, branch: 1, product: 2, slab: 21, min: 0, max: 10, source: 'CHAIN', stock: { ...fresh, pcs: 18 } });
        await scope({ id: 106, branch: 2, product: 1, slab: 12, min: 4, max: 6, source: 'RING' });
        await scope({ id: 107, branch: 1, product: 6, slab: 61, min: 10, max: 20, top: true, source: 'BANGLE', stock: { ...fresh, pcs: 60 } });
        await db.query(`INSERT INTO inventory.order_commitments(order_id, order_line_id, scope_id, mapping_id, committed_pcs, cancelled_pcs) VALUES
            (1, 1001, 101, 9, 15, 0), (2, 1002, 101, 9, 5, 0), (3, 1003, 105, 11, 6, 0), (4, 1004, 107, 12, 30, 0), (5, 1005, 101, 9, 8, 8)`);
        /* Today's stock for showroom A: 60 bangles at 15 g and 12 rings at 13 g,
           with a matching source publication. Showroom B has none. */
        await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date, _tag_id, _branch_code, _branch_id, _category, _main_category, "Product", "NW")
            SELECT $1::date, 'BG-' || n, 'A', 1, 'FIXTURE', 'gold-plain', 'BANGLE', '15' FROM generate_series(1, 60) n
            UNION ALL
            SELECT $1::date, 'RG-' || n, 'A', 1, 'FIXTURE', 'gold-plain', 'RING', '13' FROM generate_series(1, 12) n`, [TODAY]);
        await publishProof(1, TODAY, { asOf: new Date(now - 1000).toISOString(), validUntil: new Date(now + 86400000).toISOString() });
        await db.query(`INSERT INTO audit.stock_order_events(event_type, actor_type, actor_id, scope_id, reason, before_state, after_state, created_at)
            VALUES ('norm_value_changed', 'admin', 3, 101, 'Earlier fixture change', '{"slab_id":12,"branch_id":1,"norm_pcs":90}'::jsonb,
                    '{"slab_id":12,"branch_id":1,"norm_pcs":100,"actor_name":"Earlier QA","actor_role":"admin"}'::jsonb, NOW() - INTERVAL '3 days')`);

        await t.test('norm 100, stock 70 and commitments 20 (5 completed) give gap 30, allowance 10 in one READ ONLY snapshot', async () => {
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
            let report;
            try { report = await getNormCoverage({ main_category: 'gold-plain' }, ADMIN); } finally { pool.connect = originalConnect; }
            assert.equal(readOnly, 'on');
            const ready = byKey(report).get('1:12');
            assert.deepEqual({
                norm: ready.norm_pcs, stock: ready.stock_pcs, incoming: ready.active_commitment_pcs, completed: ready.completed_unverified_pcs,
                gap: ready.physical_gap_pcs, allowance: ready.orderable_allowance_pcs, over: ready.over_norm_pcs, vendors: ready.matching_vendor_items,
                health: ready.data_health, decision: ready.decision_state, code: ready.blocking_code, complete: ready.commitments_complete,
            }, { norm: 100, stock: 70, incoming: 20, completed: 5, gap: 30, allowance: 10, over: 0, vendors: 1,
                health: 'ready', decision: 'ready', code: null, complete: true },
            'the cancelled 8 pcs do not count; the completed 5 pcs still count as incoming');
            assert.deepEqual(ready.slab, { min: 4, max: 6, upper_inclusive: false, basis: 'net_weight_g' });
            assert.equal(ready.norm_state, 'configured');
            assert.equal(ready.stock_state, 'complete');
            assert.equal(ready.source_coverage_state, 'complete');
        });

        await t.test('missing, zero, stale, unreviewed and unverified cells stay unknown with their blocking codes', async () => {
            const rows = byKey(await getNormCoverage({ main_category: 'gold-plain' }, ADMIN));
            const missing = rows.get('1:11');
            assert.deepEqual([missing.norm_state, missing.norm_pcs, missing.orderable_allowance_pcs, missing.blocking_code, missing.data_health],
                ['missing', null, null, 'NORM_MISSING', 'norm_missing']);
            assert.equal(missing.stock_pcs, 5, 'verified stock is still shown for a slab without a norm');
            assert.equal(missing.physical_gap_pcs, null);
            assert.equal(missing.over_norm_pcs, null);
            const zero = rows.get('1:13');
            assert.deepEqual([zero.norm_state, zero.blocking_code, zero.data_health, zero.orderable_allowance_pcs, zero.physical_gap_pcs, zero.over_norm_pcs],
                ['zero', 'NORM_ZERO', 'norm_zero', null, 0, 3]);
            const stale = rows.get('1:14');
            assert.deepEqual([stale.blocking_code, stale.data_health, stale.stock_pcs, stale.stock_state, stale.physical_gap_pcs, stale.active_commitment_pcs],
                ['STOCK_STALE', 'stale', null, 'stale', null, 0]);
            const unreviewed = rows.get('1:15');
            assert.deepEqual([unreviewed.blocking_code, unreviewed.data_health, unreviewed.active_commitment_pcs,
                unreviewed.completed_unverified_pcs, unreviewed.commitments_complete, unreviewed.stock_state],
            ['CAPACITY_SCOPE_NOT_REVIEWED', 'unreviewed', null, null, null, 'not_reviewed'], 'no scope: incoming is unknown, never 0');
            const unverified = rows.get('2:12');
            assert.deepEqual([unverified.blocking_code, unverified.data_health, unverified.stock_pcs, unverified.stock_state],
                ['STOCK_COVERAGE_UNVERIFIED', 'blocked', null, 'unavailable']);
            const exhausted = rows.get('1:61');
            assert.deepEqual([exhausted.orderable_allowance_pcs, exhausted.over_norm_pcs, exhausted.decision_state, exhausted.active_commitment_pcs],
                [0, 10, 'exhausted', 30], 'a dispatched order still holds incoming pieces');
        });

        await t.test('rows cover trading active showrooms only, totals match across pages and filters narrow them', async () => {
            /* The page size is the shared PAGINATION_PAGE_SIZE (an owner setting), so
               the page counts are derived from it: 20 rows, read page by page. */
            const ROWS = 20;
            const pageCount = Math.ceil(ROWS / PAGINATION_PAGE_SIZE);
            const first = await getNormCoverage({ main_category: 'gold-plain' }, ADMIN);
            assert.equal(first.total, ROWS, 'A and B × 10 active product slabs; N18, OLD, RETIRED, MFG types and diamond are not rows');
            assert.deepEqual([first.perPage, first.pages, first.rows.length], [PAGINATION_PAGE_SIZE, pageCount, Math.min(ROWS, PAGINATION_PAGE_SIZE)]);
            const pagesRead = [first];
            for (let page = 2; page <= pageCount; page += 1) pagesRead.push(await getNormCoverage({ main_category: 'gold-plain', page: String(page) }, ADMIN));
            const last = pagesRead.at(-1);
            assert.equal(last.rows.length, ROWS - (pageCount - 1) * PAGINATION_PAGE_SIZE, 'the last page holds the remainder');
            const keys = pagesRead.flatMap((result) => result.rows.map((row) => row._key));
            assert.equal(new Set(keys).size, ROWS, 'every row once, no page overlaps another');
            assert.deepEqual(keys.slice(-5), ['2:21', '2:22', '2:23', '2:24', '2:61'], 'the list ends with showroom B in slab order');
            /* Page 2 is read whatever the page size: when it is past the end it holds
               no rows, but its totals still cover every filtered row. */
            const second = pageCount >= 2 ? pagesRead[1] : await getNormCoverage({ main_category: 'gold-plain', page: '2' }, ADMIN);
            assert.deepEqual(first.totals, last.totals, 'the last page carries the same totals');
            assert.deepEqual(first.totals, second.totals, 'totals cover every filtered row on every page');
            assert.deepEqual(first.totals.by_health, { ready: 3, blocked: 1, stale: 1, unreviewed: 1, norm_missing: 13, norm_zero: 1 });
            assert.deepEqual([first.totals.open_for_ordering, first.totals.exhausted, first.totals.over_norm_rows, first.totals.blocked_rows],
                [1, 2, 3, 17]);
            assert.deepEqual(first.totals.physical_gap_pcs, { sum: 52, unknown_rows: 16 });
            assert.deepEqual(first.totals.orderable_allowance_pcs, { sum: 10, unknown_rows: 17 });
            assert.deepEqual(first.totals.completed_unverified_pcs, { sum: 5, unknown_rows: 13 });
            assert.deepEqual(first.totals.active_commitment_pcs, { sum: 56, unknown_rows: 13 });
            assert.deepEqual(first.branches.map((branch) => [branch.code, branch.trading]), [['A', true], ['B', true], ['N18', false]]);
            assert.deepEqual(first.products.map((product) => product.name), ['RING', 'CHAIN', 'BANGLE']);
            assert.deepEqual(first.coverage_warnings.map((warning) => [warning.code, warning.branch_ids]),
                [['BRANCH_NOT_TRADING', [3]], ['STOCK_SOURCE_NOT_VERIFIED', [2]]]);

            assert.equal((await getNormCoverage({ data_health: 'norm_missing' }, ADMIN)).total, 13);
            assert.deepEqual((await getNormCoverage({ over_norm_only: 'true' }, ADMIN)).rows.map((row) => row._key), ['1:13', '1:21', '1:61']);
            assert.equal((await getNormCoverage({ norm_product_id: '2' }, ADMIN)).total, 8);
            const readyA = await getNormCoverage({ branch_ids: '1', data_health: 'ready' }, ADMIN);
            assert.deepEqual([readyA.total, readyA.totals.rows, readyA.totals.by_health.ready], [3, 3, 3]);
        });

        await t.test('a branch-scoped manager sees only their showrooms', async () => {
            const scoped = await getNormCoverage({}, MANAGER_B);
            assert.equal(scoped.total, 10);
            assert.ok(scoped.rows.every((row) => row.branch_id === 2));
            assert.deepEqual(scoped.branches.map((branch) => branch.id), [2]);
            await assert.rejects(getNormCoverage({ branch_ids: '1' }, MANAGER_B), (error) => error.status === 403);
        });

        await t.test('the export carries the API totals and every filtered row with blank unknown values', async () => {
            const api = await getNormCoverage({ main_category: 'gold-plain' }, ADMIN);
            const { buffer, filename, data } = await buildNormCoverageXlsx({ main_category: 'gold-plain' }, ADMIN);
            assert.deepEqual(data.totals, api.totals);
            assert.equal(filename, `norm-coverage-gold-plain-${TODAY}.xlsx`);
            const workbook = XLSX.read(buffer, { type: 'buffer' });
            /* W10-07 (SEC-19): 'Report info' opens the workbook, as on the shortage and overage exports. */
            assert.deepEqual(workbook.SheetNames, ['Report info', 'Summary', 'Norm Coverage']);
            const info = new Map(XLSX.utils.sheet_to_json(workbook.Sheets['Report info'], { header: 1, raw: true }));
            assert.equal(info.get('Field'), 'Value');
            assert.equal(info.get('Report'), 'Norm Coverage');
            assert.equal(info.get('Access scope'), 'All active showrooms');
            assert.equal(info.get('Timezone'), 'Asia/Kolkata (IST)');
            assert.match(info.get('Date basis'), new RegExp(`^Stock snapshot of ${TODAY} \\(IST calendar day\\)`));
            assert.equal(info.get('Business date'), TODAY);
            assert.match(info.get('Stock as of'), /^\d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2}:\d{2} IST$/, 'verified stock has an as-of instant');
            assert.equal(info.get('Filter: Main category'), 'gold-plain');
            assert.equal(info.get('Filter: Showrooms'), 'All authorised showrooms');
            assert.equal(info.get('Filter: Norm product'), 'All products');
            assert.equal(info.get('Filter: Data health'), 'All');
            assert.equal(info.get('Filter: Over norm only'), 'No');
            assert.equal(info.get('Coverage'), '2 trading active showrooms of 3 selected. 2 coverage warnings are listed on the Summary sheet.');
            assert.equal(info.get('Rows exported'), String(api.total));
            assert.equal(info.get('Unit'), 'g');
            const details = XLSX.utils.sheet_to_json(workbook.Sheets['Norm Coverage'], { header: 1, raw: true });
            assert.deepEqual(details[0], [...NORM_COVERAGE_DETAIL_HEADERS]);
            assert.equal(details.length - 1, api.total);
            const col = (name) => details[0].indexOf(name);
            const unreviewed = details.find((row) => row[col('Branch ID')] === 1 && row[col('Slab ID')] === 15);
            assert.equal(unreviewed[col('Incoming PCS')], undefined, 'unknown incoming is a blank cell');
            assert.equal(unreviewed[col('Verified Stock PCS')], undefined);
            const ready = details.find((row) => row[col('Branch ID')] === 1 && row[col('Slab ID')] === 12);
            assert.equal(ready[col('Physical Gap PCS (norm − stock)')], 30);
            assert.equal(ready[col('Orderable Allowance PCS (norm − stock − incoming)')], 10);
            const summary = new Map(XLSX.utils.sheet_to_json(workbook.Sheets.Summary, { header: 1, raw: true }).map((row) => [row[0], row.slice(1)]));
            assert.equal(summary.get('Rows')[0], api.totals.rows);
            assert.equal(summary.get('Open For Ordering')[0], api.totals.open_for_ordering);
            assert.deepEqual(summary.get('Physical Gap PCS (norm − stock)'), [52, 16]);
            /* CLEANUP-R2-G5-FU3: the Summary sheet is measures only. Everything
               Report info already carries — the generated instant, the business
               date, the category, the unit, every filter and the two meaning
               lines — was removed from it, exactly as W5-04 / W7-04 did on the
               shortage and overage exports. Report info keeps every one of them,
               which the block above already asserts. */
            for (const label of ['Generated At', 'Business Date', 'Main Category', 'Unit', 'Showroom Filter',
                'Product Filter', 'Data Health Filter', 'Over Norm Only', 'Physical Gap Meaning', 'Orderable Allowance Meaning']) {
                assert.equal(summary.has(label), false, `${label} is Report info's, not the Summary sheet's`);
            }

            /* A branch-scoped export states its own scope and every filter it was cut by. */
            const scoped = await buildNormCoverageXlsx({ branch_ids: '2', norm_product_id: '2', data_health: 'unreviewed' }, MANAGER_B);
            const scopedBook = XLSX.read(scoped.buffer, { type: 'buffer' });
            assert.deepEqual(scopedBook.SheetNames, ['Report info', 'Summary', 'Norm Coverage']);
            const scopedInfo = new Map(XLSX.utils.sheet_to_json(scopedBook.Sheets['Report info'], { header: 1, raw: true }));
            assert.equal(scopedInfo.get('Access scope'), 'Your showrooms only (1 assigned)');
            assert.equal(scopedInfo.get('Filter: Showrooms'), 'B · Beta');
            assert.equal(scopedInfo.get('Filter: Norm product'), 'CHAIN (2)');
            assert.equal(scopedInfo.get('Filter: Data health'), 'unreviewed');
            assert.equal(scopedInfo.get('Rows exported'), String(scoped.data.total));
            assert.equal(scopedInfo.get('Stock as of'), 'Not available', 'no verified stock is never written as a date or zero');
        });

        await t.test('grid capacity rows come from the capacity engine, scoped to the viewer, with the last change', async () => {
            const grid = await getNormGridCapacity(1, ADMIN);
            assert.equal(grid.available, true);
            assert.deepEqual([grid.capacity[12][1].allowance, grid.capacity[12][1].commitments, grid.capacity[12][1].over_norm,
                grid.capacity[12][1].matching_vendor_items], [10, 20, 0, 1]);
            assert.deepEqual([grid.capacity[15][1].blocked_code, grid.capacity[15][1].commitments, grid.capacity[15][1].commitments_complete,
                grid.capacity[15][1].allowance], ['CAPACITY_SCOPE_NOT_REVIEWED', null, null, null]);
            assert.equal(grid.capacity[12][3].blocked_code, 'BRANCH_NOT_TRADING');
            assert.equal(grid.capacity[12][4], undefined, 'a deactivated showroom is not in the roster');
            assert.equal(grid.lastModified[12][1].actor_name, 'Earlier QA');
            const scoped = await getNormGridCapacity(1, MANAGER_B);
            assert.deepEqual(Object.keys(scoped.capacity[12]), ['2']);
            assert.deepEqual(scoped.branch_ids, [2]);

            const viewerGrid = await getProductGrid(1, TODAY, ADMIN);
            assert.equal(viewerGrid.capacity[12][1].allowance, 10);
            assert.equal(viewerGrid.meta.capacityAvailable, true);
            const unscoped = await getProductGrid(1, TODAY);
            assert.equal(Object.hasOwn(unscoped, 'capacity'), false, 'an unscoped grid read never carries showroom capacity');
            assert.equal(Object.hasOwn(unscoped, 'lastModified'), false);
            assert.equal(await getNormGridCapacity(999, ADMIN), null);
        });

        await t.test('reducing the norm to 80 gives allowance 0 and over norm 10, keeps commitments and records the change', async () => {
            const saved = await upsertValues([{ slab_id: 12, branch_id: 1, norm_pcs: 80 }], ADMIN, { reason: WHY });
            assert.equal(saved.changed, 1);
            const row = byKey(await getNormCoverage({ branch_ids: '1' }, ADMIN)).get('1:12');
            assert.deepEqual([row.norm_pcs, row.physical_gap_pcs, row.orderable_allowance_pcs, row.over_norm_pcs, row.active_commitment_pcs,
                row.completed_unverified_pcs, row.decision_state, row.data_health], [80, 10, 0, 10, 20, 5, 'exhausted', 'ready']);
            const { rows: [outstanding] } = await db.query(`SELECT SUM(committed_pcs - cancelled_pcs - reflected_pcs)::int AS pcs
                FROM inventory.order_commitments WHERE scope_id = 101`);
            assert.equal(outstanding.pcs, 20);
            const grid = await getNormGridCapacity(1, ADMIN);
            assert.deepEqual([grid.capacity[12][1].allowance, grid.capacity[12][1].over_norm, grid.capacity[12][1].state], [0, 10, 'exhausted']);
            assert.equal(grid.lastModified[12][1].actor_name, 'Admin QA');
        });

        await t.test('above-norm report lists stock 60 + incoming 30 over norm 80 with exposure 10, and unknown incoming without a scope', async () => {
            const above = await getProductNormOverages({ user: ADMIN, cat: 'gold-plain', date: TODAY });
            assert.equal(above.commitmentsAvailable, true);
            assert.deepEqual(above.rows.map((row) => [row.branchCode, row.slabId, row.actualPcs, row.normPcs, row.excessPcs,
                row.commitmentsPcs, row.commitmentsUnknown, row.exposurePcs]),
            [['A', 61, 60, 80, 0, 30, false, 10], ['A', 15, 12, 10, 2, null, true, 2]]);
            assert.deepEqual([above.summary.excessPcs, above.summary.commitmentsPcs, above.summary.commitmentsUnknownCells, above.summary.exposurePcs],
                [2, 30, 1, 12]);
            assert.deepEqual(above.coverage.missingShowrooms.map((branch) => branch.branchCode), ['B']);

            const { buffer } = await buildProductNormOveragesXlsx({ user: ADMIN, cat: 'gold-plain', date: TODAY });
            const workbook = XLSX.read(buffer, { type: 'buffer' });
            const details = XLSX.utils.sheet_to_json(workbook.Sheets['Above Norm'], { header: 1, raw: true });
            const col = (name) => details[0].indexOf(name);
            assert.ok(col('Commitments PCS') > 0 && col('Exposure PCS') > 0);
            assert.deepEqual([details[1][col('Slab ID')], details[1][col('Commitments PCS')], details[1][col('Exposure PCS')], details[1][col('Excess PCS')]],
                [61, 30, 10, 0]);
            assert.deepEqual([details[2][col('Commitments PCS')], details[2][col('Commitments Unknown')]], [undefined, 'Yes']);
            const summary = new Map(XLSX.utils.sheet_to_json(workbook.Sheets.Summary, { header: 1, raw: true }));
            assert.equal(summary.get('Exposure PCS'), 12);

            const below = await buildProductNormShortagesXlsx({ user: ADMIN, cat: 'gold-plain', date: TODAY });
            const belowBook = XLSX.read(below.buffer, { type: 'buffer' });
            const belowSummary = new Map(XLSX.utils.sheet_to_json(belowBook.Sheets.Summary, { header: 1, raw: true }));
            /* W5-04 / W7-04: the physical-gap meaning moved from the Summary sheet to Report info. */
            assert.equal(belowSummary.has('Shortage PCS Meaning'), false);
            const belowInfo = new Map(XLSX.utils.sheet_to_json(belowBook.Sheets['Report info'], { header: 1, raw: true }));
            assert.match(belowInfo.get('Physical gap meaning'), /^Norm − stock\. Not an orderable quantity/);
            assert.equal(above.commitmentsIncluded, true, 'today\'s report adds current orders');
            assert.equal(summary.get('Incoming Pieces Included'), "Yes — current open orders, added to today's stock");
        });

        await t.test('above-norm exposure adds current orders only to today\'s stock, never to an earlier date', async () => {
            /* Yesterday's proven stock for showroom A holds the same 60 bangles and
               12 rings. The bangle slab (60 vs norm 80) is over norm only through
               today's 30 incoming pieces, so yesterday's report must not list it. */
            await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date, _tag_id, _branch_code, _branch_id, _category, _main_category, "Product", "NW")
                SELECT $1::date, 'BG-' || n, 'A', 1, 'FIXTURE', 'gold-plain', 'BANGLE', '15' FROM generate_series(1, 60) n
                UNION ALL
                SELECT $1::date, 'RG-' || n, 'A', 1, 'FIXTURE', 'gold-plain', 'RING', '13' FROM generate_series(1, 12) n`, [YESTERDAY]);
            const asOf = new Date(`${YESTERDAY}T18:00:00+05:30`);
            await publishProof(1, YESTERDAY, { asOf: asOf.toISOString(), validUntil: new Date(asOf.getTime() + 86400000).toISOString() });

            const earlier = await getProductNormOverages({ user: ADMIN, cat: 'gold-plain', date: YESTERDAY });
            assert.deepEqual([earlier.commitmentsAvailable, earlier.commitmentsIncluded], [true, false]);
            assert.equal(earlier.coverage.coveredShowrooms, 1, 'showroom A is proven for yesterday');
            assert.deepEqual(earlier.rows.map((row) => [row.branchCode, row.slabId, row.actualPcs, row.normPcs, row.excessPcs,
                row.commitmentsPcs, row.commitmentsUnknown, row.exposurePcs]),
            [['A', 15, 12, 10, 2, null, true, 2]], 'only the physical excess is listed; every incoming value is unknown');
            assert.deepEqual([earlier.summary.excessPcs, earlier.summary.commitmentsPcs, earlier.summary.commitmentsUnknownCells, earlier.summary.exposurePcs],
                [2, null, 1, 2]);

            const { buffer } = await buildProductNormOveragesXlsx({ user: ADMIN, cat: 'gold-plain', date: YESTERDAY });
            const workbook = XLSX.read(buffer, { type: 'buffer' });
            const summary = new Map(XLSX.utils.sheet_to_json(workbook.Sheets.Summary, { header: 1, raw: true }));
            assert.match(summary.get('Incoming Pieces Included'), /^No — incoming pieces are current open orders/);
            assert.match(summary.get('Exposure Meaning'), /Difference PCS \(stock − norm\) is negative/);
            const details = XLSX.utils.sheet_to_json(workbook.Sheets['Above Norm'], { header: 1, raw: true });
            assert.deepEqual(details.slice(1).map((row) => [row[details[0].indexOf('Slab ID')], row[details[0].indexOf('Commitments Unknown')]]), [[15, 'Yes']]);
        });

        await t.test('OQ-08: an interim showroom is labelled interim completeness, never unverified', async () => {
            /* Showroom B's stock fetch returned its rows today but no source
               manifest verifies them: an interim publication (stockStorage). */
            const now = Date.now();
            await db.query(`INSERT INTO audit.stock_order_events(event_type, actor_type, reason, after_state)
                VALUES ('capacity_stock_source_published', 'system', $1, $2::jsonb)`, [`interim-completeness:${TODAY}:B:sync-1`, JSON.stringify({
                branch_id: 2, snapshot_date: TODAY, complete: true, coverage_contract: 'sunaar.stock.interim.v1', policy: 'owner_interim_policy',
                distinct_tags: 0, fingerprint: EMPTY_STOCK_FINGERPRINT, fingerprint_version: STOCK_FINGERPRINT_VERSION,
                source_columns: { tag: '_tag_id', branch: '_branch_id', category: '_category' },
                as_of: new Date(now - 1000).toISOString(), valid_until: new Date(now + 86400000).toISOString(),
            })]);
            try {
                const report = await getNormCoverage({ main_category: 'gold-plain' }, ADMIN);
                const codes = report.coverage_warnings.map((warning) => warning.code);
                assert.ok(!codes.includes('STOCK_SOURCE_NOT_VERIFIED'), `interim is not unverified: ${codes.join(', ')}`);
                const interim = report.coverage_warnings.find((warning) => warning.code === 'STOCK_SOURCE_INTERIM');
                assert.ok(interim, `STOCK_SOURCE_INTERIM is listed: ${codes.join(', ')}`);
                assert.deepEqual(interim.branch_ids, [2]);
                assert.equal(interim.message, "B · Beta orders on interim completeness: today's stock fetch returned its rows, but no source manifest verifies them.");
                assert.deepEqual(codes, ['BRANCH_NOT_TRADING', 'STOCK_SOURCE_INTERIM']);
                assert.equal(byKey(report).get('2:12').source_coverage_state, 'interim');
                assert.equal(byKey(report).get('1:12').source_coverage_state, 'complete', 'a verified showroom keeps its own state');
            } finally {
                await db.query(`DELETE FROM audit.stock_order_events WHERE event_type = 'capacity_stock_source_published' AND after_state->>'branch_id' = '2'`);
            }
            assert.deepEqual((await getNormCoverage({ main_category: 'gold-plain' }, ADMIN)).coverage_warnings.map((warning) => [warning.code, warning.branch_ids]),
                [['BRANCH_NOT_TRADING', [3]], ['STOCK_SOURCE_NOT_VERIFIED', [2]]], 'without the interim publication B is unverified again');
        });
    } finally {
        await db.query('DROP SCHEMA IF EXISTS sales, audit, vendors, inventory, core CASCADE');
    }
});
