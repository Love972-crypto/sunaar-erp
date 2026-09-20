-- Approved 2026-09-13. Additive only: no legacy order is assumed received,
-- no product name is automatically mapped, no snapshot is certified complete.
BEGIN;

CREATE TABLE IF NOT EXISTS inventory.order_capacity_scopes (
    id BIGSERIAL PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    norm_product_id INTEGER NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE RESTRICT,
    norm_slab_id INTEGER NOT NULL REFERENCES inventory.stock_norm_slabs(id) ON DELETE RESTRICT,
    measurement_basis TEXT NOT NULL CHECK (measurement_basis IN ('net_weight_g', 'diamond_carat')),
    min_weight NUMERIC(12,3) NOT NULL CHECK (min_weight >= 0),
    max_weight NUMERIC(12,3) NOT NULL CHECK (max_weight >= min_weight),
    upper_inclusive BOOLEAN NOT NULL,
    stock_product_column TEXT NOT NULL,
    stock_product_value TEXT NOT NULL CHECK (BTRIM(stock_product_value) <> ''),
    stock_measurement_column TEXT NOT NULL,
    stock_category_value TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','review_required','inactive')),
    reviewed_by_type TEXT NOT NULL,
    reviewed_by_id INTEGER NOT NULL,
    review_reason TEXT NOT NULL,
    reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    stock_state TEXT NOT NULL DEFAULT 'unavailable' CHECK (stock_state IN ('unavailable','incomplete','complete')),
    stock_pcs INTEGER CHECK (stock_pcs >= 0),
    stock_snapshot_date DATE,
    stock_as_of TIMESTAMPTZ,
    stock_valid_until TIMESTAMPTZ,
    stock_source_reference TEXT,
    stock_snapshot_fingerprint TEXT,
    stock_basis TEXT NOT NULL DEFAULT 'on_hand_all_tags',
    stock_eligibility_column TEXT,
    stock_eligible_values TEXT[],
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (branch_id, norm_slab_id),
    CHECK (stock_state <> 'complete' OR (stock_pcs IS NOT NULL AND stock_snapshot_date IS NOT NULL
        AND stock_as_of IS NOT NULL AND stock_valid_until > stock_as_of
        AND stock_source_reference IS NOT NULL AND stock_snapshot_fingerprint IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_capacity_scope_branch_product
    ON inventory.order_capacity_scopes (branch_id, norm_product_id);
-- Norm stock basis (owner decision OQ-09, 14-Sep-2026; W9-03). S counts every
-- on-hand tag of the reviewed bucket ('on_hand_all_tags', the owner's rule and
-- the default for every existing scope). A reviewer may narrow one scope to an
-- explicit eligibility filter ('eligible_tags': one stock source column and its
-- eligible values); publication, the commit baseline count and receipt
-- reconciliation then count only matching tags. Additive and idempotent.
ALTER TABLE inventory.order_capacity_scopes ADD COLUMN IF NOT EXISTS stock_basis TEXT NOT NULL DEFAULT 'on_hand_all_tags';
ALTER TABLE inventory.order_capacity_scopes ADD COLUMN IF NOT EXISTS stock_eligibility_column TEXT;
ALTER TABLE inventory.order_capacity_scopes ADD COLUMN IF NOT EXISTS stock_eligible_values TEXT[];
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conrelid = 'inventory.order_capacity_scopes'::regclass
                      AND conname = 'order_capacity_scopes_stock_basis_valid') THEN
        ALTER TABLE inventory.order_capacity_scopes ADD CONSTRAINT order_capacity_scopes_stock_basis_valid CHECK (
            (stock_basis = 'on_hand_all_tags' AND stock_eligibility_column IS NULL AND stock_eligible_values IS NULL)
            OR (stock_basis = 'eligible_tags' AND NULLIF(BTRIM(stock_eligibility_column), '') IS NOT NULL
                AND cardinality(stock_eligible_values) > 0 AND array_position(stock_eligible_values, NULL) IS NULL));
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS inventory.vendor_product_norm_mappings (
    id BIGSERIAL PRIMARY KEY,
    vendor_id INTEGER NOT NULL REFERENCES vendors.accounts(id) ON DELETE RESTRICT,
    vendor_product_id INTEGER REFERENCES vendors.products(id) ON DELETE RESTRICT,
    replacement_product_code TEXT,
    norm_product_id INTEGER NOT NULL REFERENCES inventory.stock_norm_products(id) ON DELETE RESTRICT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    reviewed_by_type TEXT NOT NULL,
    reviewed_by_id INTEGER NOT NULL,
    review_reason TEXT NOT NULL,
    reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((vendor_product_id IS NOT NULL AND replacement_product_code IS NULL)
        OR (vendor_product_id IS NULL AND NULLIF(BTRIM(replacement_product_code),'') IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_capacity_catalog_mapping
    ON inventory.vendor_product_norm_mappings (vendor_id, vendor_product_id) WHERE vendor_product_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_capacity_replacement_mapping
    ON inventory.vendor_product_norm_mappings (vendor_id, replacement_product_code) WHERE vendor_product_id IS NULL;

CREATE TABLE IF NOT EXISTS inventory.order_commitments (
    id BIGSERIAL PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES vendors.orders(id) ON DELETE RESTRICT,
    order_line_id INTEGER NOT NULL UNIQUE REFERENCES vendors.order_items(id) ON DELETE RESTRICT,
    scope_id BIGINT NOT NULL REFERENCES inventory.order_capacity_scopes(id) ON DELETE RESTRICT,
    mapping_id BIGINT NOT NULL REFERENCES inventory.vendor_product_norm_mappings(id) ON DELETE RESTRICT,
    committed_pcs INTEGER NOT NULL CHECK (committed_pcs > 0),
    cancelled_pcs INTEGER NOT NULL DEFAULT 0 CHECK (cancelled_pcs >= 0),
    reflected_pcs INTEGER NOT NULL DEFAULT 0 CHECK (reflected_pcs >= 0),
    baseline_stock_tag_ids TEXT[],
    baseline_source_reference TEXT,
    baseline_snapshot_fingerprint TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (cancelled_pcs + reflected_pcs <= committed_pcs)
);
ALTER TABLE inventory.order_commitments ADD COLUMN IF NOT EXISTS baseline_stock_tag_ids TEXT[];
ALTER TABLE inventory.order_commitments ADD COLUMN IF NOT EXISTS baseline_source_reference TEXT;
ALTER TABLE inventory.order_commitments ADD COLUMN IF NOT EXISTS baseline_snapshot_fingerprint TEXT;
CREATE INDEX IF NOT EXISTS idx_order_commitments_scope ON inventory.order_commitments (scope_id);
CREATE INDEX IF NOT EXISTS idx_order_commitments_order ON inventory.order_commitments (order_id);

CREATE TABLE IF NOT EXISTS vendors.order_requests (
    id BIGSERIAL PRIMARY KEY,
    actor_type TEXT NOT NULL,
    actor_id INTEGER NOT NULL,
    request_key TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    order_id INTEGER REFERENCES vendors.orders(id) ON DELETE RESTRICT,
    response_body JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (actor_type, actor_id, request_key)
);
ALTER TABLE vendors.order_requests ADD COLUMN IF NOT EXISTS response_body JSONB;

CREATE TABLE IF NOT EXISTS audit.stock_order_events (
    id BIGSERIAL PRIMARY KEY,
    event_type TEXT NOT NULL,
    actor_type TEXT NOT NULL,
    actor_id INTEGER,
    order_id INTEGER REFERENCES vendors.orders(id) ON DELETE RESTRICT,
    scope_id BIGINT REFERENCES inventory.order_capacity_scopes(id) ON DELETE RESTRICT,
    reason TEXT,
    before_state JSONB,
    after_state JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stock_order_audit_order ON audit.stock_order_events (order_id, created_at);
-- Latest source publication per branch (capacity health: last successful
-- sync and today's proof) and norm slab history lookups. Indexes only.
CREATE INDEX IF NOT EXISTS idx_stock_order_events_branch_source
    ON audit.stock_order_events (event_type, (after_state->>'branch_id'), id DESC);
CREATE INDEX IF NOT EXISTS idx_stock_order_events_slab_history
    ON audit.stock_order_events (event_type, (COALESCE(after_state->>'slab_id', before_state->>'slab_id')));
-- Legacy order review (owner decision OQ-07, W8-01). Every obligation check
-- excludes order lines a reviewer disposed (a legacy_order_line_disposed event
-- listing the line) and resolves the showroom a reviewer attributed to an order
-- recorded without one (legacy_order_branch_attributed). Both look events up by
-- order. Index only: no new table, and no order or commitment row is guessed.
CREATE INDEX IF NOT EXISTS idx_stock_order_events_legacy_review
    ON audit.stock_order_events (event_type, order_id)
    WHERE event_type IN ('legacy_order_line_disposed', 'legacy_order_branch_attributed');

-- One transaction gate protects capacity reads against every relevant writer,
-- including direct DML and sync jobs. Application code acquires it before row
-- locks. Scope rows are additionally locked in ID order. Read-only capacity
-- views never take it: they run in one REPEATABLE READ READ ONLY snapshot, and
-- every mutation re-validates under the gate.
CREATE OR REPLACE FUNCTION inventory.lock_order_capacity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(19860913, 1);
    RETURN NULL;
END $$;

-- Stock, norm, scope, mapping, commitment and order tables are gated for every
-- write. Vendor accounts, vendor products and branches are gated only for the
-- columns capacity reads, so a vendor login (last_login_at), a product name or
-- photo edit, or a branch rename never queues behind a stock import. Column
-- lists name only columns that exist, so fixtures without, for example,
-- core.branches.opened_on still install every gate.
DO $$
DECLARE
    item RECORD;
    update_columns TEXT;
    gate_events TEXT;
BEGIN
    FOR item IN SELECT * FROM (VALUES
        ('inventory','stock_snapshots',NULL::text[]), ('inventory','stock_norm_products',NULL::text[]),
        ('inventory','stock_norm_slabs',NULL::text[]), ('inventory','stock_norm_values',NULL::text[]),
        ('inventory','order_capacity_scopes',NULL::text[]), ('inventory','order_commitments',NULL::text[]),
        ('inventory','vendor_product_norm_mappings',NULL::text[]),
        ('vendors','products',ARRAY['status','stock_pcs','vendor_id','master_category','net_weight','gross_weight','diamond_carat','vendor_tag_id']),
        ('vendors','accounts',ARRAY['is_active','main_categories']),
        ('vendors','orders',NULL::text[]), ('vendors','order_items',NULL::text[]),
        ('core','branches',ARRAY['is_active','opened_on','active_since','code'])
    ) AS targets(schema_name, table_name, gated_columns)
    LOOP
        IF item.gated_columns IS NULL THEN
            gate_events := 'INSERT OR UPDATE OR DELETE OR TRUNCATE';
        ELSE
            SELECT string_agg(format('%I', c.column_name), ', ' ORDER BY array_position(item.gated_columns, c.column_name::text))
              INTO update_columns
              FROM information_schema.columns c
             WHERE c.table_schema = item.schema_name
               AND c.table_name = item.table_name
               AND c.column_name::text = ANY(item.gated_columns);
            gate_events := 'INSERT OR DELETE OR TRUNCATE'
                || CASE WHEN update_columns IS NULL THEN '' ELSE ' OR UPDATE OF ' || update_columns END;
        END IF;
        EXECUTE format('DROP TRIGGER IF EXISTS order_capacity_write_gate ON %I.%I', item.schema_name, item.table_name);
        EXECUTE format('CREATE TRIGGER order_capacity_write_gate BEFORE %s ON %I.%I FOR EACH STATEMENT EXECUTE FUNCTION inventory.lock_order_capacity()',
            gate_events, item.schema_name, item.table_name);
    END LOOP;
END $$;

-- Only changed branches/current-or-newer dates lose proof. Old historical
-- backfills do not invalidate an unrelated branch's verified current snapshot.
CREATE OR REPLACE FUNCTION inventory.invalidate_capacity_stock_insert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE inventory.order_capacity_scopes s SET stock_state='unavailable', updated_at=NOW()
    WHERE s.stock_state='complete' AND EXISTS (SELECT 1 FROM new_stock_rows r
        WHERE r._branch_id=s.branch_id AND r.snapshot_date >= s.stock_snapshot_date);
    RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION inventory.invalidate_capacity_stock_delete() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE inventory.order_capacity_scopes s SET stock_state='unavailable', updated_at=NOW()
    WHERE s.stock_state='complete' AND EXISTS (SELECT 1 FROM old_stock_rows r
        WHERE r._branch_id=s.branch_id AND r.snapshot_date >= s.stock_snapshot_date);
    RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION inventory.invalidate_capacity_stock_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE inventory.order_capacity_scopes s SET stock_state='unavailable', updated_at=NOW()
    WHERE s.stock_state='complete' AND EXISTS (
        SELECT 1 FROM (SELECT _branch_id,snapshot_date FROM new_stock_rows
            UNION SELECT _branch_id,snapshot_date FROM old_stock_rows) r
        WHERE r._branch_id=s.branch_id AND r.snapshot_date >= s.stock_snapshot_date);
    RETURN NULL;
END $$;
CREATE OR REPLACE FUNCTION inventory.invalidate_capacity_stock_truncate() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE inventory.order_capacity_scopes SET stock_state='unavailable',updated_at=NOW() WHERE stock_state='complete';
    RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS capacity_stock_insert ON inventory.stock_snapshots;
CREATE TRIGGER capacity_stock_insert AFTER INSERT ON inventory.stock_snapshots REFERENCING NEW TABLE AS new_stock_rows FOR EACH STATEMENT EXECUTE FUNCTION inventory.invalidate_capacity_stock_insert();
DROP TRIGGER IF EXISTS capacity_stock_delete ON inventory.stock_snapshots;
CREATE TRIGGER capacity_stock_delete AFTER DELETE ON inventory.stock_snapshots REFERENCING OLD TABLE AS old_stock_rows FOR EACH STATEMENT EXECUTE FUNCTION inventory.invalidate_capacity_stock_delete();
DROP TRIGGER IF EXISTS capacity_stock_update ON inventory.stock_snapshots;
CREATE TRIGGER capacity_stock_update AFTER UPDATE ON inventory.stock_snapshots REFERENCING OLD TABLE AS old_stock_rows NEW TABLE AS new_stock_rows FOR EACH STATEMENT EXECUTE FUNCTION inventory.invalidate_capacity_stock_update();
DROP TRIGGER IF EXISTS capacity_stock_truncate ON inventory.stock_snapshots;
CREATE TRIGGER capacity_stock_truncate AFTER TRUNCATE ON inventory.stock_snapshots FOR EACH STATEMENT EXECUTE FUNCTION inventory.invalidate_capacity_stock_truncate();
COMMIT;
