-- Scheme calling write integrity (W2-08). Two columns, two CHECKs and one
-- partial unique index on an existing table; no new table.
--
-- crm.scheme_call_events stays append-only. Every new call attempt now
-- carries a client-generated request key. appendCall takes
-- pg_advisory_xact_lock(hashtextextended('scheme-request:' || key, 0)),
-- then locks the task row, and:
--   * an identical replay (double click, retry after a lost response)
--     returns the stored event and inserts nothing;
--   * the same key with different call details answers 409;
--   * an expectedLatestEventId that is no longer the task's latest event
--     answers 409 with that latest event (another agent saved first).
--
-- Rows written before this migration keep request_key and
-- request_fingerprint NULL; the partial index ignores them.
--
-- Apply BEFORE deploying the service that writes these columns: every call
-- update inserts request_key and request_fingerprint. Re-running is a no-op.
-- The call_status split into contact result and business outcome is W11-02.

ALTER TABLE crm.scheme_call_events ADD COLUMN IF NOT EXISTS request_key TEXT;
ALTER TABLE crm.scheme_call_events ADD COLUMN IF NOT EXISTS request_fingerprint TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
         WHERE conrelid = 'crm.scheme_call_events'::regclass
           AND conname = 'scheme_call_events_request_key_format'
    ) THEN
        ALTER TABLE crm.scheme_call_events
            ADD CONSTRAINT scheme_call_events_request_key_format
            CHECK (request_key IS NULL OR request_key ~ '^[A-Za-z0-9_-]{16,100}$');
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
         WHERE conrelid = 'crm.scheme_call_events'::regclass
           AND conname = 'scheme_call_events_request_pair'
    ) THEN
        ALTER TABLE crm.scheme_call_events
            ADD CONSTRAINT scheme_call_events_request_pair
            CHECK ((request_key IS NULL) = (request_fingerprint IS NULL));
    END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_scheme_events_request_key
    ON crm.scheme_call_events (request_key)
    WHERE request_key IS NOT NULL;

COMMENT ON COLUMN crm.scheme_call_events.request_key IS
    'Client request identifier (^[A-Za-z0-9_-]{16,100}$). One event per key; an identical replay returns this row.';
COMMENT ON COLUMN crm.scheme_call_events.request_fingerprint IS
    'SHA-256 of the actor, task and call details sent with request_key. A different fingerprint for the same key is a 409.';
