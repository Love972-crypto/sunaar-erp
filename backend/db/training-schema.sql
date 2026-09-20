-- Training & Resources catalogue and engagement history.
-- Business data lives in the dedicated training schema; public remains empty.

CREATE SCHEMA IF NOT EXISTS training;

CREATE TABLE IF NOT EXISTS training.content_items (
    id                         BIGSERIAL PRIMARY KEY,
    drive_file_id              TEXT NOT NULL UNIQUE,
    drive_resource_key         TEXT,
    drive_mime_type            TEXT NOT NULL,
    drive_source_revision      TEXT,
    source_name                TEXT NOT NULL,
    resource_type              TEXT NOT NULL
                                 CHECK (resource_type IN ('video', 'pdf', 'document')),
    title                      TEXT NOT NULL,
    topic                      TEXT NOT NULL,
    description                TEXT,
    duration_seconds           INTEGER
                                 CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
    status                     TEXT NOT NULL DEFAULT 'draft'
                                 CHECK (status IN ('draft', 'published', 'archived')),
    created_by_account_type    TEXT NOT NULL
                                 CHECK (created_by_account_type IN ('admin', 'employee', 'system')),
    created_by_account_id      BIGINT,
    created_by_name            TEXT NOT NULL,
    published_at               TIMESTAMPTZ,
    archived_at                TIMESTAMPTZ,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_training_content_status_created
    ON training.content_items (status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_training_content_type
    ON training.content_items (resource_type);
CREATE INDEX IF NOT EXISTS idx_training_content_topic_lc
    ON training.content_items (LOWER(topic));

-- Existing legacy seeds are pinned to their current Drive revision on first
-- authenticated access. Every resource created through the API is pinned at
-- creation time.
ALTER TABLE training.content_items
    ADD COLUMN IF NOT EXISTS drive_source_revision TEXT;
ALTER TABLE training.content_items
    ADD COLUMN IF NOT EXISTS drive_resource_key TEXT;

CREATE TABLE IF NOT EXISTS training.engagement_sessions (
    id                         BIGSERIAL PRIMARY KEY,
    content_item_id            BIGINT NOT NULL
                                 REFERENCES training.content_items(id) ON DELETE RESTRICT,
    content_title              TEXT NOT NULL,
    content_topic              TEXT NOT NULL,
    content_type               TEXT NOT NULL
                                 CHECK (content_type IN ('video', 'pdf', 'document')),
    account_type               TEXT NOT NULL
                                 CHECK (account_type IN ('admin', 'employee')),
    account_id                 BIGINT NOT NULL,
    client_start_key           UUID,
    user_name                  TEXT NOT NULL,
    user_employee_code         TEXT,
    user_role                  TEXT NOT NULL,
    user_branch_ids            INTEGER[] NOT NULL DEFAULT '{}',
    user_branches              JSONB NOT NULL DEFAULT '[]'::jsonb,
    started_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at                   TIMESTAMPTZ,
    last_heartbeat_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    active_seconds             INTEGER NOT NULL DEFAULT 0
                                 CHECK (active_seconds >= 0),
    last_position_seconds      NUMERIC(12, 3) NOT NULL DEFAULT 0
                                 CHECK (last_position_seconds >= 0),
    last_heartbeat_sequence    INTEGER NOT NULL DEFAULT 0
                                 CHECK (last_heartbeat_sequence >= 0),
    last_heartbeat_active_seconds INTEGER NOT NULL DEFAULT 0
                                 CONSTRAINT chk_training_heartbeat_active_seconds
                                 CHECK (last_heartbeat_active_seconds BETWEEN 0 AND 20),
    session_status             TEXT NOT NULL DEFAULT 'open'
                                 CHECK (session_status IN ('open', 'ended', 'timeout')),
    end_reason                 TEXT,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);

-- Safe when this schema file is re-applied over an earlier training rollout.
ALTER TABLE training.engagement_sessions
    ADD COLUMN IF NOT EXISTS user_branches JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE training.engagement_sessions
    ADD COLUMN IF NOT EXISTS client_start_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_training_sessions_start_key
    ON training.engagement_sessions (account_type, account_id, client_start_key)
    WHERE client_start_key IS NOT NULL;
ALTER TABLE training.engagement_sessions
    ADD COLUMN IF NOT EXISTS last_heartbeat_active_seconds INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_namespace n ON n.oid = t.relnamespace
         WHERE n.nspname = 'training'
           AND t.relname = 'engagement_sessions'
           AND c.conname = 'chk_training_heartbeat_active_seconds'
    ) THEN
        ALTER TABLE training.engagement_sessions
            ADD CONSTRAINT chk_training_heartbeat_active_seconds
            CHECK (last_heartbeat_active_seconds BETWEEN 0 AND 20);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_training_sessions_content_started
    ON training.engagement_sessions (content_item_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_training_sessions_actor_started
    ON training.engagement_sessions (account_type, account_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_training_sessions_report_range
    ON training.engagement_sessions (started_at DESC, content_type, user_role);
CREATE INDEX IF NOT EXISTS idx_training_sessions_open_heartbeat
    ON training.engagement_sessions (last_heartbeat_at)
    WHERE session_status = 'open';
CREATE INDEX IF NOT EXISTS idx_training_sessions_branches
    ON training.engagement_sessions USING GIN (user_branch_ids);

-- Idempotent migration of the two CRM videos previously hardcoded in the UI.
INSERT INTO training.content_items (
    drive_file_id, drive_mime_type, source_name, resource_type,
    title, topic, description, duration_seconds, status,
    created_by_account_type, created_by_account_id, created_by_name,
    published_at
) VALUES
    (
        '1kfRLABJ_xUexHzgwWxFhOtkJhZ0asPg1',
        'video/mp4',
        'Birthday & Anniversary Celebrations',
        'video',
        'Birthday & Anniversary Celebrations',
        'CRM',
        'Clear your backlog, wish customers and upload a photo — and see how it grows your score.',
        NULL,
        'published',
        'system',
        NULL,
        'Legacy training migration',
        NOW()
    ),
    (
        '1OzZzigKAEV3mN-po__6NksFGCWy7xLSg',
        'video/mp4',
        'Add a Customer Reference',
        'video',
        'Add a Customer Reference',
        'CRM',
        'How to log a walk-in customer reference, step by step — from login to save.',
        NULL,
        'published',
        'system',
        NULL,
        'Legacy training migration',
        NOW()
    )
ON CONFLICT (drive_file_id) DO NOTHING;
