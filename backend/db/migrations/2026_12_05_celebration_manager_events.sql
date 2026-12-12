-- A guest invitation belongs to the same customer/day as their birthday or
-- anniversary. Several events can share that day and its single wish record.
BEGIN;
ALTER TABLE crm.celebrations ADD COLUMN IF NOT EXISTS manager_events JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(manager_events) = 'array');
CREATE INDEX IF NOT EXISTS idx_celebrations_manager_events ON crm.celebrations (branch_id, celebration_date)
    WHERE manager_events <> '[]'::jsonb;
COMMIT;
