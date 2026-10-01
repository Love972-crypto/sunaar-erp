/* W3-08 (STOCK-28): N18 / newly opened branch coverage audit.
 *
 * A showroom is registered weeks before it trades (N18 opened 15-Aug-2026).
 * This suite audits that case end to end: master id and source code,
 * permissions, today's source coverage, norms and pending-order attribution.
 *
 * The static test needs no database. The PostgreSQL test runs only when
 * BRANCH_COVERAGE_TEST_URL names a newly created, empty loopback database
 * matching sunaar_branch_coverage_test_* and DB_NAME names the same database.
 * It applies the real capacity and receipt migrations, then drives the real
 * source entry point (with a fixture adapter: no SP, no network), the capacity
 * engine, the heal detector, the HTTP route and the read-only diagnostic.
 *
 *   CHK  trading for years; certified by every source fetch today
 *   N18  opened yesterday; certified empty this morning, then missing from
 *        the afternoon source result
 *   FUT  registered, opens tomorrow (pre-opening)
 *   OLD  closed (is_active = FALSE); core.v_active_branches still lists it
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import fs from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import { pool } from '../src/config/db.js';
import { signToken } from '../src/utils/jwt.js';
import { enforceOrderCapacityTx, lockCapacityTx } from '../src/services/orderCapacity.service.js';
import { stockAllBranches } from '../src/services/reports.service.js';
import { recordStockSourceFailure } from '../src/services/stockStorage.service.js';
import { getStockSnapshotGap, readStockProofRosterTx, readStockSnapshotProofTx } from '../src/services/stockSnapshotProof.service.js';
import { detectAndQueueMissing, readStockHealGaps } from '../src/services/stockHealing.service.js';
import { stockToday } from '../src/services/stockReporting.rules.js';
import { parseDiagnosticArgs, runStockCapacityDiagnostic } from '../scripts/check-stock-capacity.mjs';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'local-test-only-secret';

const scriptUrl = new URL('../scripts/check-stock-capacity.mjs', import.meta.url);

test('the diagnostic imports no stock source or writer, stays read-only and validates --branch', async () => {
    const source = await fs.readFile(scriptUrl, 'utf8');
    const imports = [...source.matchAll(/^import\s[^;]*?from\s+'([^']+)';/gm)].map((match) => match[1]).sort();
    assert.deepEqual(imports, ['../src/config/db.js', '../src/services/stockReporting.rules.js',
        '../src/services/stockSnapshotProof.service.js', 'node:fs', 'node:path', 'node:url'], 'no SP, storage, healer or schema helper import');
    assert.match(source, /BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY/);
    assert.doesNotMatch(source, /\b(INSERT\s+INTO|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE|CREATE\s+(TABLE|INDEX|SCHEMA)|DROP\s+(TABLE|SCHEMA|INDEX))\b|\bUPDATE\s+[\w.]+\s+SET\b/i);

    assert.deepEqual(parseDiagnosticArgs([]), { branchCode: null, help: false });
    assert.deepEqual(parseDiagnosticArgs(['--branch', 'n18']), { branchCode: 'N18', help: false });
    assert.deepEqual(parseDiagnosticArgs(['--branch= N18 ']), { branchCode: 'N18', help: false });
    assert.equal(parseDiagnosticArgs(['--help']).help, true);
    for (const argv of [['--branch'], ['--branch', ''], ['--branch', "N18' OR 1=1"], ['N18'], ['--branch', 'CHK', '--branch', 'N18'], ['--date', 'today']]) {
        assert.throws(() => parseDiagnosticArgs(argv), (error) => error.code === 'DIAGNOSTIC_USAGE', JSON.stringify(argv));
    }
});

const disposable = await requireDisposableUrl('BRANCH_COVERAGE_TEST_URL', /^sunaar_branch_coverage_test_[a-z0-9_]+$/, { appPool: pool });

const ACTORS = Object.freeze({
    chkManager: Object.freeze({ sub: 31, account_type: 'employee', role: 'branch_manager', emp_code: 'BM-CHK', branch_ids: [1] }),
    n18Manager: Object.freeze({ sub: 32, account_type: 'employee', role: 'branch_manager', emp_code: 'BM-N18', branch_ids: [18] }),
    multiManager: Object.freeze({ sub: 35, account_type: 'employee', role: 'manager', emp_code: 'MGR-MULTI', branch_ids: [1, 18] }),
});
const capacityOf = ({ norm, stock, commitments, requested, allowance }) => ({ norm, stock, commitments, requested, allowance });

test('N18 missing from the source blocks only N18; CHK orders; cross-branch 403; pre-opening is not healed; diagnostic proves it', {
    skip: disposable.skip,
    timeout: 180000,
}, async (t) => {
    const db = disposable.pool;
    const today = stockToday();
    const shift = (days) => {
        const value = new Date(`${today}T00:00:00Z`);
        value.setUTCDate(value.getUTCDate() + days);
        return value.toISOString().slice(0, 10);
    };
    const yesterday = shift(-1), twoDaysAgo = shift(-2), tomorrow = shift(1);
    let owned = false;
    let server = null;
    try {
        owned = true;
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT, is_active BOOLEAN NOT NULL, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
            -- Production shape (db/migrations/2026_08_19_branch_roster.sql): no WHERE clause, is_active exposed.
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b;
            CREATE TABLE core.categories (category_name TEXT NOT NULL, main_category TEXT NOT NULL, is_active BOOLEAN NOT NULL DEFAULT TRUE);
            -- schema.sql subsets plus session_version, as resolveSession reads them.
            CREATE TABLE hr.employees (id INTEGER PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
                email VARCHAR(180) UNIQUE NOT NULL, password_hash VARCHAR(255) NOT NULL, session_version INTEGER NOT NULL DEFAULT 0,
                role VARCHAR(20) NOT NULL CHECK (role IN ('branch_manager', 'manager', 'floor_manager', 'user', 'inventory')),
                branch_id INTEGER NOT NULL REFERENCES core.branches(id), branch_ids INTEGER[] NOT NULL DEFAULT '{}',
                is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE hr.staff (id INTEGER PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
                staff_role VARCHAR(20) NOT NULL CHECK (staff_role IN ('floor_manager', 'other_staff')),
                branch_id INTEGER NOT NULL REFERENCES core.branches(id), is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE inventory.stock_norm_products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, main_category TEXT, norm_type TEXT, is_active BOOLEAN NOT NULL);
            CREATE TABLE inventory.stock_norm_slabs (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES inventory.stock_norm_products(id),
                min_weight NUMERIC(12,3) NOT NULL, max_weight NUMERIC(12,3) NOT NULL);
            CREATE TABLE inventory.stock_norm_values (id SERIAL PRIMARY KEY, slab_id INTEGER NOT NULL REFERENCES inventory.stock_norm_slabs(id),
                branch_id INTEGER NOT NULL REFERENCES core.branches(id), norm_pcs INTEGER NOT NULL DEFAULT 0, UNIQUE (slab_id, branch_id));
            -- Showroom-scoped tag key and the source columns the fixture adapter returns.
            CREATE TABLE inventory.stock_snapshots (id BIGSERIAL PRIMARY KEY, snapshot_date DATE NOT NULL, source VARCHAR(20) NOT NULL DEFAULT 'manual',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), _tag_id VARCHAR(120) NOT NULL, _branch_code VARCHAR(120), _category VARCHAR(120),
                _branch_id INTEGER, _main_category VARCHAR(80), "TagId" TEXT, "LOCATION" TEXT, "CATEGORY" TEXT, "Product" TEXT, "NW" TEXT,
                UNIQUE (snapshot_date, _tag_id, _branch_id));
            CREATE TABLE inventory.stock_snapshot_runs (id BIGSERIAL PRIMARY KEY, snapshot_date DATE NOT NULL, source VARCHAR(20) NOT NULL,
                total_rows INTEGER NOT NULL DEFAULT 0, inserted INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER, error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            -- 2026_05_28_inventory_parity.sql shapes.
            CREATE TABLE inventory.sync_log (id BIGSERIAL PRIMARY KEY, month_key TEXT, target_date DATE,
                sync_kind TEXT CHECK (sync_kind IN ('day', 'month', 'backfill')), started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ,
                source TEXT, sp_rows INTEGER, inserted INTEGER, deleted INTEGER,
                status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'failed')), error TEXT);
            CREATE TABLE inventory.branch_day_sync (snapshot_date DATE NOT NULL, _branch_id INT NOT NULL, _branch_code TEXT,
                rows_count INTEGER NOT NULL DEFAULT 0, distinct_tags INTEGER NOT NULL DEFAULT 0, last_sync_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_source TEXT, PRIMARY KEY (snapshot_date, _branch_id));
            CREATE TABLE inventory.branch_heal_queue (snapshot_date DATE NOT NULL, _branch_id INT NOT NULL, _branch_code TEXT,
                status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'healed', 'stuck')), attempt_count INTEGER NOT NULL DEFAULT 0,
                first_detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_attempt_at TIMESTAMPTZ, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_error TEXT, healed_at TIMESTAMPTZ, healed_rows INTEGER, PRIMARY KEY (snapshot_date, _branch_id));
            CREATE TABLE vendors.accounts (id INTEGER PRIMARY KEY, is_active BOOLEAN NOT NULL, vendor_name TEXT NOT NULL, contact_person TEXT);
            CREATE TABLE vendors.products (id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL REFERENCES vendors.accounts(id), name TEXT NOT NULL,
                vendor_tag_id TEXT, master_category TEXT, net_weight NUMERIC(12,3), diamond_carat NUMERIC(12,3), status TEXT NOT NULL, stock_pcs INTEGER);
            CREATE TABLE vendors.product_photos (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL, file_path TEXT, sort_order INTEGER);
            CREATE TABLE vendors.orders (id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL, branch_id INTEGER, order_type TEXT NOT NULL,
                status TEXT NOT NULL, submitted_at TIMESTAMPTZ);
            CREATE TABLE vendors.order_items (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES vendors.orders(id), product_id INTEGER,
                quantity INTEGER NOT NULL, snapshot_net_weight NUMERIC(12,3), snapshot_diamond_carat NUMERIC(12,3),
                snapshot_master_category TEXT, snapshot_vendor_tag_id TEXT,
                /* Real schema: vendors-schema.sql:462 adds cancelled_qty to this table, and
                   openOrderPcsSql (vendorAvailability.js) subtracts it when it counts held
                   pieces. Without the column the norm-vendor route raised 42703, which
                   schemaError() maps to a 409 ORDER_CAPACITY_NOT_CONFIGURED. Last, like the
                   ALTER that adds it, so the positional INSERTs below keep their order. */
                cancelled_qty INTEGER NOT NULL DEFAULT 0);`);
        await db.query(await fs.readFile(new URL('../db/migrations/2026_09_13_order_capacity.sql', import.meta.url), 'utf8'));
        await db.query(await fs.readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql', import.meta.url), 'utf8'));

        await db.query(`INSERT INTO core.branches VALUES (1, 'CHK', 'Established fixture', TRUE, '2020-01-01'),
            (18, 'N18', 'Newly opened fixture', TRUE, $1::date), (30, 'FUT', 'Pre-opening fixture', TRUE, $2::date),
            (50, 'OLD', 'Closed fixture', FALSE, '2020-01-01')`, [yesterday, tomorrow]);
        await db.query(`INSERT INTO core.categories VALUES ('GOLD', 'gold-plain', TRUE);
            INSERT INTO hr.employees (id, emp_code, full_name, email, password_hash, role, branch_id, branch_ids, is_active) VALUES
                (31, 'BM-CHK', 'Synthetic CHK manager', 'bm-chk@example.invalid', 'unused', 'branch_manager', 1, '{1}', TRUE),
                (32, 'BM-N18', 'Synthetic N18 manager', 'bm-n18@example.invalid', 'unused', 'branch_manager', 18, '{18}', TRUE),
                (33, 'RSO-N18', 'Synthetic N18 RSO', 'rso-n18@example.invalid', 'unused', 'user', 18, '{18}', TRUE),
                (34, 'RSO-N18-LEFT', 'Synthetic departed RSO', 'rso-left@example.invalid', 'unused', 'user', 18, '{18}', FALSE),
                (35, 'MGR-MULTI', 'Synthetic two-showroom manager', 'mgr-multi@example.invalid', 'unused', 'manager', 1, '{1,18}', TRUE);
            INSERT INTO hr.staff VALUES (41, 'OS-N18', 'Synthetic N18 staff', 'other_staff', 18, TRUE);
            INSERT INTO inventory.stock_norm_products VALUES (6, 'RING', 'gold-plain', 'product', TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES (7, 6, 0, 10);
            INSERT INTO inventory.stock_norm_values (slab_id, branch_id, norm_pcs) VALUES (7, 1, 100), (7, 18, 10), (7, 30, 5);
            INSERT INTO vendors.accounts VALUES (2, TRUE, 'Fixture Vendor', 'Fixture Contact');
            INSERT INTO vendors.products VALUES (3, 2, 'Fixture Ring', 'A', 'gold-plain', 5, NULL, 'approved', 20);
            INSERT INTO inventory.vendor_product_norm_mappings (id, vendor_id, vendor_product_id, norm_product_id, reviewed_by_type, reviewed_by_id, review_reason)
                VALUES (9, 2, 3, 6, 'admin', 1, 'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes (id, branch_id, norm_product_id, norm_slab_id, measurement_basis, min_weight, max_weight, upper_inclusive,
                stock_product_column, stock_product_value, stock_measurement_column, stock_category_value, reviewed_by_type, reviewed_by_id, review_reason)
                VALUES (101, 1, 6, 7, 'net_weight_g', 0, 10, TRUE, 'Product', 'RING', 'NW', 'gold-plain', 'admin', 1, 'Isolated fixture'),
                       (118, 18, 6, 7, 'net_weight_g', 0, 10, TRUE, 'Product', 'RING', 'NW', 'gold-plain', 'admin', 1, 'Isolated fixture');
            INSERT INTO vendors.orders VALUES (1801, 2, 18, 'catalog', 'draft_cart', NULL), (1802, 2, 18, 'catalog', 'draft_cart', NULL),
                (101, 2, 1, 'catalog', 'draft_cart', NULL);
            INSERT INTO vendors.order_items VALUES (18011, 1801, 3, 4, 5, NULL, 'gold-plain', 'A'), (18021, 1802, 3, 2, 5, NULL, 'gold-plain', 'A'),
                (1011, 101, 3, 5, 5, NULL, 'gold-plain', 'A');`);
        // A fetch from before N18 was registered stored its rows unlinked, under a variant spelling.
        await db.query(`INSERT INTO inventory.stock_snapshots (snapshot_date, source, _tag_id, _branch_code, _category, _main_category,
            "TagId", "LOCATION", "CATEGORY", "Product", "NW") VALUES ($1::date, 'fixture-prereg', 'N18-EARLY', ' n18 ', 'GOLD', 'gold-plain',
            'N18-EARLY', ' n18 ', 'GOLD', 'RING', '5.000')`, [yesterday]);

        const manifest = (code, tags, asOf) => ({ coverage_contract: 'sunaar.stock.v1', branch_code: code, snapshot_date: today, complete: true,
            expected_distinct_tags: tags, source_reference: `fixture-${code}-${asOf.getTime()}`, as_of: asOf.toISOString(),
            valid_until: new Date(Date.now() + 3_600_000).toISOString(), tag_column: 'TagId', branch_column: 'LOCATION', category_column: 'CATEGORY' });
        const piece = (tag, code) => ({ TagId: tag, LOCATION: code, CATEGORY: 'GOLD', Product: 'RING', NW: '5.000' });
        const fetchSource = (source, recordset, manifests) => stockAllBranches({ bypassCache: true, source, awaitStorage: true },
            async () => ({ recordset, recordsets: [recordset, manifests] }));
        const submit = async (orderId, actor) => {
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                await lockCapacityTx(client);
                const order = (await client.query('SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE', [orderId])).rows[0];
                const scopes = await enforceOrderCapacityTx(client, { order, actor, commit: true, newSubmission: true });
                await client.query(`UPDATE vendors.orders SET status = 'pending_approval', submitted_at = NOW() WHERE id = $1`, [orderId]);
                await client.query('COMMIT');
                return scopes;
            } catch (error) {
                await client.query('ROLLBACK');
                throw error;
            } finally {
                client.release();
            }
        };

        // Morning: the source certifies CHK (three pieces) and N18 (certified empty; it has just opened).
        const chkRows = ['CHK-1', 'CHK-2', 'CHK-3'].map((tag) => piece(tag, 'CHK'));
        const morningAsOf = new Date(Date.now() - 2000);
        const morning = await fetchSource('fixture-morning', chkRows, [manifest('CHK', 3, morningAsOf), manifest('N18', 0, morningAsOf)]);
        assert.deepEqual(morning._storage.publishedBranchIds, [1, 18]);
        assert.deepEqual(morning._storage.missingBranchIds, []);
        const n18Submitted = await submit(1801, ACTORS.n18Manager);
        assert.deepEqual(capacityOf(n18Submitted[0]), { norm: 10, stock: 0, commitments: 0, requested: 4, allowance: 10 });

        // Afternoon: N18 is missing from the source result; an unknown code ZZZ appears.
        const afternoonAsOf = new Date(Date.now() - 1000);
        const afternoon = await fetchSource('fixture-afternoon', [...chkRows, piece('ZZZ-1', 'ZZZ')], [manifest('CHK', 3, afternoonAsOf)]);
        assert.deepEqual(afternoon._storage.publishedBranchIds, [1]);
        assert.deepEqual(afternoon._storage.missingBranchIds, [18]);
        assert.deepEqual(afternoon._storage.revokedBranchIds, [18]);
        assert.deepEqual(afternoon._storage.unmappedBranchCodes, [{ code: 'ZZZ', rows: 1, tags: 1, inserted: 1 }]);
        const log = (await db.query('SELECT status, error FROM inventory.sync_log ORDER BY id DESC LIMIT 1')).rows[0];
        assert.equal(log.status, 'failed', 'a fetch missing a showroom is never success');
        assert.deepEqual(JSON.parse(log.error).attempted_branch_ids, [1, 18], 'pre-opening and closed showrooms are never attempted');
        assert.deepEqual((await db.query('SELECT branch_id, stock_state, stock_pcs FROM inventory.order_capacity_scopes ORDER BY branch_id')).rows,
            [{ branch_id: 1, stock_state: 'complete', stock_pcs: 3 }, { branch_id: 18, stock_state: 'incomplete', stock_pcs: 0 }]);

        await t.test('N18 coverage is missing, an N18 order fails STOCK_COVERAGE_UNVERIFIED and a CHK order succeeds', async () => {
            const client = await db.connect();
            let coverage;
            try {
                await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
                const roster = await readStockProofRosterTx(client);
                assert.deepEqual(roster.map((branch) => branch.code), ['CHK', 'FUT', 'N18'], 'the closed showroom is not on the roster');
                ({ coverage } = await readStockSnapshotProofTx(client, { date: today, roster }));
            } finally {
                await client.query('ROLLBACK');
                client.release();
            }
            assert.deepEqual(Object.fromEntries(coverage.branches.map((branch) => [branch.code, [branch.state, branch.coverage, branch.pieces]])),
                { CHK: ['complete', true, 3], FUT: ['not_open', false, null], N18: ['missing', false, null] });
            assert.deepEqual(coverage.missingBranchIds, [18]);
            assert.equal(coverage.expectedBranches, 2);
            const gap = await getStockSnapshotGap();
            assert.deepEqual(gap.missing, [{ id: 18, code: 'N18', state: 'missing' }]);
            assert.equal(gap.captured, 1);

            await assert.rejects(submit(1802, ACTORS.n18Manager),
                (error) => error.code === 'STOCK_COVERAGE_UNVERIFIED' && error.status === 409 && Number(error.details.scope_id) === 118);
            assert.deepEqual((await db.query(`SELECT o.status, COUNT(c.id)::int AS commitments FROM vendors.orders o
                LEFT JOIN inventory.order_commitments c ON c.order_id = o.id WHERE o.id = 1802 GROUP BY o.status`)).rows,
            [{ status: 'draft_cart', commitments: 0 }], 'the refused N18 order reserved nothing');

            const chk = await submit(101, ACTORS.chkManager);
            assert.deepEqual(capacityOf(chk[0]), { norm: 100, stock: 3, commitments: 0, requested: 5, allowance: 97 });
            assert.deepEqual((await db.query(`SELECT s.branch_id, SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)::int AS pcs
                FROM inventory.order_commitments c JOIN inventory.order_capacity_scopes s ON s.id = c.scope_id
                GROUP BY s.branch_id ORDER BY s.branch_id`)).rows,
            [{ branch_id: 1, pcs: 5 }, { branch_id: 18, pcs: 4 }], 'the pending N18 order counts only in N18 commitments');
        });

        await t.test('a CHK branch_manager gets 403 on N18 norm vendors through the real route; N18 staff see the coverage block', async () => {
            const { managerOrdersRouter } = await import('../src/routes/vendorOrder.routes.js');
            const app = express();
            app.use(express.json());
            app.use('/api/vendors/orders', managerOrdersRouter);
            app.use((_error, _req, res, _next) => res.status(500).json({ message: 'Fixture server error.' }));
            server = http.createServer(app);
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            const { port } = server.address();
            const normVendors = async (actor, branchId) => {
                const response = await fetch(`http://127.0.0.1:${port}/api/vendors/orders/capacity/norms/7/vendors?branch_id=${branchId}`,
                    { headers: { Authorization: `Bearer ${signToken({ ...actor, sv: 0 })}` } });
                return { status: response.status, body: await response.json() };
            };

            const denied = await normVendors(ACTORS.chkManager, 18);
            assert.equal(denied.status, 403);
            assert.equal(denied.body.code, 'BRANCH_PERMISSION_REQUIRED');
            assert.equal(denied.body.products, undefined, 'the refusal carries no N18 data');
            assert.equal((await normVendors(ACTORS.n18Manager, 1)).status, 403);

            const own = await normVendors(ACTORS.chkManager, 1);
            assert.equal(own.status, 200);
            assert.equal(own.body.ready, true, JSON.stringify(own.body.blocked));
            assert.deepEqual(own.body.branch, { id: 1, code: 'CHK' });
            assert.deepEqual(capacityOf(own.body.capacity), { norm: 100, stock: 3, commitments: 5, requested: 0, allowance: 92 },
                'CHK capacity excludes the pending N18 obligation');
            assert.equal(own.body.products.length, 1);
            assert.equal(own.body.pagination.perPage, PAGINATION_PAGE_SIZE, 'the shared operational page size, never a literal');

            for (const actor of [ACTORS.n18Manager, ACTORS.multiManager]) {
                const n18 = await normVendors(actor, 18);
                assert.equal(n18.status, 200, actor.emp_code);
                assert.equal(n18.body.ready, false, actor.emp_code);
                assert.equal(n18.body.blocked.code, 'STOCK_COVERAGE_UNVERIFIED', actor.emp_code);
                assert.equal(n18.body.capacity, null, 'an unverified showroom shows no allowance, never zero');
            }
        });

        await t.test('the pre-opening showroom is not_open and is never queued for heal', async () => {
            const explicit = await recordStockSourceFailure({ date: today, branchIds: [30], source: 'fixture-explicit',
                reason: 'Fixture failure naming the pre-opening showroom' });
            assert.deepEqual(explicit.branchIds, [], 'even an explicit failure cannot revoke or queue a showroom before it opens');
            const gaps = await readStockHealGaps({ lookbackDays: 3 });
            const cells = (date) => gaps.filter((cell) => cell.snapshot_date === date).map((cell) => [cell._branch_code, cell.state]);
            assert.deepEqual(cells(today), [['N18', 'missing']]);
            assert.deepEqual(cells(yesterday), [['CHK', 'missing'], ['N18', 'missing']]);
            assert.deepEqual(cells(twoDaysAgo), [['CHK', 'missing']], 'N18 is never expected before it opened');
            assert.equal((await detectAndQueueMissing({ lookbackDays: 3 })).queued, 3);
            assert.deepEqual((await db.query(`SELECT to_char(snapshot_date, 'YYYY-MM-DD') AS date, _branch_id, status
                FROM inventory.branch_heal_queue ORDER BY snapshot_date DESC, _branch_id`)).rows, [
                { date: today, _branch_id: 18, status: 'pending' },
                { date: yesterday, _branch_id: 1, status: 'stuck' },
                { date: yesterday, _branch_id: 18, status: 'stuck' },
                { date: twoDaysAgo, _branch_id: 1, status: 'stuck' },
            ]);
        });

        await t.test('the read-only diagnostic reports per-branch proof, sync, unmapped rows, staff, orders, commitments and norms', async () => {
            const statements = [];
            const recording = { connect: async () => {
                const client = await db.connect();
                return { query: (sql, params) => { statements.push(String(sql).replace(/\s+/g, ' ').trim()); return client.query(sql, params); },
                    release: () => client.release() };
            } };
            const report = await runStockCapacityDiagnostic({ db: recording });
            assert.match(statements[0], /^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY$/);
            assert.equal(statements.at(-1), 'ROLLBACK');
            assert.ok(statements.slice(1, -1).every((sql) => sql.startsWith('SELECT ')), statements.join('\n'));

            assert.equal(report.read_only, true);
            assert.equal(report.ready, true);
            assert.equal(report.snapshot_date, today);
            assert.equal(report.branch_filter, null);
            assert.deepEqual(report.unavailable_sources, []);
            assert.deepEqual(report.branches.map((branch) => branch.code), ['CHK', 'FUT', 'N18'], 'the closed showroom is not reported');
            const branch = (code) => report.branches.find((row) => row.code === code);
            const chk = branch('CHK'), fut = branch('FUT'), n18 = branch('N18');

            assert.deepEqual({ id: n18.id, active_since: n18.active_since, proof_state: n18.proof_state, proof_complete: n18.proof_complete,
                proof_pieces: n18.proof_pieces, proof_as_of: n18.proof_as_of },
            { id: 18, active_since: yesterday, proof_state: 'missing', proof_complete: false, proof_pieces: null, proof_as_of: null });
            assert.equal(n18.branch_day_sync, null, 'nothing stored today is null, not zero');
            assert.equal(n18.last_synced_snapshot_date, null);
            assert.deepEqual(n18.null_branch_source_rows_with_code, { today_rows: 0, lookback_rows: 1, latest_snapshot_date: yesterday });
            assert.deepEqual(n18.assigned_staff_by_role, { login: { branch_manager: 1, manager: 1, user: 1 }, non_login: { other_staff: 1 } });
            assert.deepEqual(n18.open_orders_by_status, { pending_approval: 1 });
            assert.deepEqual({ lines: n18.outstanding_commitment_lines, pcs: n18.outstanding_commitment_pcs, mismatch: n18.commitment_order_branch_mismatch_lines,
                legacy: n18.legacy_orders_needing_review, complete: n18.outstanding_commitments_complete },
            { lines: 1, pcs: 4, mismatch: 0, legacy: 0, complete: true });
            assert.deepEqual(n18.norm_value_cells, { cells: 1, positive_cells: 1, zero_cells: 0 });
            assert.deepEqual([n18.reviewed_scopes, n18.active_scopes, n18.fresh_complete_scopes, n18.missing_norm_scopes], [1, 1, 0, 0]);
            assert.deepEqual(n18.heal_queue, { today_status: 'pending', pending: 1, stuck: 1, healed: 0, cells_before_opening: 0 });

            assert.deepEqual({ proof_state: chk.proof_state, proof_pieces: chk.proof_pieces, proof_as_of: chk.proof_as_of },
                { proof_state: 'complete', proof_pieces: 3, proof_as_of: afternoonAsOf.toISOString() });
            assert.deepEqual({ ...chk.branch_day_sync, last_sync_at: typeof chk.branch_day_sync.last_sync_at },
                { rows_count: 3, distinct_tags: 3, last_source: 'fixture-afternoon', last_sync_at: 'string' });
            assert.equal(chk.last_synced_snapshot_date, today);
            assert.deepEqual(chk.null_branch_source_rows_with_code, { today_rows: 0, lookback_rows: 0, latest_snapshot_date: null });
            assert.deepEqual(chk.assigned_staff_by_role, { login: { branch_manager: 1, manager: 1 }, non_login: {} });
            assert.deepEqual(chk.open_orders_by_status, { pending_approval: 1 });
            assert.equal(chk.outstanding_commitment_pcs, 5);
            assert.deepEqual([chk.reviewed_scopes, chk.fresh_complete_scopes], [1, 1]);
            assert.deepEqual(chk.heal_queue, { today_status: null, pending: 0, stuck: 2, healed: 0, cells_before_opening: 0 });

            assert.equal(fut.proof_state, 'not_open');
            assert.equal(fut.branch_day_sync, null);
            assert.deepEqual(fut.heal_queue, { today_status: null, pending: 0, stuck: 0, healed: 0, cells_before_opening: 0 });
            assert.deepEqual(fut.norm_value_cells, { cells: 1, positive_cells: 1, zero_cells: 0 });
            assert.deepEqual([fut.reviewed_scopes, fut.outstanding_commitment_pcs], [0, 0]);
            assert.deepEqual(fut.open_orders_by_status, {});

            assert.deepEqual(report.unmapped_source_codes, [{ code: 'ZZZ', today_rows: 1, lookback_rows: 1, latest_snapshot_date: today }],
                'rows under a roster code are attributed to that branch, not listed as unknown');
            assert.deepEqual(report.unattributed_orders, { by_status: {}, legacy_orders_needing_review: 0 });
            assert.deepEqual(report.obligations, { order_lines: 2, outstanding_pcs: 9, unknown_baseline_lines: 0 });
            assert.equal(report.legacy_orders_needing_review, 0);
            assert.doesNotMatch(JSON.stringify(report), /Synthetic|example\.invalid|BM-CHK|RSO-N18|OS-N18/, 'counts only, no staff identity');

            const only = await runStockCapacityDiagnostic({ db, branchCode: parseDiagnosticArgs(['--branch', 'n18']).branchCode });
            assert.equal(only.branch_filter, 'N18');
            assert.deepEqual(only.branches, [n18], 'the --branch report matches the full report for that branch');
            const closed = await runStockCapacityDiagnostic({ db, branchCode: 'OLD' });
            assert.deepEqual(closed.branches, []);
            assert.deepEqual(closed.requested_branch, { code: 'OLD', in_active_roster: false, registered: true,
                registrations: [{ id: 50, is_active: false, active_since: '2020-01-01' }] });
            assert.equal((await runStockCapacityDiagnostic({ db, branchCode: 'ZZZ' })).requested_branch.registered, false);
        });

        /* Runs last: it publishes a newer CHK proof for today. */
        await t.test('an interim proof is dated when the source call began, not when its rows reached storage', async () => {
            const SOURCE_DELAY_MS = 400;
            const invokedAt = Date.now();
            let calledAt = null, returnedAt = null;
            // CHK returns its rows without a manifest: OQ-08 interim completeness.
            const interimRun = await stockAllBranches({ bypassCache: true, source: 'fixture-interim', awaitStorage: true }, async () => {
                calledAt = Date.now();
                await new Promise((resolve) => setTimeout(resolve, SOURCE_DELAY_MS));
                returnedAt = Date.now();
                return { recordset: chkRows, recordsets: [chkRows, []] };
            });
            assert.deepEqual(interimRun._storage.interimBranchIds, [1]);
            assert.deepEqual(interimRun._storage.publishedBranchIds, [1]);
            const event = (await db.query(`SELECT reason, after_state FROM audit.stock_order_events
                WHERE event_type = 'capacity_stock_source_published' AND after_state->>'branch_id' = '1'
                ORDER BY id DESC LIMIT 1`)).rows[0];
            assert.match(event.reason, new RegExp(`:${today}:CHK:sync-\\d+$`), 'the interim source reference');
            const asOf = Date.parse(event.after_state.as_of);
            assert.ok(asOf >= invokedAt && asOf <= calledAt,
                `as_of ${event.after_state.as_of} is the moment before the source call (${new Date(calledAt).toISOString()})`);
            assert.ok(returnedAt - asOf >= SOURCE_DELAY_MS - 5, 'as_of is not the storage time, which came after the slow source returned');
            assert.equal((await db.query('SELECT stock_as_of FROM inventory.order_capacity_scopes WHERE id = 101')).rows[0].stock_as_of.getTime(), asOf,
                'the CHK scope carries the same watermark');
            // The caller sees the storage outcome: CHK is interim, not SOURCE_MANIFEST_MISSING.
            const chkCoverage = interimRun._capacity_coverage.find((entry) => Number(entry.branch_id) === 1);
            assert.deepEqual({ state: chkCoverage.state, reason: chkCoverage.reason, certification: chkCoverage.certification },
                { state: 'interim', reason: null, certification: 'interim' });
        });
    } finally {
        if (server) {
            server.closeAllConnections?.();
            await new Promise((resolve) => server.close(resolve));
        }
        if (owned) await db.query('DROP SCHEMA IF EXISTS audit, vendors, inventory, hr, core CASCADE').catch(() => {});
        await disposable.close();
        await pool.end();
    }
});
