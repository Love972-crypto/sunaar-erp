-- Queue only new, explicitly closed no-purchase visits. The worker reads
-- customer data from the visit, so the queue itself contains no contact data.
BEGIN;

CREATE TABLE IF NOT EXISTS crm.floor_np_lead_outbox (
    visit_id        BIGINT PRIMARY KEY REFERENCES crm.floor_visits (id) ON DELETE CASCADE,
    attempts        INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    delivered_at    TIMESTAMPTZ,
    last_error      TEXT
);

CREATE INDEX IF NOT EXISTS idx_floor_np_lead_outbox_due
    ON crm.floor_np_lead_outbox (next_attempt_at, visit_id)
    WHERE delivered_at IS NULL;

COMMIT;
