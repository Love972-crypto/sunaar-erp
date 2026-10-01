/* GAP-01: delivered pieces must stop being counted twice on their own.
 *
 * allowance = norm - stock - commitments. The moment a stock fetch shows a
 * delivered tag the piece is counted in `stock`; while its receipt is still
 * only 'verified' it is counted in `commitments` too. So the showroom is
 * charged twice for one piece and reorders it should be allowed are blocked -
 * and, before this suite's subject, that only corrected itself when a
 * head-office user opened each receipt the next day and pressed a button.
 * Nothing chased them, so a forgotten delivery held that showroom's ordering
 * room down indefinitely.
 *
 * This suite drives the REAL source entry point (reports.service.js
 * stockAllBranches with a fixture adapter: no SP, no network), so it proves the
 * wiring and not just the function: removing the reflection call from
 * stockStorage.service.js fails the second subtest.
 *
 * It also proves the two things that must NOT change:
 *   - what counts as proof: a tag the fetch never showed stays unreflected and
 *     its receipt stays 'verified', exactly as the manual button leaves it;
 *   - isolation: a receipt that FAILS outright (its obligation was cancelled
 *     under it) is rolled back to its own savepoint and the import still
 *     commits every stock row. The source is today-only, so a lost day is lost
 *     forever; no receipt may ever cost the import its rows.
 *
 * Contract: set STOCK_IMPORT_REFLECTION_TEST_URL to a freshly created, EMPTY
 * loopback database named sunaar_stock_import_reflection_test_<suffix>, with
 * DB_NAME naming the same database (the suite drives the application pool).
 * Drop it afterwards.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { stockAllBranches } from '../src/services/reports.service.js';
import { getNormVendorOptionsTx, lockCapacityTx } from '../src/services/orderCapacity.service.js';
import { recordReceipt, verifyReceipt } from '../src/services/stockReceipt.service.js';
import { stockToday } from '../src/services/stockReporting.rules.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('STOCK_IMPORT_REFLECTION_TEST_URL',
    /^sunaar_stock_import_reflection_test_[a-z0-9_]+$/, { appPool: pool });

const ADMIN = Object.freeze({ account_type: 'admin', sub: 1, role: 'super_admin', branch_ids: [4] });

test('the stock import reflects verified receipts itself, keeps every proof guard and never loses a stock row to one', {
    skip: disposable.skip,
    timeout: 180000,
}, async (t) => {
    const db = disposable.pool;
    const today = stockToday();
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA analytics;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT, is_active BOOLEAN NOT NULL, active_since DATE, opened_on DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
            -- Production shape (db/migrations/2026_08_19_branch_roster.sql): no WHERE clause, is_active exposed.
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b;
            CREATE TABLE core.categories (category_name TEXT NOT NULL, main_category TEXT NOT NULL, is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE inventory.stock_norm_products (id INTEGER PRIMARY KEY, name TEXT, main_category TEXT, norm_type TEXT, is_active BOOLEAN);
            CREATE TABLE inventory.stock_norm_slabs (id INTEGER PRIMARY KEY, product_id INTEGER, min_weight NUMERIC(12,3), max_weight NUMERIC(12,3));
            CREATE TABLE inventory.stock_norm_values (id SERIAL PRIMARY KEY, slab_id INTEGER, branch_id INTEGER, norm_pcs INTEGER, UNIQUE (slab_id, branch_id));
            -- The widened natural key the import writes against (2026_05_28_stock_uk_branch_fix.sql).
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
            CREATE TABLE vendors.accounts (id INTEGER PRIMARY KEY, is_active BOOLEAN, vendor_name TEXT DEFAULT 'Fixture Vendor',
                contact_person TEXT DEFAULT 'Fixture', last_login_at TIMESTAMPTZ, main_categories TEXT[] NOT NULL DEFAULT ARRAY[]::text[]);
            CREATE TABLE vendors.products (id INTEGER PRIMARY KEY, vendor_id INTEGER, name TEXT DEFAULT 'Fixture Ring', vendor_tag_id TEXT DEFAULT 'A',
                master_category TEXT DEFAULT 'gold-plain', gross_weight NUMERIC DEFAULT 5, net_weight NUMERIC DEFAULT 5, diamond_carat NUMERIC,
                status TEXT DEFAULT 'approved', stock_pcs INTEGER DEFAULT 20);
            CREATE TABLE vendors.product_photos (id INTEGER, product_id INTEGER, file_path TEXT, sort_order INTEGER);
            -- The movement ledger the receipt guards read: without it no tag can be confirmed a NEW delivery.
            CREATE TABLE analytics.tag_movement_events (id BIGSERIAL PRIMARY KEY, event_date DATE NOT NULL, _tag_id VARCHAR(120) NOT NULL,
                event_type TEXT NOT NULL, from_branch_id INTEGER, to_branch_id INTEGER);
            CREATE TABLE vendors.orders (id INTEGER PRIMARY KEY, order_no TEXT, vendor_id INTEGER, branch_id INTEGER, order_type TEXT, status TEXT,
                submitted_at TIMESTAMPTZ, sent_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ, completed_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE vendors.order_items (id INTEGER PRIMARY KEY, order_id INTEGER, product_id INTEGER, quantity INTEGER,
                snapshot_net_weight NUMERIC(12,3), snapshot_diamond_carat NUMERIC(12,3), snapshot_master_category TEXT, snapshot_vendor_tag_id TEXT,
                snapshot_name TEXT NOT NULL DEFAULT 'Fixture Ring', source_line_key TEXT, cancelled_qty INTEGER NOT NULL DEFAULT 0);`);
        await db.query(await readFile(new URL('../db/migrations/2026_09_13_order_capacity.sql', import.meta.url), 'utf8'));
        await db.query(await readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql', import.meta.url), 'utf8'));

        await db.query(`INSERT INTO core.branches VALUES (4, 'CHK', 'Fixture showroom', TRUE, '2020-01-01', NULL);
            INSERT INTO core.categories VALUES ('GOLD', 'gold-plain', TRUE);
            INSERT INTO inventory.stock_norm_products VALUES (6, 'RING', 'gold-plain', 'product', TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES (7, 6, 0, 10);
            INSERT INTO inventory.stock_norm_values (slab_id, branch_id, norm_pcs) VALUES (7, 4, 100);
            INSERT INTO vendors.accounts (id, is_active) VALUES (2, TRUE);
            INSERT INTO vendors.products (id, vendor_id) VALUES (3, 2);
            INSERT INTO inventory.vendor_product_norm_mappings (id, vendor_id, vendor_product_id, norm_product_id, reviewed_by_type, reviewed_by_id, review_reason)
                VALUES (9, 2, 3, 6, 'admin', 1, 'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes (id, branch_id, norm_product_id, norm_slab_id, measurement_basis, min_weight, max_weight, upper_inclusive,
                stock_product_column, stock_product_value, stock_measurement_column, stock_category_value, reviewed_by_type, reviewed_by_id, review_reason)
                VALUES (8, 4, 6, 7, 'net_weight_g', 0, 10, TRUE, 'Product', 'RING', 'NW', 'gold-plain', 'admin', 1, 'Isolated fixture');
            -- A completed order whose 20 pieces are still owed: norm 100 - stock 70 - commitments 20 = allowance 10.
            INSERT INTO vendors.orders (id, order_no, vendor_id, branch_id, order_type, status, submitted_at, sent_at, confirmed_at, completed_at)
                VALUES (80, 'VO-GAP01-0080', 2, 4, 'catalog', 'completed', NOW() - INTERVAL '5 days', NOW() - INTERVAL '5 days',
                        NOW() - INTERVAL '4 days', NOW() - INTERVAL '1 day');
            INSERT INTO vendors.order_items (id, order_id, product_id, quantity, snapshot_net_weight, snapshot_master_category, snapshot_vendor_tag_id)
                VALUES (800, 80, 3, 20, 5, 'gold-plain', 'A');
            INSERT INTO inventory.order_commitments (order_id, order_line_id, scope_id, mapping_id, committed_pcs, baseline_stock_tag_ids, baseline_source_reference, baseline_snapshot_fingerprint)
                VALUES (80, 800, 8, 9, 20, ARRAY[]::text[], 'gap01-baseline', 'fixture-baseline');`);

        const piece = (tag) => ({ TagId: tag, LOCATION: 'CHK', CATEGORY: 'GOLD', Product: 'RING', NW: '5.000' });
        const manifest = (tags, asOf, reference) => ({ coverage_contract: 'sunaar.stock.v1', branch_code: 'CHK', snapshot_date: today, complete: true,
            expected_distinct_tags: tags, source_reference: reference, as_of: asOf.toISOString(),
            valid_until: new Date(Date.now() + 3600000).toISOString(), tag_column: 'TagId', branch_column: 'LOCATION', category_column: 'CATEGORY' });
        const fetchSource = async (source, tags) => {
            /* The source is read now, so its watermark is now: a receipt only
               reflects against stock recorded AFTER it arrived. */
            const asOf = new Date();
            const recordset = tags.map(piece);
            const result = await stockAllBranches({ bypassCache: true, source, awaitStorage: true },
                async () => ({ recordset, recordsets: [recordset, [manifest(tags.length, asOf, source)]] }));
            return result._storage;
        };
        /* The worked capacity figures the showroom actually orders against. */
        const capacity = async () => {
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                await lockCapacityTx(client);
                const options = await getNormVendorOptionsTx(client, { slabId: 7, branchId: 4, actor: ADMIN });
                await client.query('COMMIT');
                assert.equal(options.blocked, null, JSON.stringify(options.blocked));
                return { norm: options.capacity.norm, stock: options.capacity.stock,
                    commitments: options.capacity.commitments, allowance: options.capacity.allowance };
            } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
        };
        const receiptState = async (reference) => (await db.query(
            `SELECT state, exception_code, exception_details FROM inventory.stock_receipts WHERE source_reference = $1`, [reference])).rows[0];
        const reflectedFor = async (lineId) => Number((await db.query(
            'SELECT reflected_pcs FROM inventory.order_commitments WHERE order_line_id = $1', [lineId])).rows[0].reflected_pcs);

        const shelf = Array.from({ length: 70 }, (_, index) => `SHELF-${index + 1}`);
        const delivered = ['GAP01-1', 'GAP01-2', 'GAP01-3', 'GAP01-4', 'GAP01-5'];

        await t.test('the showroom starts with 70 on the shelf and 20 still on order, so it may order 10 more', async () => {
            const stored = await fetchSource('fixture-morning', shelf);
            assert.deepEqual(stored.publishedBranchIds, [4]);
            assert.deepEqual(stored.receiptReflections, [], 'no receipt is waiting, so the import reflects nothing');
            assert.deepEqual(await capacity(), { norm: 100, stock: 70, commitments: 20, allowance: 10 });
        });

        await t.test('a verified receipt is reflected by the stock fetch itself: the allowance never stays halved', async () => {
            const receipt = await recordReceipt(80, { branch_id: 4, source_reference: 'GAP01-DELIVERY-1', received_at: new Date().toISOString(),
                reason: 'Five pieces delivered by the vendor',
                lines: [{ order_line_id: 800, actual_scope_id: 8, quantity: 5, condition: 'accepted', stock_tag_ids: delivered }] }, ADMIN);
            assert.equal((await verifyReceipt(80, receipt.id, { reason: 'Tags physically inspected' }, ADMIN)).state, 'verified');
            assert.deepEqual(await capacity(), { norm: 100, stock: 70, commitments: 20, allowance: 10 },
                'before the fetch the pieces are on order only');

            const stored = await fetchSource('fixture-afternoon', [...shelf, ...delivered]);
            assert.deepEqual(stored.publishedBranchIds, [4]);
            assert.deepEqual(stored.receiptReflections,
                [{ branch_id: 4, attempted: 1, reconciled: 1, pending: 0, reflected_pcs: 5, failures: [] }]);
            assert.equal((await receiptState('GAP01-DELIVERY-1')).state, 'reconciled', 'nobody pressed a button');
            assert.equal(await reflectedFor(800), 5);
            assert.deepEqual(await capacity(), { norm: 100, stock: 75, commitments: 15, allowance: 10 },
                'the five pieces moved from on-order into stock; they are never counted in both');

            const proof = (await db.query(`SELECT x.reconciled_by_type, x.reconciled_by_id, x.stock_tag_id
                  FROM inventory.stock_receipt_reconciliations x
                  JOIN inventory.stock_receipt_lines l ON l.id = x.receipt_line_id
                  JOIN inventory.stock_receipts r ON r.id = l.receipt_id
                 WHERE r.source_reference = 'GAP01-DELIVERY-1' AND x.state = 'reflected' ORDER BY x.stock_tag_id`)).rows;
            assert.deepEqual(proof.map((row) => row.stock_tag_id), delivered);
            assert.ok(proof.every((row) => row.reconciled_by_type === 'system' && row.reconciled_by_id === null),
                'the system is recorded as the actor, never a person who did not act');
            assert.equal(Number((await db.query(`SELECT COUNT(*)::int AS n FROM audit.stock_order_events
                WHERE event_type = 'receipt_stock_reflected' AND actor_type = 'system' AND order_id = 80`)).rows[0].n), 1);
        });

        await t.test('what counts as proof is unchanged: a tag the fetch never showed stays on order', async () => {
            const receipt = await recordReceipt(80, { branch_id: 4, source_reference: 'GAP01-DELIVERY-2', received_at: new Date().toISOString(),
                reason: 'Two pieces the showroom says arrived',
                lines: [{ order_line_id: 800, actual_scope_id: 8, quantity: 2, condition: 'accepted', stock_tag_ids: ['GAP01-GHOST-1', 'GAP01-GHOST-2'] }] }, ADMIN);
            assert.equal((await verifyReceipt(80, receipt.id, { reason: 'Tags physically inspected' }, ADMIN)).state, 'verified');

            const stored = await fetchSource('fixture-evening', [...shelf, ...delivered]);
            assert.deepEqual(stored.receiptReflections,
                [{ branch_id: 4, attempted: 1, reconciled: 0, pending: 1, reflected_pcs: 0, failures: [] }]);
            const waiting = await receiptState('GAP01-DELIVERY-2');
            assert.equal(waiting.state, 'verified');
            assert.equal(waiting.exception_code, 'RECEIPT_RECONCILIATION_PENDING');
            assert.deepEqual(waiting.exception_details.items.map((item) => [item.tag, item.code]).sort(),
                [['GAP01-GHOST-1', 'RECEIPT_TAG_NOT_IN_STOCK'], ['GAP01-GHOST-2', 'RECEIPT_TAG_NOT_IN_STOCK']]);
            assert.equal(await reflectedFor(800), 5, 'a piece that is not in stock is never released from the order');
            assert.deepEqual(await capacity(), { norm: 100, stock: 75, commitments: 15, allowance: 10 });
        });

        await t.test('a receipt that fails outright is rolled back alone; the import still commits every stock row', async () => {
            await db.query(`INSERT INTO vendors.orders (id, order_no, vendor_id, branch_id, order_type, status, submitted_at, sent_at, confirmed_at, completed_at)
                    VALUES (81, 'VO-GAP01-0081', 2, 4, 'catalog', 'completed', NOW() - INTERVAL '5 days', NOW() - INTERVAL '5 days',
                            NOW() - INTERVAL '4 days', NOW() - INTERVAL '1 day');
                INSERT INTO vendors.order_items (id, order_id, product_id, quantity, snapshot_net_weight, snapshot_master_category, snapshot_vendor_tag_id)
                    VALUES (810, 81, 3, 1, 5, 'gold-plain', 'A');
                INSERT INTO inventory.order_commitments (order_id, order_line_id, scope_id, mapping_id, committed_pcs, baseline_stock_tag_ids, baseline_source_reference, baseline_snapshot_fingerprint)
                    VALUES (81, 810, 8, 9, 1, ARRAY[]::text[], 'gap01-baseline', 'fixture-baseline');`);
            const receipt = await recordReceipt(81, { branch_id: 4, source_reference: 'GAP01-DELIVERY-3', received_at: new Date().toISOString(),
                reason: 'One piece delivered against a single-piece order',
                lines: [{ order_line_id: 810, actual_scope_id: 8, quantity: 1, condition: 'accepted', stock_tag_ids: ['GAP01-RACE-1'] }] }, ADMIN);
            assert.equal((await verifyReceipt(81, receipt.id, { reason: 'Tag physically inspected' }, ADMIN)).state, 'verified');
            // The obligation is cancelled under the verified receipt, so reflecting it would exceed what is owed.
            await db.query('UPDATE inventory.order_commitments SET cancelled_pcs = 1 WHERE order_line_id = 810');

            const tags = [...shelf, ...delivered, 'GAP01-RACE-1', 'GAP01-NEW-SHELF'];
            const stored = await fetchSource('fixture-night', tags);
            assert.deepEqual(stored.publishedBranchIds, [4], 'the branch proof still published');
            const reflection = stored.receiptReflections.find((entry) => entry.branch_id === 4);
            assert.deepEqual(reflection.failures.map((failure) => failure.code), ['RECEIPT_EXCESS']);
            assert.equal(reflection.pending, 1, 'the other waiting receipt was still attempted after the failure');
            assert.equal((await receiptState('GAP01-DELIVERY-3')).state, 'verified', 'the failed receipt is untouched');
            assert.equal(await reflectedFor(810), 0);
            // The whole point: the day's stock rows are committed. They can never be fetched again.
            assert.equal(Number((await db.query(`SELECT COUNT(*)::int AS n FROM inventory.stock_snapshots
                WHERE snapshot_date = $1::date AND _branch_id = 4`, [today])).rows[0].n), tags.length);
            assert.deepEqual((await db.query(`SELECT rows_count, distinct_tags FROM inventory.branch_day_sync
                WHERE snapshot_date = $1::date AND _branch_id = 4`, [today])).rows[0], { rows_count: tags.length, distinct_tags: tags.length });
            assert.deepEqual(await capacity(), { norm: 100, stock: 77, commitments: 15, allowance: 8 });
        });
    } finally {
        await disposable.close();
        await pool.end().catch(() => {});
    }
});
