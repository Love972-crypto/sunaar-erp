-- Additive extension of the approved integrations control tables only.
-- Observations are not source-completeness proofs and cannot close checkpoints.
BEGIN;
ALTER TABLE integrations.sync_jobs ADD COLUMN IF NOT EXISTS last_observation JSONB;
ALTER TABLE integrations.sync_attempts ADD COLUMN IF NOT EXISTS observation JSONB;
ALTER TABLE integrations.sync_jobs DROP CONSTRAINT IF EXISTS sync_jobs_mode_check;
ALTER TABLE integrations.sync_jobs ADD CONSTRAINT sync_jobs_mode_check CHECK(mode IN ('shadow','observed','live'));
ALTER TABLE integrations.sync_jobs DROP CONSTRAINT IF EXISTS sync_jobs_status_check;
ALTER TABLE integrations.sync_jobs ADD CONSTRAINT sync_jobs_status_check
    CHECK(status IN ('pending','leased','retry','source_blocked','observed_partial','snapshot_verified','verified'));
ALTER TABLE integrations.sync_attempts DROP CONSTRAINT IF EXISTS sync_attempts_outcome_check;
ALTER TABLE integrations.sync_attempts ADD CONSTRAINT sync_attempts_outcome_check
    CHECK(outcome IN ('retry','source_blocked','observed_partial','snapshot_verified','verified','lease_expired'));
ALTER TABLE integrations.sync_jobs DROP CONSTRAINT IF EXISTS report_sync_observation_job;
ALTER TABLE integrations.sync_jobs ADD CONSTRAINT report_sync_observation_job CHECK(
    (last_observation IS NULL OR jsonb_typeof(last_observation)='object')
    AND (mode<>'observed' OR (window_kind='day' AND last_verified_proof IS NULL))
    AND (status<>'observed_partial' OR (mode='observed' AND last_observation IS NOT NULL))
    AND (status<>'verified' OR mode='live'));
ALTER TABLE integrations.sync_attempts DROP CONSTRAINT IF EXISTS report_sync_observation_attempt;
ALTER TABLE integrations.sync_attempts ADD CONSTRAINT report_sync_observation_attempt CHECK(
    (observation IS NULL OR jsonb_typeof(observation)='object')
    AND ((outcome='observed_partial') IS NOT TRUE OR (observation IS NOT NULL AND proof IS NULL)));
DROP INDEX IF EXISTS integrations.report_sync_jobs_due;
CREATE INDEX report_sync_jobs_due ON integrations.sync_jobs(mode,next_attempt_at,pipeline,branch_id)
    WHERE status IN ('pending','retry','source_blocked','observed_partial');
CREATE INDEX IF NOT EXISTS report_sync_attempts_recent ON integrations.sync_attempts(started_at DESC,job_id);
COMMENT ON COLUMN integrations.sync_jobs.last_observation IS 'Latest additive observation receipt. Never a complete-source proof or a verified checkpoint.';
COMMENT ON COLUMN integrations.sync_attempts.observation IS 'Source batch/scoped count/hash receipt only; raw financial rows and raw source errors are excluded.';
COMMIT;
