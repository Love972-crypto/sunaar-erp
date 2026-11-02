-- Target-list removal only: no salaries, targets, accounts or payouts deleted.
BEGIN;
ALTER TABLE targets.rso_status ADD COLUMN IF NOT EXISTS target_removed_from_month DATE;
ALTER TABLE targets.rso_status ADD COLUMN IF NOT EXISTS target_removal_revision INTEGER NOT NULL DEFAULT 0;
COMMIT;
