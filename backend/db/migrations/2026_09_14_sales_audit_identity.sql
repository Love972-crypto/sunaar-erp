-- Additive first phase: preserve every legacy event without guessing source
-- code, quantity or showroom from today's replaceable transaction rows.
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS source_code TEXT;
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS source_qty INTEGER;
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS source_row_id TEXT;
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS branch_id INTEGER;
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS previous_branch_id INTEGER;
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS unique_bill_id TEXT;
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS sync_log_id BIGINT;
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS identity_state TEXT NOT NULL DEFAULT 'legacy_unresolved';
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS before_snapshot JSONB;
ALTER TABLE sales.rso_changes ADD COLUMN IF NOT EXISTS after_snapshot JSONB;

DO $audit_identity$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
        WHERE conrelid='sales.rso_changes'::regclass AND conname='rso_changes_identity_evidence_check') THEN
        ALTER TABLE sales.rso_changes ADD CONSTRAINT rso_changes_identity_evidence_check CHECK (
            identity_state='legacy_unresolved'
            OR (identity_state='source_verified' AND source_code IS NOT NULL AND source_qty IS NOT NULL
                AND source_row_id IS NOT NULL AND sync_log_id IS NOT NULL
                AND before_snapshot IS NOT NULL AND after_snapshot IS NOT NULL)
        );
    END IF;
END
$audit_identity$;

CREATE INDEX IF NOT EXISTS idx_rso_changes_source_history
    ON sales.rso_changes(source_row_id, detected_at, id) WHERE source_row_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rso_changes_branch_date
    ON sales.rso_changes(branch_id, sale_date) WHERE branch_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_rso_changes_sync_source
    ON sales.rso_changes(sync_log_id, source_row_id) WHERE source_row_id IS NOT NULL AND sync_log_id IS NOT NULL;

COMMENT ON COLUMN sales.rso_changes.identity_state IS
    'Legacy events have no trustworthy source-code/quantity evidence and remain unresolved. No backfill from current facts.';
COMMENT ON COLUMN sales.rso_changes.source_row_id IS
    'Immutable full raw source key captured from sales.v_transactions: date, source code, invoice, tag, quantity.';
COMMENT ON COLUMN sales.rso_changes.sync_log_id IS
    'Soft reference to the source refresh; event evidence survives source log retention.';
