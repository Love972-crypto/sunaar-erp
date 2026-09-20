-- Approved additive index on the existing stock audit table. Source proof
-- readers look up only the latest publication/invalidation for a branch/date.
CREATE INDEX IF NOT EXISTS idx_stock_source_snapshot
    ON audit.stock_order_events ((after_state->>'snapshot_date'), (after_state->>'branch_id'), id DESC)
    WHERE event_type IN ('capacity_stock_source_published','capacity_stock_source_unverified');
