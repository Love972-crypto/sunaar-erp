-- COORDINATED ROLLOUT: stop old review writers before applying this migration.
-- Their tuple-based ON CONFLICT/DELETE contracts cannot preserve this history.
-- Existing notes retain every original field; no source identity is guessed.
ALTER TABLE sales.rso_change_reviews ADD COLUMN IF NOT EXISTS source_row_id TEXT;
ALTER TABLE sales.rso_change_reviews ADD COLUMN IF NOT EXISTS through_change_id BIGINT;
ALTER TABLE sales.rso_change_reviews ADD COLUMN IF NOT EXISTS action TEXT NOT NULL DEFAULT 'legacy_review';
ALTER TABLE sales.rso_change_reviews ADD COLUMN IF NOT EXISTS referenced_review_id BIGINT;
ALTER TABLE sales.rso_change_reviews DROP CONSTRAINT IF EXISTS rso_change_reviews_sale_date_invno_tagid_key;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'sales.rso_change_reviews'::regclass
                   AND conname = 'rso_change_reviews_identity_check') THEN
        ALTER TABLE sales.rso_change_reviews ADD CONSTRAINT rso_change_reviews_identity_check CHECK (
            (action = 'legacy_review' AND source_row_id IS NULL AND through_change_id IS NULL)
            OR (action IN ('review', 'revoke') AND source_row_id IS NOT NULL AND through_change_id IS NOT NULL
                AND (action <> 'revoke' OR referenced_review_id IS NOT NULL))
        );
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_rso_reviews_source_history
    ON sales.rso_change_reviews (source_row_id, id DESC) WHERE source_row_id IS NOT NULL;
COMMENT ON TABLE sales.rso_change_reviews IS
    'Append-only review/revoke events anchored to an exact source row and last observed change. Old unidentifiable notes remain separate legacy history.';
