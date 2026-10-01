/* GAP-06 part (2): the "N pieces need category mapping" banner must be able to fire.
 *
 * inventory.stock_snapshots keeps the SOURCE category text in `_category` and
 * the mapped slug in `_main_category`. The re-link (stockStorage.service.js
 * relinkStockHelpers, step 5) BLANKS `_main_category` for any row whose
 * `_category` no longer matches a categories row, and every reader then shows
 * a blank as "Others" (stock.controller.js, insights.service.js).
 *
 * The overall read's `unclassified_pieces` FILTER used to be
 *   ss._main_category IS NOT NULL AND ss._main_category NOT IN (the four slugs)
 * which the re-link can never produce, so the banner at
 * web/src/pages/stock/StockDashboard.jsx:527 could never fire and the silent
 * re-labelling this gap is named after stayed silent. This suite proves the
 * corrected FILTER counts a blank mapping that HAS source text, still leaves a
 * row with no source text at all out (that is not a mapping the owner can
 * make), and it re-runs the OLD expression on the same rows to show it
 * answered 0.
 *
 * Contract: set STOCK_UNCLASSIFIED_TEST_URL to a freshly created, EMPTY
 * loopback database named sunaar_stock_unclassified_test_<suffix>, with
 * DB_NAME naming the same database (the suite drives the application pool
 * through stockReadDb). Drop it afterwards.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { overviewInsights } from '../src/services/insights.service.js';
import { relinkStockHelpers } from '../src/services/stockStorage.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('STOCK_UNCLASSIFIED_TEST_URL',
    /^sunaar_stock_unclassified_test_[a-z0-9_]+$/, { appPool: pool });

const DATE = '2026-09-12';
const VIEWER = Object.freeze({ role: 'manager', account_type: 'employee', sub: 2, branch_ids: [1] });

/* The exact FILTER this read carried before GAP-06 part (2). */
const OLD_FILTER = `ss._main_category IS NOT NULL AND ss._main_category NOT IN ('gold-plain','diamond-jewellery','pjws','others')`;
/* The corrected FILTER, copied from insights.service.js overallSql. */
const NEW_FILTER = `(ss._main_category IS NULL AND NULLIF(BTRIM(ss._category), '') IS NOT NULL)
                 OR (ss._main_category IS NOT NULL AND ss._main_category NOT IN ('gold-plain','diamond-jewellery','pjws','others'))`;

test('a blank category mapping with source text is counted as needing mapping; a row with no source text is not', {
    skip: disposable.skip,
    timeout: 120000,
}, async (t) => {
    const db = disposable.pool;
    const bothFilters = async () => (await db.query(
        `SELECT COUNT(*) FILTER (WHERE ${OLD_FILTER})::int AS old_count,
                COUNT(*) FILTER (WHERE ${NEW_FILTER})::int AS new_count
           FROM inventory.stock_snapshots ss
          WHERE ss.snapshot_date = $1`, [DATE])).rows[0];
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA audit;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT, name TEXT, is_active BOOLEAN, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE
            CREATE TABLE core.categories (id SERIAL PRIMARY KEY, main_category TEXT NOT NULL, category_name TEXT NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                UNIQUE (main_category, category_name));
            CREATE TABLE inventory.stock_snapshots (id BIGSERIAL, snapshot_date DATE, _branch_id INTEGER, _branch_code TEXT, _tag_id TEXT,
                _category TEXT, _main_category TEXT, source TEXT, created_at TIMESTAMPTZ DEFAULT NOW(),
                "NW" TEXT, "Carat" TEXT, "AGE" TEXT, "AGE_HO" TEXT, "Stock_Value" TEXT, "Product" TEXT, "KT" TEXT, "VENDERNAME" TEXT);
            CREATE TABLE inventory.stock_snapshot_runs (id BIGSERIAL, snapshot_date DATE, source TEXT, total_rows INTEGER,
                inserted INTEGER, skipped INTEGER, duration_ms INTEGER, error TEXT, created_at TIMESTAMPTZ);
            CREATE TABLE audit.stock_order_events (id BIGSERIAL, event_type TEXT, reason TEXT, after_state JSONB);
            INSERT INTO core.branches VALUES (1, 'B01', 'Fixture showroom', TRUE, '2020-01-01');
            INSERT INTO core.categories (main_category, category_name) VALUES ('gold-plain', 'RING'), ('others', 'MISC');`);

        /* Six pieces on one trading day. Only the two blank mappings that still
           carry source category text are a mapping the owner can make. */
        await db.query(`INSERT INTO inventory.stock_snapshots
                (snapshot_date, _branch_id, _branch_code, _tag_id, _category, "NW", "Carat", "AGE", "AGE_HO", "Stock_Value", "Product", "KT", "VENDERNAME")
            VALUES ($1, 1, 'B01', 'MAPPED',    'RING',            '1', '0', '10', '10', '100', 'RING',  '22', 'VENDOR'),
                   ($1, 1, 'B01', 'OTHERS',    'MISC',            '1', '0', '10', '10', '100', 'MISC',  '22', 'VENDOR'),
                   ($1, 1, 'B01', 'UNMAPPED1', 'UNMAPPED CHAIN',  '1', '0', '10', '10', '100', 'CHAIN', '22', 'VENDOR'),
                   ($1, 1, 'B01', 'UNMAPPED2', '  Spaced Text  ', '1', '0', '10', '10', '100', 'CHAIN', '22', 'VENDOR'),
                   ($1, 1, 'B01', 'NOTEXT',    NULL,              '1', '0', '10', '10', '100', 'CHAIN', '22', 'VENDOR'),
                   ($1, 1, 'B01', 'BLANKTEXT', '   ',             '1', '0', '10', '10', '100', 'CHAIN', '22', 'VENDOR')`, [DATE]);

        /* The real re-link decides every mapping; nothing is hand-set here. */
        await relinkStockHelpers();
        const mapped = Object.fromEntries((await db.query(
            `SELECT _tag_id, COALESCE(_main_category, '(blank)') AS cat FROM inventory.stock_snapshots ORDER BY _tag_id`)).rows
            .map((row) => [row._tag_id, row.cat]));
        assert.deepEqual(mapped, {
            MAPPED: 'gold-plain', OTHERS: 'others',
            UNMAPPED1: '(blank)', UNMAPPED2: '(blank)', NOTEXT: '(blank)', BLANKTEXT: '(blank)',
        }, 'the re-link blanks every mapping it cannot make, source text or not');

        await t.test('the banner fires: the two blank mappings that carry source text are counted', async () => {
            const overview = await overviewInsights({ user: VIEWER, date: DATE });
            assert.equal(overview.totals.pieces, 6);
            assert.equal(overview.totals.unclassifiedPieces, 2,
                'UNMAPPED CHAIN and "  Spaced Text  " need a mapping; NULL and "   " do not, and the two mapped rows do not');
            assert.ok(Number(overview.totals.unclassifiedPieces) > 0,
                'this is exactly the StockDashboard.jsx:527 predicate, so "2 pieces need category mapping." now renders');
        });

        await t.test('the expression this read carried before GAP-06 part (2) answered 0 on the very same rows', async () => {
            assert.deepEqual(await bothFilters(), { old_count: 0, new_count: 2 },
                'the old FILTER could never see a re-linked blank mapping: that is why the banner was silent');
        });

        await t.test('a piece with no source category text is never counted, and neither is a mapped one', async () => {
            await db.query(`DELETE FROM inventory.stock_snapshots WHERE _tag_id IN ('UNMAPPED1', 'UNMAPPED2')`);
            const overview = await overviewInsights({ user: VIEWER, date: DATE });
            assert.equal(overview.totals.pieces, 4);
            assert.equal(overview.totals.unclassifiedPieces, 0,
                'no owner action is possible for a row the source never gave a category, so the banner stays silent');
            assert.deepEqual(await bothFilters(), { old_count: 0, new_count: 0 }, 'and the corrected FILTER does not over-count');
        });
    } finally {
        await disposable.close();
        await pool.end().catch(() => {});
    }
});
