-- Norm schema consolidation (W3-02). Existing tables only; no new table.
--
-- Until this migration the norm service ran these statements on request
-- paths: GET /api/org/norms/products, the MFG grid and MFG suggestions, and
-- product and slab writes. Each call ran ALTER TABLE, an MFG-type dedupe that
-- UPDATEs and DELETEs rows, and DROP INDEX + CREATE UNIQUE INDEX, which takes
-- an ACCESS EXCLUSIVE lock on inventory.stock_norm_products. The service no
-- longer issues any DDL. Apply this file before deploying that code.
--
-- Everything here already existed wherever the old runtime code had run once:
-- inventory.stock_norm_mfg_values and inventory.stock_norm_migrations were
-- created by that code, and 00-schemas.sql lists both as inventory tables.
--
-- Idempotent. Every statement is IF NOT EXISTS or guarded, nothing is dropped,
-- and the one-time avg_weight backfill is recorded in
-- inventory.stock_norm_migrations so it runs once only. Needs schema.sql first.
BEGIN;

-- 1. Columns and tables the norm service reads.
ALTER TABLE inventory.stock_norm_slabs
    ADD COLUMN IF NOT EXISTS avg_weight NUMERIC(14,3);
ALTER TABLE inventory.stock_norm_products
    ADD COLUMN IF NOT EXISTS norm_type VARCHAR(20) NOT NULL DEFAULT 'product';
ALTER TABLE inventory.stock_norm_products
    ADD COLUMN IF NOT EXISTS parent_product_id INTEGER
    REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE;

CREATE TABLE IF NOT EXISTS inventory.stock_norm_mfg_values (
    id          SERIAL        PRIMARY KEY,
    slab_id     INTEGER       NOT NULL REFERENCES inventory.stock_norm_slabs(id)    ON DELETE CASCADE,
    branch_id   INTEGER       NOT NULL REFERENCES core.branches(id)                 ON DELETE CASCADE,
    mfg_type_id INTEGER       NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
    norm_pcs    INTEGER       NOT NULL DEFAULT 0,
    updated_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    UNIQUE (slab_id, branch_id, mfg_type_id)
);
CREATE INDEX IF NOT EXISTS idx_mfg_values_slab   ON inventory.stock_norm_mfg_values (slab_id);
CREATE INDEX IF NOT EXISTS idx_mfg_values_branch ON inventory.stock_norm_mfg_values (branch_id);
CREATE INDEX IF NOT EXISTS idx_mfg_values_mfg    ON inventory.stock_norm_mfg_values (mfg_type_id);

-- One-shot tracker for heavy one-time norm updates.
CREATE TABLE IF NOT EXISTS inventory.stock_norm_migrations (
    flag        TEXT PRIMARY KEY,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note        TEXT
);

-- 2. MFG types are category-level: one row per main category and name,
--    compared case-insensitively. The oldest id is kept. The dedupe runs before
--    clearing parents so two legacy children with one name never collide.
--    Saved MFG and category values move to the kept row unless it already has
--    a value for that cell; for several duplicates, the most recently updated
--    value moves. A duplicate that a capacity scope or vendor mapping still
--    references is kept, so the restricting keys never abort this migration.
WITH duplicates AS (
    SELECT id, keep_id FROM (
        SELECT id, FIRST_VALUE(id) OVER (PARTITION BY main_category, UPPER(name) ORDER BY id) AS keep_id
          FROM inventory.stock_norm_products
         WHERE COALESCE(norm_type, 'product') = 'mfg_type'
    ) ranked
     WHERE id <> keep_id
), movable AS (
    SELECT DISTINCT ON (v.slab_id, v.branch_id, d.keep_id) v.id, d.keep_id
      FROM inventory.stock_norm_mfg_values v
      JOIN duplicates d ON d.id = v.mfg_type_id
     WHERE NOT EXISTS (SELECT 1 FROM inventory.stock_norm_mfg_values k
                        WHERE k.slab_id = v.slab_id AND k.branch_id = v.branch_id AND k.mfg_type_id = d.keep_id)
  ORDER BY v.slab_id, v.branch_id, d.keep_id, v.updated_at DESC, v.id DESC
)
UPDATE inventory.stock_norm_mfg_values v
   SET mfg_type_id = m.keep_id
  FROM movable m
 WHERE v.id = m.id;

DO $migration$
BEGIN
    IF to_regclass('inventory.stock_cat_norm_values') IS NOT NULL THEN
        WITH duplicates AS (
            SELECT id, keep_id FROM (
                SELECT id, FIRST_VALUE(id) OVER (PARTITION BY main_category, UPPER(name) ORDER BY id) AS keep_id
                  FROM inventory.stock_norm_products
                 WHERE COALESCE(norm_type, 'product') = 'mfg_type'
            ) ranked
             WHERE id <> keep_id
        ), movable AS (
            SELECT DISTINCT ON (v.branch_id, d.keep_id) v.id, d.keep_id
              FROM inventory.stock_cat_norm_values v
              JOIN duplicates d ON d.id = v.product_id
             WHERE NOT EXISTS (SELECT 1 FROM inventory.stock_cat_norm_values k
                                WHERE k.branch_id = v.branch_id AND k.product_id = d.keep_id)
          ORDER BY v.branch_id, d.keep_id, v.updated_at DESC, v.id DESC
        )
        UPDATE inventory.stock_cat_norm_values v
           SET product_id = m.keep_id
          FROM movable m
         WHERE v.id = m.id;
    END IF;
END $migration$;

DO $migration$
DECLARE
    scope_guard TEXT := CASE WHEN to_regclass('inventory.order_capacity_scopes') IS NULL THEN ''
        ELSE 'AND NOT EXISTS (SELECT 1 FROM inventory.order_capacity_scopes s WHERE s.norm_product_id = p.id)' END;
    mapping_guard TEXT := CASE WHEN to_regclass('inventory.vendor_product_norm_mappings') IS NULL THEN ''
        ELSE 'AND NOT EXISTS (SELECT 1 FROM inventory.vendor_product_norm_mappings m WHERE m.norm_product_id = p.id)' END;
BEGIN
    EXECUTE format($sql$
        WITH duplicates AS (
            SELECT id FROM (
                SELECT id, FIRST_VALUE(id) OVER (PARTITION BY main_category, UPPER(name) ORDER BY id) AS keep_id
                  FROM inventory.stock_norm_products
                 WHERE COALESCE(norm_type, 'product') = 'mfg_type'
            ) ranked
             WHERE id <> keep_id
        )
        DELETE FROM inventory.stock_norm_products p
         USING duplicates d
         WHERE p.id = d.id %s %s$sql$, scope_guard, mapping_guard);
END $migration$;

UPDATE inventory.stock_norm_products
   SET parent_product_id = NULL
 WHERE COALESCE(norm_type, 'product') = 'mfg_type'
   AND parent_product_id IS NOT NULL;

-- 3. (main_category, norm_type, name) is unique. Product and MFG-type creates
--    use ON CONFLICT on exactly these columns. schema.sql creates
--    uq_norm_products_scope_name over an expression that ON CONFLICT cannot
--    infer, so when that name is taken by another definition the exact-column
--    index gets its own name. An existing exact-column index is left alone.
DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_index i
         WHERE i.indrelid = 'inventory.stock_norm_products'::regclass
           AND i.indisunique
           AND i.indpred IS NULL
           AND i.indexprs IS NULL
           AND (SELECT array_agg(a.attname::text ORDER BY k.ord)
                  FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                  JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
               = ARRAY['main_category', 'norm_type', 'name']
    ) THEN
        IF to_regclass('inventory.uq_norm_products_scope_name') IS NULL THEN
            CREATE UNIQUE INDEX uq_norm_products_scope_name
                ON inventory.stock_norm_products (main_category, norm_type, name);
        ELSE
            CREATE UNIQUE INDEX IF NOT EXISTS uq_norm_products_type_name
                ON inventory.stock_norm_products (main_category, norm_type, name);
        END IF;
    END IF;
END $migration$;

-- 4. One-time avg_weight backfill (flag backfill_avg_weight_v1). Slabs that
--    predate stored averages get the boundary formula once: max × 0.80, or
--    min × 1.20 for the top slab. After that a NULL average is the user's
--    explicit choice and is never filled again.
DO $migration$
DECLARE
    filled INTEGER;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM inventory.stock_norm_migrations WHERE flag = 'backfill_avg_weight_v1') THEN
        WITH ranked AS (
            SELECT id, min_weight, max_weight,
                   ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY max_weight DESC, id DESC) AS rn
              FROM inventory.stock_norm_slabs
             WHERE avg_weight IS NULL
        )
        UPDATE inventory.stock_norm_slabs s
           SET avg_weight = CASE WHEN r.rn = 1 THEN r.min_weight * 1.20 ELSE r.max_weight * 0.80 END,
               updated_at = NOW()
          FROM ranked r
         WHERE s.id = r.id
           AND s.avg_weight IS NULL;
        GET DIAGNOSTICS filled = ROW_COUNT;
        INSERT INTO inventory.stock_norm_migrations (flag, note)
        VALUES ('backfill_avg_weight_v1',
                format('Filled %s slabs with boundary avg (max × 0.80 / min × 1.20 for top).', filled));
    END IF;
END $migration$;

COMMIT;
