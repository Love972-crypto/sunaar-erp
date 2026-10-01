/* GAP-06: tidying the product-category list must never re-label past stock.
 *
 * Stock rows keep the SOURCE category text in inventory.stock_snapshots._category
 * and carry a mapped _main_category. After every category change the app
 * re-links them by name (stockStorage.service.js relinkStockHelpers): step 5
 * blanks _main_category for any row whose _category no longer matches a
 * category, and every reader then shows a blank as "Others". So deleting a
 * category - or just correcting a spelling - silently moved last month's and
 * last year's pieces, and their value, into "Others" on every past date, and
 * nobody was told.
 *
 * This suite works the real figures: 6 diamond pieces worth 720,000 and 4
 * PJWS pieces worth 160,000 on two past dates, and it asserts what the
 * dashboard's own category split would read before and after each action.
 *
 * Contract: set CATEGORY_HISTORY_TEST_URL to a freshly created, EMPTY loopback
 * database named sunaar_category_history_test_<suffix>, with DB_NAME naming
 * the same database. Drop it afterwards.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { createCategory, deleteCategory, updateCategory } from '../src/services/category.service.js';
import { relinkStockHelpers } from '../src/services/stockStorage.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('CATEGORY_HISTORY_TEST_URL',
    /^sunaar_category_history_test_[a-z0-9_]+$/, { appPool: pool });

const ADMIN = Object.freeze({ account_type: 'admin', sub: 1, role: 'super_admin', full_name: 'Fixture Admin' });

test('a category that labels stock history cannot be deleted or renamed away, and deactivating keeps every past figure', {
    skip: disposable.skip,
    timeout: 120000,
}, async (t) => {
    const db = disposable.pool;
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA audit;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT, is_active BOOLEAN NOT NULL, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE core.categories (id SERIAL PRIMARY KEY, main_category TEXT NOT NULL, category_name TEXT NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (main_category, category_name));
            CREATE TABLE inventory.stock_snapshots (id BIGSERIAL PRIMARY KEY, snapshot_date DATE NOT NULL, source VARCHAR(20) NOT NULL DEFAULT 'manual',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), _tag_id VARCHAR(120) NOT NULL, _branch_code VARCHAR(120), _category VARCHAR(120),
                _branch_id INTEGER, _main_category VARCHAR(80), "Stock_Value" NUMERIC(14,2),
                UNIQUE (snapshot_date, _tag_id, _branch_id));`);
        await db.query(await readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
        await db.query(`INSERT INTO core.branches VALUES (4, 'CHK', 'Fixture showroom', TRUE, '2020-01-01');
            INSERT INTO core.categories (main_category, category_name) VALUES ('diamond-jewellery', 'DIAMOND RING'), ('pjws', 'PJWS SET');`);
        // Two past dates, 6 diamond pieces at 120,000 each and 4 PJWS pieces at 40,000 each.
        await db.query(`INSERT INTO inventory.stock_snapshots (snapshot_date, _tag_id, _branch_id, _branch_code, _category, _main_category, "Stock_Value")
            SELECT day::date, 'D-' || day || '-' || n, 4, 'CHK', 'Diamond Ring', 'diamond-jewellery', 120000
              FROM unnest(ARRAY['2026-07-31','2026-08-31']) day, generate_series(1, 3) n
            UNION ALL
            SELECT day::date, 'P-' || day || '-' || n, 4, 'CHK', 'PJWS Set', 'pjws', 40000
              FROM unnest(ARRAY['2026-07-31','2026-08-31']) day, generate_series(1, 2) n`);

        /* What the stock dashboard's category split reads: a blank mapping is
           shown as "Others" (stock.controller.js, insights.service.js). */
        const split = async () => Object.fromEntries((await db.query(
            `SELECT COALESCE(_main_category, 'others') AS cat, COUNT(*)::int AS pieces, SUM("Stock_Value")::numeric AS value
               FROM inventory.stock_snapshots GROUP BY 1 ORDER BY 1`)).rows
            .map((row) => [row.cat, [row.pieces, Number(row.value)]]));
        const categoryId = async (name) => (await db.query('SELECT id FROM core.categories WHERE category_name = $1', [name])).rows[0]?.id;

        const before = await split();
        assert.deepEqual(before, { 'diamond-jewellery': [6, 720000], pjws: [4, 160000] });

        await t.test('deleting a category that labels stock history is refused, and the history is untouched', async () => {
            const id = await categoryId('DIAMOND RING');
            await assert.rejects(deleteCategory(id, ADMIN, { reason: 'Tidying the list' }), (error) => {
                assert.equal(error.status, 409);
                assert.equal(error.code, 'ORG_DEACTIVATE_INSTEAD');
                assert.deepEqual(error.references, ['stock history']);
                assert.match(error.message, /Deactivate it instead to keep that history\./);
                return true;
            });
            assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM core.categories WHERE id = $1', [id])).rows[0].n, 1);
            await relinkStockHelpers();
            assert.deepEqual(await split(), before, 'not one piece and not one rupee moved to Others');
        });

        await t.test('renaming it away is refused too, named after the spelling the history carries', async () => {
            const id = await categoryId('DIAMOND RING');
            await assert.rejects(updateCategory(id, { main_category: 'diamond-jewellery', category_name: 'Diamond Rings' }, ADMIN, {}),
                (error) => {
                    assert.equal(error.status, 409);
                    assert.equal(error.code, 'ORG_DEACTIVATE_INSTEAD');
                    assert.deepEqual(error.references, ['stock history']);
                    assert.match(error.message, /DIAMOND RING/);
                    assert.match(error.message, /Others/);
                    return true;
                });
            assert.equal((await db.query('SELECT category_name FROM core.categories WHERE id = $1', [id])).rows[0].category_name, 'DIAMOND RING');
            await relinkStockHelpers();
            assert.deepEqual(await split(), before);
        });

        await t.test('the same name in a different main category is still allowed: that re-label is the point of the re-link', async () => {
            const id = await categoryId('PJWS SET');
            const updated = await updateCategory(id, { main_category: 'gold-plain', category_name: 'pjws set ' }, ADMIN, {});
            assert.equal(updated.main_category, 'gold-plain');
            assert.equal(updated.category_name, 'pjws set');
            await relinkStockHelpers();
            assert.deepEqual(await split(), { 'diamond-jewellery': [6, 720000], 'gold-plain': [4, 160000] },
                'the four pieces follow their category to its new main category; none becomes Others');
            // Put it back so the remaining subtests read the original figures.
            await updateCategory(id, { main_category: 'pjws', category_name: 'PJWS SET' }, ADMIN, {});
            await relinkStockHelpers();
            assert.deepEqual(await split(), before);
        });

        await t.test('deactivating is the safe correction: the mapping and every past figure survive', async () => {
            const id = await categoryId('DIAMOND RING');
            const off = await updateCategory(id, { main_category: 'diamond-jewellery', category_name: 'DIAMOND RING', is_active: false }, ADMIN, {});
            assert.equal(off.is_active, false);
            await relinkStockHelpers();
            assert.deepEqual(await split(), before, 'the re-link never reads is_active, so history is unaffected');
            const audited = (await db.query(`SELECT action FROM audit.entity_change_events
                WHERE entity_type = 'category' AND entity_id = $1 ORDER BY id DESC LIMIT 1`, [id])).rows[0];
            assert.equal(audited.action, 'deactivate');
        });

        await t.test('a category with no stock history behind it still deletes outright', async () => {
            const spare = await createCategory({ main_category: 'others', category_name: 'UNUSED FIXTURE' }, ADMIN, {});
            assert.equal(await deleteCategory(spare.id, ADMIN, { reason: 'Never used' }), true);
            assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM core.categories WHERE id = $1', [spare.id])).rows[0].n, 0);
            assert.deepEqual(await split(), before);
        });
    } finally {
        await disposable.close();
        await pool.end().catch(() => {});
    }
});
