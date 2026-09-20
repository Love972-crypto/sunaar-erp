-- Existing table only. Known zero availability is valid; omission must not create one piece.
-- Historical values produced by the old DEFAULT 1 are deliberately not reclassified as verified.
ALTER TABLE vendors.products DROP CONSTRAINT IF EXISTS vp_stock_pcs_positive;
ALTER TABLE vendors.products ALTER COLUMN stock_pcs DROP DEFAULT;
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='vendors.products'::regclass
                   AND conname='vp_stock_pcs_nonnegative') THEN
        ALTER TABLE vendors.products ADD CONSTRAINT vp_stock_pcs_nonnegative CHECK (stock_pcs >= 0);
    END IF;
END $$;
