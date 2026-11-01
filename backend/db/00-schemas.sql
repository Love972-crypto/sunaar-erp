/* ───────────────────────────────────────────────────────────────────────
   Schema layout — public must stay empty of business tables.

   Logical homes:
     identity   → admins, password_resets
     core       → branches, categories
     hr         → employees
     audit      → login_audit
     inventory  → stock_snapshots, stock_snapshot_runs,
                  stock_norm_products, stock_norm_slabs,
                  stock_norm_values, stock_norm_mfg_values,
                  stock_cat_norm_values, stock_norm_migrations
     training   → content_items, engagement_sessions
     integrations → encrypted external-service connections, projections,
                    and durable Sales/Kitty sync jobs, attempts, checkpoints

   This file:
     1. Creates the schemas (idempotent).
     2. Moves each business table out of `public` if it still lives there.
        Uses ALTER TABLE … SET SCHEMA so existing data, FK constraints,
        indexes, and dependent objects move with the table — no data
        copy, no FK rewiring needed (Postgres tracks dependencies by
        OID, not by schema name).

   Must run BEFORE schema.sql / sales-schema.sql / payments-schema.sql
   so the rest of the bootstrap finds the tables in their new homes.
   Search_path is set on the pool (see config/db.js) so app code can
   keep using unqualified table names.
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS hr;
CREATE SCHEMA IF NOT EXISTS audit;
CREATE SCHEMA IF NOT EXISTS inventory;
CREATE SCHEMA IF NOT EXISTS crm;
CREATE SCHEMA IF NOT EXISTS vendors;
CREATE SCHEMA IF NOT EXISTS targets;
CREATE SCHEMA IF NOT EXISTS collections;
CREATE SCHEMA IF NOT EXISTS kitty;
CREATE SCHEMA IF NOT EXISTS orders;
CREATE SCHEMA IF NOT EXISTS training;
CREATE SCHEMA IF NOT EXISTS integrations;
/* Owner-named domains (2026-06-13): Google review exports + the showroom
   customer-reference (referral) register. Tables live in
   google-reviews-schema.sql / customer-reference-schema.sql. */
CREATE SCHEMA IF NOT EXISTS google_reviews;
CREATE SCHEMA IF NOT EXISTS customer_reference;

/* Move tables out of `public` exactly once. Guard each ALTER with a
   look-up so re-runs after the move are no-ops (and so fresh installs
   that never had a public copy don't error). */
DO $move_tables$
DECLARE
    moves CONSTANT TEXT[][] := ARRAY[
        ['admins',                 'identity'],
        ['password_resets',        'identity'],
        ['branches',               'core'],
        ['categories',             'core'],
        ['employees',              'hr'],
        ['login_audit',            'audit'],
        ['stock_snapshots',        'inventory'],
        ['stock_snapshot_runs',    'inventory'],
        ['stock_norm_products',    'inventory'],
        ['stock_norm_slabs',       'inventory'],
        ['stock_norm_values',      'inventory'],
        ['stock_norm_mfg_values',  'inventory'],
        ['stock_cat_norm_values',  'inventory'],
        ['stock_norm_migrations',  'inventory']
    ];
    tbl  TEXT;
    dest TEXT;
    i    INT;
BEGIN
    FOR i IN 1 .. array_length(moves, 1) LOOP
        tbl  := moves[i][1];
        dest := moves[i][2];
        IF EXISTS (
            SELECT 1 FROM information_schema.tables
             WHERE table_schema = 'public'
               AND table_name   = tbl
               AND table_type   = 'BASE TABLE'
        ) THEN
            EXECUTE format('ALTER TABLE public.%I SET SCHEMA %I', tbl, dest);
            RAISE NOTICE 'Moved public.% → %.%', tbl, dest, tbl;
        END IF;
    END LOOP;
END
$move_tables$;
