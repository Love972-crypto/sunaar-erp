/* ─────────────────────────────────────────────────────────────────────────
   Official WhatsApp Business Cloud API integration.

   Credential material is encrypted by the application with a dedicated
   WHATSAPP_CREDENTIALS_KEY before it reaches PostgreSQL. The database stores
   only ciphertext envelopes and non-sensitive last-four hints. `public`
   remains empty.

   The first release deliberately supports one organisation-wide connection.
   `singleton_key = TRUE` makes that rule explicit while retaining a normal
   surrogate id for group/cache foreign keys and audit history.
   ────────────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS integrations;

CREATE TABLE IF NOT EXISTS integrations.whatsapp_connections (
    id                          BIGSERIAL PRIMARY KEY,
    singleton_key               BOOLEAN NOT NULL DEFAULT TRUE UNIQUE
                                    CHECK (singleton_key = TRUE),
    business_portfolio_id       TEXT,
    waba_id                     TEXT NOT NULL,
    phone_number_id             TEXT NOT NULL UNIQUE,
    meta_app_id                 TEXT NOT NULL,
    app_secret_ciphertext       TEXT NOT NULL,
    access_token_ciphertext     TEXT NOT NULL,
    verify_token_ciphertext     TEXT NOT NULL,
    webhook_callback_url        TEXT,
    app_secret_last4            TEXT NOT NULL,
    access_token_last4          TEXT NOT NULL,
    connection_status           TEXT NOT NULL DEFAULT 'draft'
                                    CHECK (connection_status IN (
                                        'draft', 'validated', 'subscribed', 'error'
                                    )),
    is_enabled                  BOOLEAN NOT NULL DEFAULT TRUE,
    display_phone_number        TEXT,
    verified_business_name      TEXT,
    phone_platform_type         TEXT,
    phone_quality_rating        TEXT,
    validated_at                TIMESTAMPTZ,
    subscribed_at               TIMESTAMPTZ,
    groups_last_synced_at       TIMESTAMPTZ,
    groups_sync_complete        BOOLEAN NOT NULL DEFAULT FALSE,
    last_error_code             TEXT,
    created_by_account_type     TEXT NOT NULL,
    created_by_account_id       BIGINT,
    created_by_name             TEXT,
    updated_by_account_type     TEXT NOT NULL,
    updated_by_account_id       BIGINT,
    updated_by_name             TEXT,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

/* Existing deployments created this table before the callback URL became
   admin-configurable. Keep the canonical schema file safely re-runnable. */
ALTER TABLE integrations.whatsapp_connections
    ADD COLUMN IF NOT EXISTS webhook_callback_url TEXT;

CREATE INDEX IF NOT EXISTS idx_whatsapp_connections_status
    ON integrations.whatsapp_connections (connection_status, is_enabled);

CREATE TABLE IF NOT EXISTS integrations.whatsapp_group_sync_runs (
    id                  BIGSERIAL PRIMARY KEY,
    connection_id       BIGINT NOT NULL
                            REFERENCES integrations.whatsapp_connections(id) ON DELETE CASCADE,
    status              TEXT NOT NULL DEFAULT 'running'
                            CHECK (status IN ('running', 'success', 'partial', 'failed')),
    groups_seen         INTEGER NOT NULL DEFAULT 0 CHECK (groups_seen >= 0),
    participants_seen   INTEGER NOT NULL DEFAULT 0 CHECK (participants_seen >= 0),
    truncated           BOOLEAN NOT NULL DEFAULT FALSE,
    failed_groups       INTEGER NOT NULL DEFAULT 0 CHECK (failed_groups >= 0),
    error_code          TEXT,
    started_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at         TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_group_sync_runs_connection
    ON integrations.whatsapp_group_sync_runs (connection_id, started_at DESC);

CREATE TABLE IF NOT EXISTS integrations.whatsapp_groups (
    connection_id       BIGINT NOT NULL
                            REFERENCES integrations.whatsapp_connections(id) ON DELETE CASCADE,
    group_id            TEXT NOT NULL,
    subject             TEXT,
    participant_count   INTEGER CHECK (participant_count IS NULL OR participant_count >= 0),
    participants_complete BOOLEAN NOT NULL DEFAULT FALSE,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_on_meta     TIMESTAMPTZ,
    first_seen_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_sync_run_id    BIGINT
                            REFERENCES integrations.whatsapp_group_sync_runs(id) ON DELETE SET NULL,
    PRIMARY KEY (connection_id, group_id)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_groups_active_subject
    ON integrations.whatsapp_groups (connection_id, is_active, LOWER(subject));

CREATE TABLE IF NOT EXISTS integrations.whatsapp_group_participants (
    connection_id       BIGINT NOT NULL,
    group_id            TEXT NOT NULL,
    wa_id               TEXT NOT NULL,
    phone_digits        TEXT NOT NULL,
    participant_role    TEXT,
    first_seen_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_sync_run_id    BIGINT
                            REFERENCES integrations.whatsapp_group_sync_runs(id) ON DELETE SET NULL,
    PRIMARY KEY (connection_id, group_id, wa_id),
    FOREIGN KEY (connection_id, group_id)
        REFERENCES integrations.whatsapp_groups(connection_id, group_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_group_participants_phone
    ON integrations.whatsapp_group_participants (connection_id, phone_digits);

/* Immutable, secret-free audit trail. Credentials and raw webhook payloads
   are intentionally excluded from this table. */
CREATE TABLE IF NOT EXISTS audit.whatsapp_connection_events (
    id                  BIGSERIAL PRIMARY KEY,
    connection_id       BIGINT
                            REFERENCES integrations.whatsapp_connections(id) ON DELETE SET NULL,
    event_type          TEXT NOT NULL CHECK (event_type IN (
                            'settings_saved', 'validation_succeeded', 'validation_failed',
                            'subscription_succeeded', 'subscription_failed',
                            'groups_sync_succeeded', 'groups_sync_partial', 'groups_sync_failed'
                        )),
    actor_account_type  TEXT NOT NULL,
    actor_account_id    BIGINT,
    actor_name          TEXT,
    ip                  INET,
    user_agent          TEXT,
    details             JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_connection_events_connection
    ON audit.whatsapp_connection_events (connection_id, created_at DESC);

COMMENT ON TABLE integrations.whatsapp_connections IS
    'Singleton organisation-wide official Meta WhatsApp Cloud API connection. Secret columns contain AES-256-GCM envelopes only.';
COMMENT ON COLUMN integrations.whatsapp_connections.webhook_callback_url IS
    'Admin-configured public HTTPS callback for Meta Webhooks, including ERP or external automation endpoints.';
COMMENT ON TABLE integrations.whatsapp_groups IS
    'Bounded cache of official Cloud Groups visible to the connected Phone Number ID.';
COMMENT ON TABLE integrations.whatsapp_group_participants IS
    'Participant wa_id cache used for admin-only number-to-group lookup. Absence is conclusive only after a fresh complete sync.';
