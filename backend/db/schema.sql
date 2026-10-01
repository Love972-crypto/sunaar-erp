-- ════════════════════════════════════════════════════════════════════════
--   Sunaar The Jeweller ERP   |   PostgreSQL Schema (v3)
-- ════════════════════════════════════════════════════════════════════════
--   Schema layout (see backend/db/00-schemas.sql):
--     identity   → admins, password_resets
--     core       → branches, categories
--     hr         → employees
--     audit      → login_audit
--     inventory  → stock_snapshots*, stock_norm_*
--
--   `public` is intentionally kept clean of business tables. App code
--   relies on the connection's search_path (set in config/db.js) so
--   unqualified table names resolve to the correct schema.
-- ════════════════════════════════════════════════════════════════════════

-- ─── Drop v1 tables (dev) ────────────────────────────────────────────────
-- Pre-v2 deployments had `users` / `roles` in `public`. They never get
-- recreated; this block clears the leftover on upgrade. Qualified to
-- `public` so it never touches the v2 tables in their new schemas.
DROP TABLE IF EXISTS public.users           CASCADE;
DROP TABLE IF EXISTS public.roles           CASCADE;

-- ─── Branches ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS core.branches (
    id         SERIAL PRIMARY KEY,
    code       VARCHAR(20)  UNIQUE NOT NULL,
    name       VARCHAR(120) NOT NULL,
    city       VARCHAR(80),
    is_active  BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

INSERT INTO core.branches (code, name, city) VALUES
    ('HO',  'Head Office',      'Mumbai'),
    ('BR1', 'Andheri Showroom', 'Mumbai'),
    ('BR2', 'Bandra Showroom',  'Mumbai')
ON CONFLICT (code) DO NOTHING;

-- Additional showroom fields (per Organisation > Branches form)
ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS is_active  BOOLEAN     NOT NULL DEFAULT TRUE;
ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS location   VARCHAR(200);
ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS address    TEXT;
ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS state      VARCHAR(80);
ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS gmap_link  TEXT;
ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS sells      BOOLEAN     NOT NULL DEFAULT TRUE;
-- Name was a required column in v1; the Excel sheet doesn't carry one.
-- Drop the NOT NULL so we can default it to `location` when absent.
ALTER TABLE core.branches ALTER COLUMN name DROP NOT NULL;

-- ─── CATEGORIES ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS core.categories (
    id            SERIAL PRIMARY KEY,
    main_category VARCHAR(40)  NOT NULL
                  CHECK (main_category IN ('gold-plain', 'diamond-jewellery', 'pjws', 'others')),
    category_name VARCHAR(120) NOT NULL,
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (main_category, category_name)
);
CREATE INDEX IF NOT EXISTS idx_categories_main ON core.categories (main_category);
CREATE INDEX IF NOT EXISTS idx_categories_name ON core.categories (LOWER(category_name));

-- ─── ADMINS  (super_admin, admin) ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS identity.admins (
    id            SERIAL PRIMARY KEY,
    full_name     VARCHAR(120) NOT NULL,
    email         VARCHAR(180) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(20)  NOT NULL
                  CHECK (role IN ('super_admin', 'admin')),
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    session_version INTEGER NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admins_email_lc ON identity.admins (LOWER(email));

-- ─── EMPLOYEES  (branch_manager, manager, user, …) ──────────────────────
-- email and password_hash may be NULL only for 'other_staff' (an Other Staff
-- member with no login): employees_login_check below.
CREATE TABLE IF NOT EXISTS hr.employees (
    id            SERIAL PRIMARY KEY,
    emp_code      VARCHAR(40)  UNIQUE NOT NULL,
    full_name     VARCHAR(120) NOT NULL,
    email         VARCHAR(180) UNIQUE,
    password_hash VARCHAR(255),
    role          VARCHAR(20)  NOT NULL
                  CHECK (role IN ('branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory', 'other_staff')),
    branch_id     INTEGER      NOT NULL REFERENCES core.branches(id),
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    session_version INTEGER NOT NULL DEFAULT 0,
    other_staff_branch_id INTEGER REFERENCES core.branches(id),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_employees_email_lc    ON hr.employees (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_employees_emp_code_uc ON hr.employees (UPPER(emp_code));
CREATE INDEX IF NOT EXISTS idx_employees_branch      ON hr.employees (branch_id);

-- Keep existing deployments in sync with the current employee role set.
-- KEEP IN STEP with migrations/2026_09_27_floor_greeter.sql, which re-adds
-- this same CHECK on every run: a list missing a role in use fails the deploy.
ALTER TABLE hr.employees DROP CONSTRAINT IF EXISTS employees_role_check;
ALTER TABLE hr.employees
    ADD CONSTRAINT employees_role_check
    CHECK (role IN ('branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory', 'other_staff'));

-- Owner 1-Oct-2026: Other Staff are Users too, paid by that role. Only that
-- role may have no login (no email, no password); every other role signs in.
ALTER TABLE hr.employees ALTER COLUMN email DROP NOT NULL;
ALTER TABLE hr.employees ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE hr.employees DROP CONSTRAINT IF EXISTS employees_login_check;
ALTER TABLE hr.employees
    ADD CONSTRAINT employees_login_check
    CHECK (role = 'other_staff' OR (email IS NOT NULL AND password_hash IS NOT NULL));

-- The "count in Other Staff incentive" toggle: a login account with no
-- incentive of its own (inventory, branch manager) counted as Other Staff of
-- this one showroom. NULL = not counted.
ALTER TABLE hr.employees ADD COLUMN IF NOT EXISTS other_staff_branch_id INTEGER REFERENCES core.branches(id);

-- Multi-branch access: every employee carries a normalized array of branches.
-- For manager / user / single-branch staff it'll have one element.
-- For branch_manager it can carry many.  The single `branch_id` column is the
-- "primary" — first element of branch_ids — kept for back-compat & quick joins.
ALTER TABLE hr.employees ADD COLUMN IF NOT EXISTS branch_ids INTEGER[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_employees_branch_ids ON hr.employees USING GIN (branch_ids);

-- Backfill branch_ids = [branch_id] for any pre-existing rows.
UPDATE hr.employees SET branch_ids = ARRAY[branch_id]
 WHERE branch_id IS NOT NULL AND (branch_ids IS NULL OR cardinality(branch_ids) = 0);

-- ─── Non-login staff: Other Staff ───────────────────────────────────────
--   These people do NOT log in (no email / password) but must be tracked so
--   their incentive / scoring can be calculated. RSO (role 'user'), Manager
--   (role 'manager') and — since 2026-09 — Floor Manager (role 'floor_manager')
--   are all LOGIN accounts in hr.employees; THIS table now supplies
--   other_staff only. 'floor_manager' stays legal in the CHECK below so any
--   row predating that move still reads back, and computeStaffPayout UNIONs
--   employees + staff for exactly that reason. Kept out of hr.employees so the
--   auth table stays pure. Keyed by emp_code — the same identity the incentive
--   engine matches on. emp_code must be globally unique across both tables
--   (guarded in code, both directions: staff.service.js + user.service.js).
CREATE TABLE IF NOT EXISTS hr.staff (
    id          SERIAL PRIMARY KEY,
    emp_code    VARCHAR(40)  UNIQUE NOT NULL,
    full_name   VARCHAR(120) NOT NULL,
    staff_role  VARCHAR(20)  NOT NULL
                CHECK (staff_role IN ('floor_manager', 'other_staff')),
    branch_id   INTEGER      NOT NULL REFERENCES core.branches(id),
    is_active   BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_staff_emp_code_uc ON hr.staff (UPPER(emp_code));
CREATE INDEX IF NOT EXISTS idx_staff_branch      ON hr.staff (branch_id);
CREATE INDEX IF NOT EXISTS idx_staff_role        ON hr.staff (staff_role);

-- ─── Password-reset OTPs (cross-table) ──────────────────────────────────
--   Tracks which table the account lives in so we can route the reset back.
CREATE TABLE IF NOT EXISTS identity.password_resets (
    id           SERIAL PRIMARY KEY,
    account_type VARCHAR(10)  NOT NULL CHECK (account_type IN ('admin', 'employee')),
    account_id   INTEGER      NOT NULL,
    otp_hash     VARCHAR(255) NOT NULL,
    attempts     SMALLINT     NOT NULL DEFAULT 0,
    consumed_at  TIMESTAMPTZ,
    expires_at   TIMESTAMPTZ  NOT NULL,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pwd_resets_active
    ON identity.password_resets (account_type, account_id, consumed_at, expires_at);

-- ─── Login audit (cross-table) ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS audit.login_audit (
    id           BIGSERIAL PRIMARY KEY,
    account_type VARCHAR(10),
    account_id   INTEGER,
    identifier   VARCHAR(180) NOT NULL,    -- email OR emp_code attempted
    success      BOOLEAN      NOT NULL,
    ip           VARCHAR(64),
    user_agent   VARCHAR(255),
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_login_audit_id_time
    ON audit.login_audit (LOWER(identifier), created_at DESC);

-- ─── Stock snapshots (day-wise dedup, dynamic schema) ──────────────────
--   This is the "base" table.  The SP_StockReportsAllBranchsInHo
--   recordset columns (e.g. "TagId", "BranchCode", "GrossWt",
--   "NetWt", "Amount", etc.) are added dynamically the FIRST time the
--   refresh runs — see stockStorage.service.js.  After auto-evolution
--   the table mirrors the MSSQL recordset 1:1.
--
--   System / helper columns are prefixed with underscore so they never
--   collide with SP column names.

CREATE TABLE IF NOT EXISTS inventory.stock_snapshots (
    id            BIGSERIAL PRIMARY KEY,
    snapshot_date DATE         NOT NULL,
    source        VARCHAR(20)  NOT NULL DEFAULT 'manual',  -- 'manual' | 'cron'
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

    -- Helper columns extracted from the SP row (always populated).
    _tag_id       VARCHAR(120) NOT NULL,
    _branch_code  VARCHAR(120),
    _category     VARCHAR(120),

    -- SP columns get appended dynamically via ALTER TABLE ADD COLUMN.

    UNIQUE (snapshot_date, _tag_id)
);

CREATE INDEX IF NOT EXISTS idx_stock_date_desc   ON inventory.stock_snapshots (snapshot_date DESC);
CREATE INDEX IF NOT EXISTS idx_stock_date_cat    ON inventory.stock_snapshots (snapshot_date DESC, _category);
CREATE INDEX IF NOT EXISTS idx_stock_date_branch ON inventory.stock_snapshots (snapshot_date DESC, _branch_code);
CREATE INDEX IF NOT EXISTS idx_stock_tag         ON inventory.stock_snapshots (_tag_id);
-- GAP-06. category.service.js refuses to delete or rename a category that
-- labels stock history, with EXISTS over UPPER(BTRIM(_category)). When the
-- category HAS history, EXISTS stops at the first row; when it has none -- the
-- ordinary delete of an unused entry -- it must read every row before it can
-- answer false, and this is the largest table in the database (one row per tag
-- per showroom per day, kept forever). That scan runs inside the admin's own
-- request transaction while the category row is held FOR UPDATE, so it needs
-- an index on the exact expression the check compares.
CREATE INDEX IF NOT EXISTS idx_stock_category_upper ON inventory.stock_snapshots ((UPPER(BTRIM(_category))));

-- ─── Stock helper columns: link each row to its branch + main_category ─
-- _branch_id      :  branches.id where branches.code matches the SP's
--                    LOCATION field (e.g., LOCATION 'CHK' → branches.id of CHK)
-- _main_category  :  one of 'gold-plain' | 'diamond-jewellery' | 'pjws' |
--                    'others', looked up via categories.category_name
--                    matched against the SP's CATEGORY value.
ALTER TABLE inventory.stock_snapshots ADD COLUMN IF NOT EXISTS _branch_id     INTEGER;
ALTER TABLE inventory.stock_snapshots ADD COLUMN IF NOT EXISTS _main_category VARCHAR(80);

-- ─── The natural key includes the showroom ─────────────────────────────
-- The SP returns one row per (date, tag, branch), so a tag transferred
-- between showrooms legitimately produces TWO rows for one snapshot_date.
-- The narrow (snapshot_date, _tag_id) key above silently dropped one of them
-- through ON CONFLICT and under-counted the receiving showroom, and
-- stockStorage.service.js inserts against the widened key by name. The widen
-- belongs to migrations/2026_05_28_stock_uk_branch_fix.sql (which also dedupes
-- and backfills _branch_id); it is repeated here, under the SAME constraint
-- name so that file then finds it and does nothing, so a freshly created
-- database is correct on its own and the stock import cannot fail on its very
-- first run. Idempotent: it only ever runs while the narrow key is still in
-- place.
DO $stock_uk$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'inventory.stock_snapshots'::regclass
           AND conname  = 'stock_snapshots_snapshot_date_tag_branch_key'
    ) THEN
        RETURN;                                     -- already widened (the live database)
    END IF;
    -- Only the migration dedupes. If this database somehow holds rows that
    -- would violate the widened key, leave it to that file rather than abort
    -- the deploy here. This scan runs only while the key is still narrow.
    IF EXISTS (
        SELECT 1 FROM inventory.stock_snapshots
         WHERE _tag_id IS NOT NULL AND _branch_id IS NOT NULL
         GROUP BY snapshot_date, _tag_id, _branch_id
        HAVING COUNT(*) > 1
    ) THEN
        RAISE NOTICE '[schema] stock_snapshots holds duplicate (date, tag, branch) rows; migrations/2026_05_28_stock_uk_branch_fix.sql dedupes and widens the key.';
        RETURN;
    END IF;
    ALTER TABLE inventory.stock_snapshots
        DROP CONSTRAINT IF EXISTS stock_snapshots_snapshot_date__tag_id_key;
    ALTER TABLE inventory.stock_snapshots
        ADD CONSTRAINT stock_snapshots_snapshot_date_tag_branch_key
        UNIQUE (snapshot_date, _tag_id, _branch_id);
END
$stock_uk$;
CREATE INDEX IF NOT EXISTS idx_stock_branch_id     ON inventory.stock_snapshots (snapshot_date DESC, _branch_id);
CREATE INDEX IF NOT EXISTS idx_stock_main_category ON inventory.stock_snapshots (snapshot_date DESC, _main_category);

-- Backfill _category from any SP column whose name looks like a category
-- (handles typo "Categary", different cases, etc.).  Dynamic lookup
-- because the SP-derived columns are created on-the-fly.
DO $$
DECLARE
    cat_col TEXT;
BEGIN
    SELECT column_name INTO cat_col
      FROM information_schema.columns
     WHERE table_schema = 'inventory'
       AND table_name   = 'stock_snapshots'
       AND column_name ~* '^(item|stock|product|main|sub)?_?categ[a-z]*ry$'
     ORDER BY length(column_name)
     LIMIT 1;
    IF cat_col IS NOT NULL THEN
        EXECUTE format(
            'UPDATE inventory.stock_snapshots SET _category = %I::text
               WHERE _category IS NULL AND %I IS NOT NULL', cat_col, cat_col);
        RAISE NOTICE 'Backfilled stock_snapshots._category from column "%"', cat_col;
    END IF;
END $$;

-- _branch_id link
UPDATE inventory.stock_snapshots ss
   SET _branch_id = b.id
  FROM core.branches b
 WHERE ss._branch_id IS NULL
   AND ss._branch_code IS NOT NULL
   AND UPPER(b.code) = UPPER(ss._branch_code);

-- _main_category exact match against categories table
UPDATE inventory.stock_snapshots ss
   SET _main_category = c.main_category
  FROM core.categories c
 WHERE ss._main_category IS NULL
   AND ss._category IS NOT NULL
   AND UPPER(c.category_name) = UPPER(ss._category);

-- Fuzzy fallback: catch common cases without explicit category mapping.
UPDATE inventory.stock_snapshots
   SET _main_category =
       CASE
           WHEN UPPER(_category) LIKE '%GOLD PLAIN%'      THEN 'gold-plain'
           WHEN UPPER(_category) LIKE '%PLAIN GOLD%'      THEN 'gold-plain'
           WHEN UPPER(_category) LIKE '%DIAMOND%'         THEN 'diamond-jewellery'
           WHEN UPPER(_category) LIKE '%PJWS%'            THEN 'pjws'
           WHEN UPPER(_category) LIKE '%PRECIOUS JEWEL%'  THEN 'pjws'
       END
 WHERE _main_category IS NULL
   AND _category IS NOT NULL;

-- Snapshot runs audit (records each refresh: how many inserted vs skipped)
CREATE TABLE IF NOT EXISTS inventory.stock_snapshot_runs (
    id            BIGSERIAL PRIMARY KEY,
    snapshot_date DATE NOT NULL,
    source        VARCHAR(20) NOT NULL,
    total_rows    INTEGER NOT NULL DEFAULT 0,
    inserted      INTEGER NOT NULL DEFAULT 0,
    skipped       INTEGER NOT NULL DEFAULT 0,
    duration_ms   INTEGER,
    error         TEXT,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stock_runs_date ON inventory.stock_snapshot_runs (snapshot_date DESC, created_at DESC);

-- ─── STOCK NORMS ───────────────────────────────────────────────────────
-- Admin manually sets target piece counts per (product × weight-slab ×
-- branch).  Actuals come later from stock_snapshots by bucketing each
-- stock row's NW into the right slab.
--
-- Hierarchy:
--   stock_norm_products  →  stock_norm_slabs  →  stock_norm_values
-- ─────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS inventory.stock_norm_products (
    id            SERIAL PRIMARY KEY,
    main_category VARCHAR(40)  NOT NULL,
    name          VARCHAR(120) NOT NULL,
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    sort_order    INTEGER      NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (main_category, name)
);
CREATE INDEX IF NOT EXISTS idx_norm_products_main ON inventory.stock_norm_products (main_category, sort_order, id);

-- Hide flag: admins can hide products from the Category Norm matrix view
-- without deleting them. Hidden products are excluded from totals but
-- still visible in a "Show hidden" panel.
ALTER TABLE inventory.stock_norm_products
    ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;

-- Norm type discriminator + parent linkage: MFG-Type rows are children of
-- a PRODUCT row (parent_product_id). For product rows, parent is NULL.
-- The MFG-Type tab inside each product manages these children.
ALTER TABLE inventory.stock_norm_products
    ADD COLUMN IF NOT EXISTS norm_type VARCHAR(20) NOT NULL DEFAULT 'product'
    CHECK (norm_type IN ('product', 'mfg_type'));
ALTER TABLE inventory.stock_norm_products
    ADD COLUMN IF NOT EXISTS parent_product_id INTEGER
    REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_norm_products_parent
    ON inventory.stock_norm_products (parent_product_id) WHERE parent_product_id IS NOT NULL;

-- Replace the old (main_category, name) unique constraint with one that
-- also scopes by norm_type + parent. Same MFG type name can exist under
-- multiple products without colliding.
ALTER TABLE inventory.stock_norm_products
    DROP CONSTRAINT IF EXISTS stock_norm_products_main_category_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_norm_products_scope_name
    ON inventory.stock_norm_products (main_category, norm_type, COALESCE(parent_product_id, 0), name);

-- Stock-turn divisor: per-product number. When set, the frontend divides
-- previous-FY sales (pcs / weight / carat) by this value to display a
-- target stock-on-hand for that product. NULL or 0 = no division (raw
-- FY sales shown).
ALTER TABLE inventory.stock_norm_products
    ADD COLUMN IF NOT EXISTS stock_turn_divisor INTEGER;

CREATE TABLE IF NOT EXISTS inventory.stock_norm_slabs (
    id          SERIAL PRIMARY KEY,
    product_id  INTEGER       NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
    min_weight  NUMERIC(12,3) NOT NULL,
    max_weight  NUMERIC(12,3) NOT NULL,
    sort_order  INTEGER       NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    CHECK (max_weight >= min_weight)
);
CREATE INDEX IF NOT EXISTS idx_norm_slabs_product ON inventory.stock_norm_slabs (product_id, sort_order, min_weight);

-- Per-MFG-type values: same shape as stock_norm_values but keyed by
-- mfg_type_id (= child product id). Slabs come from the parent product.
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

CREATE TABLE IF NOT EXISTS inventory.stock_norm_values (
    id          SERIAL PRIMARY KEY,
    slab_id     INTEGER       NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE CASCADE,
    branch_id   INTEGER       NOT NULL REFERENCES core.branches(id)              ON DELETE CASCADE,
    norm_pcs    INTEGER       NOT NULL DEFAULT 0,
    updated_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    UNIQUE (slab_id, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_norm_values_slab   ON inventory.stock_norm_values (slab_id);
CREATE INDEX IF NOT EXISTS idx_norm_values_branch ON inventory.stock_norm_values (branch_id);

-- ─── Category-level norms (per product × branch, in weight/carat) ───
-- Separate from stock_norm_values which is slab-based piece counts.
-- This is the "Diamond Norms" / "Gold Plain Norms" matrix - a single
-- norm value (in carat for Diamond, grams for everything else) per
-- (product, branch). Actuals come from SUM of stock_snapshots weights.
CREATE TABLE IF NOT EXISTS inventory.stock_cat_norm_values (
    id          SERIAL PRIMARY KEY,
    product_id  INTEGER       NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE CASCADE,
    branch_id   INTEGER       NOT NULL REFERENCES core.branches(id)                 ON DELETE CASCADE,
    norm_value  NUMERIC(14,3) NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    UNIQUE (product_id, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_cat_norm_values_product ON inventory.stock_cat_norm_values (product_id);
CREATE INDEX IF NOT EXISTS idx_cat_norm_values_branch  ON inventory.stock_cat_norm_values (branch_id);
