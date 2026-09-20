-- Apply before the coordinated session API/client update. Old rows stay null;
-- they cannot be retrospectively merged into an inferred viewing attempt.
ALTER TABLE training.engagement_sessions ADD COLUMN IF NOT EXISTS client_start_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_training_sessions_start_key
    ON training.engagement_sessions (account_type, account_id, client_start_key)
    WHERE client_start_key IS NOT NULL;
