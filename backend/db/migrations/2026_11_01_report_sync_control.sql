-- Approved 1-Nov-2026: durable Sales/Kitty control state belongs to integrations.
-- Business rows remain in sales/kitty. No source completeness is inferred here.
BEGIN;
CREATE TABLE IF NOT EXISTS integrations.sync_checkpoints (
    pipeline TEXT NOT NULL CHECK (pipeline IN ('sales','kitty')),
    branch_id INTEGER NOT NULL REFERENCES core.branches(id),
    window_kind TEXT NOT NULL CHECK (window_kind IN ('day','period','month','range','discovery')),
    config_revision TEXT NOT NULL CHECK (length(config_revision) BETWEEN 1 AND 128),
    baseline_from DATE NOT NULL,
    planned_through DATE,
    verified_through DATE,
    last_discovery_at TIMESTAMPTZ,
    last_discovery_error TEXT CHECK (last_discovery_error IS NULL OR last_discovery_error ~ '^[A-Z][A-Z0-9_]{0,79}$'),
    last_dispatched_at TIMESTAMPTZ,
    dispatch_count BIGINT NOT NULL DEFAULT 0 CHECK (dispatch_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (pipeline,branch_id,window_kind,config_revision),
    CHECK ((window_kind='discovery' AND planned_through IS NULL AND verified_through IS NULL)
        OR (window_kind<>'discovery' AND planned_through IS NOT NULL)),
    CHECK (window_kind='discovery' OR (last_discovery_at IS NULL AND last_discovery_error IS NULL)),
    CHECK (planned_through >= baseline_from),
    CHECK (verified_through IS NULL OR verified_through BETWEEN baseline_from AND planned_through)
);
CREATE TABLE IF NOT EXISTS integrations.sync_jobs (
    id BIGSERIAL PRIMARY KEY,
    pipeline TEXT NOT NULL CHECK (pipeline IN ('sales','kitty')),
    branch_id INTEGER NOT NULL REFERENCES core.branches(id),
    window_kind TEXT NOT NULL CHECK (window_kind IN ('day','period','month','range')),
    window_start DATE NOT NULL,
    window_end DATE NOT NULL,
    config_revision TEXT NOT NULL CHECK (length(config_revision) BETWEEN 1 AND 128),
    mode TEXT NOT NULL DEFAULT 'shadow' CHECK (mode IN ('shadow','observed','live')),
    source_id TEXT CHECK (source_id IS NULL OR length(source_id) BETWEEN 1 AND 128),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','leased','retry','source_blocked','observed_partial','verified')),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    lease_token UUID,
    lease_owner TEXT,
    lease_expires_at TIMESTAMPTZ,
    lease_generation BIGINT NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
    attempt_count BIGINT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    last_error_code TEXT,
    last_verified_proof JSONB,
    last_observation JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pipeline,branch_id,window_kind,window_start,window_end,config_revision),
    FOREIGN KEY (pipeline,branch_id,window_kind,config_revision)
      REFERENCES integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision),
    CHECK (window_end >= window_start),
    CHECK (window_kind <> 'day' OR window_start = window_end),
    CHECK ((status = 'leased' AND lease_token IS NOT NULL AND lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL)
        OR (status <> 'leased' AND lease_token IS NULL AND lease_owner IS NULL AND lease_expires_at IS NULL)),
    CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),
    CHECK (status <> 'verified' OR last_verified_proof IS NOT NULL),
    CHECK (mode <> 'live' OR source_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS report_sync_one_branch_lease
    ON integrations.sync_jobs(pipeline,branch_id) WHERE status='leased';
CREATE INDEX IF NOT EXISTS report_sync_jobs_due
    ON integrations.sync_jobs(mode,next_attempt_at,pipeline,branch_id)
    WHERE status IN ('pending','retry','source_blocked','observed_partial');
CREATE INDEX IF NOT EXISTS report_sync_jobs_expired
    ON integrations.sync_jobs(lease_expires_at) WHERE status='leased';
CREATE TABLE IF NOT EXISTS integrations.sync_attempts (
    id BIGSERIAL PRIMARY KEY,
    job_id BIGINT NOT NULL REFERENCES integrations.sync_jobs(id),
    lease_generation BIGINT NOT NULL CHECK (lease_generation > 0),
    worker_id TEXT NOT NULL CHECK (length(worker_id) BETWEEN 1 AND 120),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    outcome TEXT CHECK (outcome IN ('retry','source_blocked','observed_partial','verified','lease_expired')),
    error_code TEXT CHECK (error_code IS NULL OR error_code ~ '^[A-Z][A-Z0-9_]{0,79}$'),
    proof JSONB,
    observation JSONB,
    UNIQUE (job_id,lease_generation),
    CHECK ((finished_at IS NULL) = (outcome IS NULL)),
    CHECK ((outcome = 'verified') IS NOT TRUE OR proof IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS report_sync_attempts_recent ON integrations.sync_attempts(started_at DESC);
-- An attempt can be finished once. Retention may delete old finalized attempts;
-- the current per-window proof remains on sync_jobs and is not pruned with them.
CREATE OR REPLACE FUNCTION integrations.keep_report_sync_outcome() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.finished_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'Finalized sync attempts are immutable' USING ERRCODE='55000';
    END IF;
    IF NEW.job_id <> OLD.job_id OR NEW.lease_generation <> OLD.lease_generation OR NEW.started_at <> OLD.started_at THEN
        RAISE EXCEPTION 'Sync attempt identity is immutable' USING ERRCODE='55000';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS report_sync_outcome_immutable ON integrations.sync_attempts;
CREATE TRIGGER report_sync_outcome_immutable BEFORE UPDATE ON integrations.sync_attempts
    FOR EACH ROW EXECUTE FUNCTION integrations.keep_report_sync_outcome();
COMMENT ON TABLE integrations.sync_checkpoints IS 'Roster-driven planning cursor; verified_through advances only across contiguous, source-proven closed windows. Discovery rows carry only attempt time/error, never a date cursor or proof.';
COMMENT ON TABLE integrations.sync_jobs IS 'One reusable Sales/Kitty branch/window job. Shadow/source-blocked work cannot certify business data.';
COMMENT ON TABLE integrations.sync_attempts IS 'Bounded, secret-free operational attempt receipts; finalized outcomes cannot be rewritten.';
COMMIT;
