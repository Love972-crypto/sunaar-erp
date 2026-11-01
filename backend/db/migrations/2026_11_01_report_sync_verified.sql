-- Extend only the three approved integrations control tables. No source access
-- or verified publication is activated by this migration.
BEGIN;
ALTER TABLE integrations.sync_jobs ADD COLUMN IF NOT EXISTS base_config_revision TEXT;
ALTER TABLE integrations.sync_jobs ADD COLUMN IF NOT EXISTS projection_revision TEXT;
ALTER TABLE integrations.sync_jobs ADD COLUMN IF NOT EXISTS source_epoch TEXT;
ALTER TABLE integrations.sync_jobs ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;
ALTER TABLE integrations.sync_jobs ADD COLUMN IF NOT EXISTS retirement_reason TEXT;
ALTER TABLE integrations.sync_checkpoints ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;
ALTER TABLE integrations.sync_checkpoints ADD COLUMN IF NOT EXISTS retirement_reason TEXT;
ALTER TABLE integrations.sync_checkpoints ADD COLUMN IF NOT EXISTS alert_state JSONB;
ALTER TABLE integrations.sync_attempts ADD COLUMN IF NOT EXISTS dispatch_sequence BIGINT;
ALTER TABLE integrations.sync_attempts ADD COLUMN IF NOT EXISTS dispatch_lane TEXT;
ALTER TABLE integrations.sync_jobs DROP CONSTRAINT IF EXISTS sync_jobs_status_check;
ALTER TABLE integrations.sync_jobs ADD CONSTRAINT sync_jobs_status_check CHECK(status IN ('pending','leased','retry','source_blocked','observed_partial','snapshot_verified','verified'));
ALTER TABLE integrations.sync_attempts DROP CONSTRAINT IF EXISTS sync_attempts_outcome_check;
ALTER TABLE integrations.sync_attempts ADD CONSTRAINT sync_attempts_outcome_check CHECK(outcome IN ('retry','source_blocked','observed_partial','snapshot_verified','verified','lease_expired'));
ALTER TABLE integrations.sync_jobs DROP CONSTRAINT IF EXISTS report_sync_snapshot_status;
ALTER TABLE integrations.sync_jobs ADD CONSTRAINT report_sync_snapshot_status CHECK(status<>'snapshot_verified' OR (mode='live' AND last_verified_proof IS NOT NULL));
ALTER TABLE integrations.sync_attempts DROP CONSTRAINT IF EXISTS report_sync_snapshot_attempt;
ALTER TABLE integrations.sync_attempts ADD CONSTRAINT report_sync_snapshot_attempt CHECK((outcome='snapshot_verified') IS NOT TRUE OR proof IS NOT NULL);
ALTER TABLE integrations.sync_jobs DROP CONSTRAINT IF EXISTS report_sync_authority_binding;
ALTER TABLE integrations.sync_jobs ADD CONSTRAINT report_sync_authority_binding CHECK(
    (base_config_revision IS NULL AND projection_revision IS NULL AND source_epoch IS NULL)
    OR (mode='live' AND source_id IS NOT NULL AND base_config_revision IS NOT NULL AND projection_revision IS NOT NULL AND source_epoch IS NOT NULL
        AND base_config_revision ~ '^[a-f0-9]{64}$'
        AND projection_revision IN ('sunaar.sales.transactions.v1','sunaar.kitty-performance.v1')
        AND source_epoch ~ '^[A-Za-z0-9][A-Za-z0-9:_.-]{0,127}$'));
ALTER TABLE integrations.sync_jobs DROP CONSTRAINT IF EXISTS report_sync_job_retirement;
ALTER TABLE integrations.sync_jobs ADD CONSTRAINT report_sync_job_retirement CHECK(
    (retired_at IS NULL AND retirement_reason IS NULL)
    OR (retired_at IS NOT NULL AND retirement_reason IS NOT NULL AND retirement_reason IN ('CONFIG_SUPERSEDED','AUTHORITATIVE_SOURCE_ENABLED')));
ALTER TABLE integrations.sync_checkpoints DROP CONSTRAINT IF EXISTS report_sync_checkpoint_retirement;
ALTER TABLE integrations.sync_checkpoints ADD CONSTRAINT report_sync_checkpoint_retirement CHECK(
    (retired_at IS NULL AND retirement_reason IS NULL)
    OR (retired_at IS NOT NULL AND window_kind<>'discovery' AND retirement_reason IS NOT NULL AND retirement_reason IN ('CONFIG_SUPERSEDED','AUTHORITATIVE_SOURCE_ENABLED')));
ALTER TABLE integrations.sync_checkpoints DROP CONSTRAINT IF EXISTS report_sync_alert_state;
ALTER TABLE integrations.sync_checkpoints ADD CONSTRAINT report_sync_alert_state CHECK(
    alert_state IS NULL OR (window_kind='discovery' AND jsonb_typeof(alert_state)='object' AND pg_column_size(alert_state)<=8192));
ALTER TABLE integrations.sync_attempts DROP CONSTRAINT IF EXISTS report_sync_dispatch_metadata;
ALTER TABLE integrations.sync_attempts ADD CONSTRAINT report_sync_dispatch_metadata CHECK(
    (dispatch_sequence IS NULL AND dispatch_lane IS NULL)
    OR (dispatch_sequence IS NOT NULL AND dispatch_lane IS NOT NULL AND dispatch_sequence>0 AND dispatch_lane IN ('recent','backfill')));
CREATE INDEX IF NOT EXISTS report_sync_dispatch_sequence ON integrations.sync_attempts(dispatch_sequence DESC) WHERE dispatch_sequence IS NOT NULL;
DROP INDEX IF EXISTS integrations.report_sync_jobs_due;
CREATE INDEX report_sync_jobs_due ON integrations.sync_jobs(mode,next_attempt_at,pipeline,branch_id)
    WHERE retired_at IS NULL AND status IN ('pending','retry','source_blocked','observed_partial','snapshot_verified','verified');
COMMENT ON COLUMN integrations.sync_checkpoints.alert_state IS 'Bounded discovery-row alert delivery/deduplication metadata only. No webhook URL, credentials, raw errors or financial payloads.';
COMMENT ON COLUMN integrations.sync_jobs.retired_at IS 'Superseded stream audit history retained; retired leases are fenced before replacement jobs may publish.';
COMMIT;
