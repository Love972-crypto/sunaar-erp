/* Owner-approved 2026-09-11: use the existing integrations schema.

   Every conversation, including its question/answer/evidence rows, expires
   seven days after it begins. Later messages never extend that deadline.
   The API excludes expired rows immediately; cleanup deletes them every minute.
*/

CREATE TABLE IF NOT EXISTS integrations.ai_conversations (
    id                  UUID PRIMARY KEY,
    account_type        TEXT NOT NULL CHECK (account_type IN ('admin', 'employee')),
    account_id          BIGINT NOT NULL CHECK (account_id > 0),
    context_key         TEXT NOT NULL CHECK (context_key ~ '^[a-f0-9]{64}$'),
    page_key            TEXT NOT NULL CHECK (char_length(page_key) BETWEEN 2 AND 80),
    title               TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
    initial_request_id  UUID NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
    expires_at          TIMESTAMPTZ NOT NULL DEFAULT (statement_timestamp() + INTERVAL '168 hours'),
    CONSTRAINT ai_conversation_fixed_retention
        CHECK (expires_at = created_at + INTERVAL '168 hours'),
    UNIQUE (account_type, account_id, initial_request_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_conversation_owner_context
    ON integrations.ai_conversations (account_type, account_id, context_key, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_conversation_expiry
    ON integrations.ai_conversations (expires_at);

CREATE TABLE IF NOT EXISTS integrations.ai_messages (
    id                  UUID PRIMARY KEY,
    conversation_id     UUID NOT NULL REFERENCES integrations.ai_conversations(id) ON DELETE CASCADE,
    request_id          UUID NOT NULL,
    sequence_no         INTEGER NOT NULL CHECK (sequence_no BETWEEN 1 AND 40),
    role                TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content             TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 16000),
    answer              JSONB,
    evidence            JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(evidence) = 'array'),
    calculations        JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(calculations) = 'array'),
    limitations         JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(limitations) = 'array'),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
    CHECK ((role='user' AND answer IS NULL) OR (role='assistant' AND jsonb_typeof(answer)='object')),
    UNIQUE (conversation_id, sequence_no),
    UNIQUE (conversation_id, request_id, role)
);

CREATE INDEX IF NOT EXISTS idx_ai_message_request
    ON integrations.ai_messages (request_id) WHERE role='user';

/* Owner-requested 2026-09-11: the active Gemini model is chosen from a live
   dropdown rather than a redeploy, so newly released models appear on their
   own. The API key itself stays in backend environment/secret storage and is
   never stored here. An unset row falls back to GEMINI_MODEL. */
CREATE TABLE IF NOT EXISTS integrations.ai_settings (
    key         TEXT PRIMARY KEY CHECK (key IN ('model')),
    value       TEXT NOT NULL CHECK (value ~ '^gemini-[a-zA-Z0-9._-]{1,80}$'),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
    updated_by  TEXT NOT NULL CHECK (char_length(updated_by) BETWEEN 1 AND 80)
);

/* A branch that never sells cannot contribute to any representative's total, but
   its permanently absent sales rows fail the GLOBAL completeness check that RSO
   actuals depend on — so one warehouse withholds every RSO figure forever.
   This list is OWNER-DECLARED and must never be inferred from missing data:
   inferring it would silently drop a real showroom the moment a sync fails.
   Idempotent: the constraints are replaced rather than re-added. */
ALTER TABLE integrations.ai_settings DROP CONSTRAINT IF EXISTS ai_settings_key_check;
ALTER TABLE integrations.ai_settings DROP CONSTRAINT IF EXISTS ai_settings_value_check;
ALTER TABLE integrations.ai_settings ADD CONSTRAINT ai_settings_key_check
    CHECK (key IN ('model', 'non_selling_branches'));
ALTER TABLE integrations.ai_settings ADD CONSTRAINT ai_settings_value_check
    CHECK ((key = 'model' AND value ~ '^gemini-[a-zA-Z0-9._-]{1,80}$')
        OR (key = 'non_selling_branches' AND value ~ '^[A-Za-z0-9_-]{1,20}(,[A-Za-z0-9_-]{1,20})*$'));

/* Seeded from evidence, not assumption: KHO has zero rows in
   sales.branch_day_sync and zero in sales.transactions across its entire
   history, while a trading branch has 1,559 and 65,498. Edit this row to change
   which branches are treated as non-selling. */
INSERT INTO integrations.ai_settings (key, value, updated_by)
     VALUES ('non_selling_branches', 'KHO', 'migration')
ON CONFLICT (key) DO NOTHING;
