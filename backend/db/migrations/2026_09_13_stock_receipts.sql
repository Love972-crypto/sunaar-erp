-- User-approved inventory receipt tables. Requires order_capacity migration.
-- Physical verification and authoritative stock materialization are separate.
BEGIN;
CREATE TABLE IF NOT EXISTS inventory.stock_receipts (
    id BIGSERIAL PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES vendors.orders(id) ON DELETE RESTRICT,
    branch_id INTEGER NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    source_reference TEXT NOT NULL CHECK (BTRIM(source_reference) <> ''),
    payload_hash TEXT NOT NULL,
    received_at TIMESTAMPTZ NOT NULL,
    state TEXT NOT NULL DEFAULT 'recorded' CHECK (state IN ('recorded','exception','verified','reconciled','rejected','reversed','resolved')),
    recorded_by_type TEXT NOT NULL,
    recorded_by_id INTEGER NOT NULL,
    verified_by_type TEXT,
    verified_by_id INTEGER,
    verified_at TIMESTAMPTZ,
    reason TEXT NOT NULL,
    exception_code TEXT,
    exception_details JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (branch_id, source_reference)
);
-- The receipt lifecycle (RECEIPT_TRANSITIONS in stockReceipt.service.js) closes
-- an exception as 'resolved'. Re-stated so a table created from the earlier
-- text of this migration accepts the same states.
--
-- GUARDED, and it must stay guarded: 2026_09_24_stock_receipts_represented_state.sql
-- widens this CHECK to eight states, and this file runs BEFORE it on every
-- deploy. An unconditional DROP + re-add of the seven-state CHECK would fail
-- validation — and abort the whole deploy — as soon as one row holds
-- 'represented_in_stock' (CLEANUP-R2-G1-FU2). So the re-add happens only while
-- the CHECK is still narrower than this file needs: once a definition already
-- allows 'resolved' it is this one or a later, wider one, and it is left alone.
-- Idempotent, takes no lock and re-validates nothing on a re-run.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
          FROM pg_constraint c
         WHERE c.conrelid = 'inventory.stock_receipts'::regclass
           AND c.conname = 'stock_receipts_state_check'
           AND pg_get_constraintdef(c.oid) LIKE '%resolved%'
    ) THEN
        RETURN;
    END IF;
    ALTER TABLE inventory.stock_receipts DROP CONSTRAINT IF EXISTS stock_receipts_state_check;
    ALTER TABLE inventory.stock_receipts ADD CONSTRAINT stock_receipts_state_check
        CHECK (state IN ('recorded','exception','verified','reconciled','rejected','reversed','resolved'));
END
$$;
CREATE INDEX IF NOT EXISTS idx_stock_receipts_order ON inventory.stock_receipts (order_id, created_at);
CREATE TABLE IF NOT EXISTS inventory.stock_receipt_lines (
    id BIGSERIAL PRIMARY KEY,
    receipt_id BIGINT NOT NULL REFERENCES inventory.stock_receipts(id) ON DELETE RESTRICT,
    order_line_id INTEGER NOT NULL REFERENCES vendors.order_items(id) ON DELETE RESTRICT,
    actual_scope_id BIGINT NOT NULL REFERENCES inventory.order_capacity_scopes(id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    stock_tag_ids TEXT[] NOT NULL,
    condition TEXT NOT NULL CHECK (condition IN ('accepted','damaged','quarantined')),
    CHECK (cardinality(stock_tag_ids) = quantity),
    UNIQUE (receipt_id, order_line_id, actual_scope_id, condition)
);
-- Receipt-time measurements and items outside the reviewed scopes (W5-02).
-- Measurements are optional line totals; no tolerance is enforced here. A line
-- names either a reviewed scope or, for a wrong item, a description. A line
-- without a scope never fulfils an obligation (RECEIPT_ITEM_UNMAPPED).
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS received_net_weight_g NUMERIC(12,3);
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS received_gross_weight_g NUMERIC(12,3);
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS received_diamond_carat NUMERIC(12,3);
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS actual_item_description TEXT;
ALTER TABLE inventory.stock_receipt_lines ALTER COLUMN actual_scope_id DROP NOT NULL;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'inventory.stock_receipt_lines'::regclass
                    AND conname = 'stock_receipt_lines_measurements_check') THEN
        ALTER TABLE inventory.stock_receipt_lines ADD CONSTRAINT stock_receipt_lines_measurements_check
            CHECK ((received_net_weight_g IS NULL OR received_net_weight_g >= 0)
               AND (received_gross_weight_g IS NULL OR received_gross_weight_g >= 0)
               AND (received_diamond_carat IS NULL OR received_diamond_carat >= 0));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'inventory.stock_receipt_lines'::regclass
                    AND conname = 'stock_receipt_lines_scope_or_description_check') THEN
        ALTER TABLE inventory.stock_receipt_lines ADD CONSTRAINT stock_receipt_lines_scope_or_description_check
            CHECK (actual_scope_id IS NOT NULL OR NULLIF(BTRIM(actual_item_description), '') IS NOT NULL);
    END IF;
END $$;
-- The table-level UNIQUE (receipt_id, order_line_id, actual_scope_id, condition)
-- from the earlier text cannot hold a NULL scope, so it is replaced by an index
-- on the same identity plus the described item.
DO $$
DECLARE constraint_name TEXT;
BEGIN
    FOR constraint_name IN
        SELECT c.conname FROM pg_constraint c
         WHERE c.conrelid = 'inventory.stock_receipt_lines'::regclass AND c.contype = 'u'
           AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
                  FROM unnest(c.conkey) AS k(attnum)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
               = ARRAY['actual_scope_id','condition','order_line_id','receipt_id']
    LOOP
        EXECUTE format('ALTER TABLE inventory.stock_receipt_lines DROP CONSTRAINT %I', constraint_name);
    END LOOP;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_receipt_lines_identity
    ON inventory.stock_receipt_lines (receipt_id, order_line_id, (COALESCE(actual_scope_id, 0)), condition, (COALESCE(UPPER(BTRIM(actual_item_description)), '')));
CREATE INDEX IF NOT EXISTS idx_stock_receipt_lines_order ON inventory.stock_receipt_lines (order_line_id);
-- Verification looks for the same tag on other open receipts (&& overlap).
CREATE INDEX IF NOT EXISTS idx_stock_receipt_lines_tags ON inventory.stock_receipt_lines USING GIN (stock_tag_ids);
CREATE TABLE IF NOT EXISTS inventory.stock_receipt_reconciliations (
    id BIGSERIAL PRIMARY KEY,
    receipt_line_id BIGINT NOT NULL REFERENCES inventory.stock_receipt_lines(id) ON DELETE RESTRICT,
    commitment_id BIGINT NOT NULL REFERENCES inventory.order_commitments(id) ON DELETE RESTRICT,
    -- Not unique on its own: a reversed reconciliation stays as history, and a
    -- corrected receipt may reflect the same physical tag again. Only one
    -- reflected row per tag may exist (uq_receipt_reconciliation_reflected_tag).
    stock_tag_id TEXT NOT NULL,
    snapshot_date DATE NOT NULL,
    source_reference TEXT NOT NULL,
    snapshot_fingerprint TEXT NOT NULL,
    stock_evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
    state TEXT NOT NULL DEFAULT 'reflected' CHECK (state IN ('reflected','reversed')),
    reconciled_by_type TEXT NOT NULL,
    reconciled_by_id INTEGER,
    reconciled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reversed_at TIMESTAMPTZ,
    UNIQUE (receipt_line_id, stock_tag_id)
);
ALTER TABLE inventory.stock_receipt_reconciliations ADD COLUMN IF NOT EXISTS stock_evidence JSONB NOT NULL DEFAULT '{}'::jsonb;
-- Earlier text of this migration declared stock_tag_id UNIQUE across every
-- state, so a tag from a reversed receipt could never be received again.
ALTER TABLE inventory.stock_receipt_reconciliations DROP CONSTRAINT IF EXISTS stock_receipt_reconciliations_stock_tag_id_key;
-- A tag's identity ignores case and surrounding spaces, as in the movement
-- ledger and advance-order receiving. Indexes left on the raw column by an
-- earlier text of this migration are rebuilt on that identity.
DO $$
DECLARE index_name TEXT;
BEGIN
    FOREACH index_name IN ARRAY ARRAY['uq_receipt_reconciliation_reflected_tag','idx_receipt_reconciliation_tag'] LOOP
        IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'inventory' AND indexname = index_name
                    AND indexdef NOT ILIKE '%upper(btrim(stock_tag_id))%') THEN
            EXECUTE format('DROP INDEX inventory.%I', index_name);
        END IF;
    END LOOP;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_receipt_reconciliation_reflected_tag
    ON inventory.stock_receipt_reconciliations ((UPPER(BTRIM(stock_tag_id)))) WHERE state = 'reflected';
CREATE INDEX IF NOT EXISTS idx_receipt_reconciliation_tag
    ON inventory.stock_receipt_reconciliations ((UPPER(BTRIM(stock_tag_id))));
-- Receipt dispositions (W10-01, owner decision OQ-10 of 14-Sep-2026). Each
-- received line of a resolved exception receipt gets one disposition; every
-- existing and every newly recorded line is 'pending' (all its pieces follow
-- the receipt), so rows written before this block stay valid unchanged.
--   accepted_against_order  accepted_stock_tag_ids (disposition_quantity of
--                           them) count toward the order; other pieces of the
--                           line are excess, kept unassigned
--   returned_to_vendor      replacement_expected keeps the obligation; FALSE
--                           cancels obligation_cancelled_pcs from the order line
--   retained_unassigned     kept, never against the order
--   written_off             admin only; replacement choice as for a return
-- The receipt keeps its reversal choice: 'restore' puts reflected pieces back
-- in the obligation, 'cancel' (with the vendor's reference) cancels them and
-- every accepted piece still awaiting stock proof. reversal_cancelled_pcs is
-- how many pieces that reversal moved to cancelled (0 when nothing was owed).
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS disposition TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS disposition_quantity INTEGER;
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS accepted_stock_tag_ids TEXT[];
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS replacement_expected BOOLEAN;
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS obligation_cancelled_pcs INTEGER;
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS disposition_reference TEXT;
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS disposition_reason TEXT;
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS disposition_by_type TEXT;
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS disposition_by_id INTEGER;
ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS disposition_at TIMESTAMPTZ;
ALTER TABLE inventory.stock_receipts ADD COLUMN IF NOT EXISTS reversal_obligation TEXT;
ALTER TABLE inventory.stock_receipts ADD COLUMN IF NOT EXISTS reversal_reference TEXT;
ALTER TABLE inventory.stock_receipts ADD COLUMN IF NOT EXISTS reversal_cancelled_pcs INTEGER;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'inventory.stock_receipt_lines'::regclass
                    AND conname = 'stock_receipt_lines_disposition_check') THEN
        ALTER TABLE inventory.stock_receipt_lines ADD CONSTRAINT stock_receipt_lines_disposition_check
            CHECK (disposition IN ('pending','accepted_against_order','returned_to_vendor','retained_unassigned','written_off'));
    END IF;
    -- A pending line carries no resolution; a resolved line carries a complete one.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'inventory.stock_receipt_lines'::regclass
                    AND conname = 'stock_receipt_lines_disposition_shape_check') THEN
        ALTER TABLE inventory.stock_receipt_lines ADD CONSTRAINT stock_receipt_lines_disposition_shape_check
            CHECK ((disposition = 'pending'
                    AND disposition_quantity IS NULL AND accepted_stock_tag_ids IS NULL AND replacement_expected IS NULL
                    AND obligation_cancelled_pcs IS NULL AND disposition_at IS NULL)
                OR (disposition <> 'pending'
                    AND disposition_at IS NOT NULL AND disposition_by_type IS NOT NULL
                    AND NULLIF(BTRIM(disposition_reason), '') IS NOT NULL
                    AND disposition_quantity IS NOT NULL AND disposition_quantity BETWEEN 1 AND quantity
                    AND (disposition = 'accepted_against_order') = (accepted_stock_tag_ids IS NOT NULL)
                    AND (accepted_stock_tag_ids IS NULL OR cardinality(accepted_stock_tag_ids) = disposition_quantity)
                    AND (disposition = 'accepted_against_order' OR disposition_quantity = quantity)
                    AND (disposition = 'accepted_against_order' OR NULLIF(BTRIM(disposition_reference), '') IS NOT NULL)
                    AND (disposition IN ('returned_to_vendor','written_off')) = (replacement_expected IS NOT NULL)
                    AND (obligation_cancelled_pcs IS NULL
                         OR (replacement_expected = FALSE AND obligation_cancelled_pcs BETWEEN 0 AND disposition_quantity))));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'inventory.stock_receipts'::regclass
                    AND conname = 'stock_receipts_reversal_check') THEN
        ALTER TABLE inventory.stock_receipts ADD CONSTRAINT stock_receipts_reversal_check
            CHECK ((reversal_obligation IS NULL AND reversal_reference IS NULL)
                OR (state = 'reversed' AND reversal_obligation = 'restore' AND reversal_reference IS NULL)
                OR (state = 'reversed' AND reversal_obligation = 'cancel' AND NULLIF(BTRIM(reversal_reference), '') IS NOT NULL));
    END IF;
    -- Only a reversal that recorded its obligation choice counts cancelled pieces.
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'inventory.stock_receipts'::regclass
                    AND conname = 'stock_receipts_reversal_cancelled_check') THEN
        ALTER TABLE inventory.stock_receipts ADD CONSTRAINT stock_receipts_reversal_cancelled_check
            CHECK (reversal_cancelled_pcs IS NULL OR (reversal_obligation IS NOT NULL AND reversal_cancelled_pcs >= 0));
    END IF;
END $$;
DO $$
DECLARE table_name TEXT;
BEGIN
    FOREACH table_name IN ARRAY ARRAY['stock_receipts','stock_receipt_lines','stock_receipt_reconciliations'] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS order_capacity_write_gate ON inventory.%I', table_name);
        EXECUTE format('CREATE TRIGGER order_capacity_write_gate BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON inventory.%I FOR EACH STATEMENT EXECUTE FUNCTION inventory.lock_order_capacity()', table_name);
    END LOOP;
END $$;
COMMIT;
