-- W10-02 (C360-07). Approved by the owner on 14-Sep-2026 (OQ-04, third batch):
-- crm.customer_link_overrides and its current view. Approval covers local
-- implementation; applying it to production needs deployment authorization.
--
-- A manual, audited correction of which customer record a bill or a Kitty
-- account belongs to. Source rows (payments.collections, sales.transactions,
-- kitty.scheme_customer_accounts) are never modified and customer masters are
-- never merged: readers apply the current override AFTER the direct source
-- link (crmCustomer.service.js through crmLinkOverrides.service.js).
--
--   entity_type 'bill'          entity_key = payments.v_bill_net.unique_bill_id
--                               ("<FY>/<branch_id>/<invoice>")
--   entity_type 'kitty_account' entity_key = kitty.scheme_customer_accounts
--                               .source_record_key
--   action 'link'   customer_id = the crm.customers row the record now counts for
--   action 'unlink' customer_id NULL: the record counts for nobody
--
-- Append-only. The latest row per (entity_type, entity_key) is the current
-- state (crm.v_customer_link_current); reversing a change appends another row,
-- so the history always keeps both. "Latest" is the highest id: the writer
-- takes the id (nextval) and created_at (clock_timestamp()) only after it holds
-- the per-record advisory lock, so per record the id order is the order the
-- changes were applied in. NOW() is the transaction start, taken before that
-- lock, and must never order the events.
--
-- previous_* records the effective link the change replaced ('direct' from the
-- source, 'manual' from an earlier override, 'none' when the record counted
-- for nobody).
--
-- Who may write (owner decision OQ-05, provisional): super_admin and admin,
-- no second approver. The rule is enforced by the service and the route; the
-- table records the actor and role of every change.
--
-- Idempotent and schema-qualified: every object is created IF NOT EXISTS or
-- replaced, and every CHECK is dropped and re-added, so a re-run is a no-op.
-- The ONE exception is the entity_type CHECK, which a later migration widens:
-- it is re-added only when it has not already been widened, or the re-run
-- would fail against rows the later migration allows (see below).
-- Needs crm.customers (crm-schema.sql). No FK points at payments or kitty:
-- the service validates each key against its source instead.
BEGIN;

CREATE TABLE IF NOT EXISTS crm.customer_link_overrides (
    id                   BIGSERIAL   PRIMARY KEY,
    entity_type          TEXT        NOT NULL,   -- CHECKs are (re)applied below
    entity_key           TEXT        NOT NULL,
    action               TEXT        NOT NULL,
    customer_id          BIGINT      REFERENCES crm.customers(id) ON DELETE RESTRICT,
    previous_customer_id BIGINT      REFERENCES crm.customers(id) ON DELETE RESTRICT,
    previous_link_method TEXT        NOT NULL,
    reason               TEXT        NOT NULL,
    actor_type           TEXT        NOT NULL,
    actor_id             INTEGER     NOT NULL,
    actor_name           TEXT,
    actor_role           TEXT,
    request_key          TEXT        NOT NULL,
    request_fingerprint  TEXT        NOT NULL,
    result               JSONB       NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
/* A database that ran an earlier draft of this file kept DEFAULT NOW(). */
ALTER TABLE crm.customer_link_overrides ALTER COLUMN created_at SET DEFAULT clock_timestamp();

/* One request key, one change: a retry of the same request replays it. */
CREATE UNIQUE INDEX IF NOT EXISTS ux_customer_link_overrides_request
    ON crm.customer_link_overrides (request_key);
/* The current view (its DISTINCT ON order, so no sort), the history and the
   readers' "is this record overridden" probe. Replaces an earlier draft's
   (entity_type, entity_key, created_at DESC, id DESC) index, which ordered by
   a time taken before the record lock. */
DROP INDEX IF EXISTS crm.idx_customer_link_overrides_entity;
CREATE INDEX IF NOT EXISTS idx_customer_link_overrides_entity_order
    ON crm.customer_link_overrides (entity_type, entity_key, id DESC);
/* History of the records a customer gained or lost. */
CREATE INDEX IF NOT EXISTS idx_customer_link_overrides_customer
    ON crm.customer_link_overrides (customer_id, created_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customer_link_overrides_previous
    ON crm.customer_link_overrides (previous_customer_id, created_at DESC) WHERE previous_customer_id IS NOT NULL;

/* The entity_type list is the ONE constraint a later migration widens:
   migrations/2026_09_25_customer_identity_links.sql adds 'customer_identity'.
   migrate.js has no tracking table and re-runs every file in order, so
   unconditionally re-adding the two-value list here broke the whole migration
   RUN with 23514 ("violated by some row") the moment one identity override
   existed — this file runs BEFORE the file that widens it. It is therefore
   (re)written only when it is missing or has not already been widened: a
   database that has moved on keeps the wider list, a fresh or older one still
   gets the list this migration is responsible for. */
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_catalog.pg_constraint
         WHERE conrelid = 'crm.customer_link_overrides'::regclass
           AND conname  = 'customer_link_overrides_entity_type_check'
           AND pg_catalog.pg_get_constraintdef(oid) LIKE '%customer_identity%'
    ) THEN
        ALTER TABLE crm.customer_link_overrides
            DROP CONSTRAINT IF EXISTS customer_link_overrides_entity_type_check;
        ALTER TABLE crm.customer_link_overrides
            ADD CONSTRAINT customer_link_overrides_entity_type_check
            CHECK (entity_type IN ('bill','kitty_account'));
    END IF;
END $$;
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_entity_key_check;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_entity_key_check
    CHECK (length(entity_key) BETWEEN 1 AND 300 AND btrim(entity_key) = entity_key);
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_action_check;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_action_check
    CHECK (action IN ('link','unlink'));
/* A link names the customer; an unlink names nobody. */
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_action_shape;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_action_shape
    CHECK ((action = 'link' AND customer_id IS NOT NULL) OR (action = 'unlink' AND customer_id IS NULL));
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_previous_check;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_previous_check
    CHECK (previous_link_method IN ('direct','manual','none')
       AND (previous_link_method = 'none') = (previous_customer_id IS NULL));
/* No empty change: a link moves the record to a different customer and an
   unlink removes a record that counted for someone. */
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_changes_something;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_changes_something
    CHECK ((action = 'link' AND customer_id IS DISTINCT FROM previous_customer_id)
        OR (action = 'unlink' AND previous_customer_id IS NOT NULL));
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_reason_check;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_reason_check
    CHECK (length(reason) BETWEEN 1 AND 1000 AND btrim(reason) <> '');
/* People only: HTTP sessions are admin or employee accounts. */
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_actor_check;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_actor_check
    CHECK (actor_type IN ('admin','employee') AND actor_id > 0);
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_request_check;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_request_check
    CHECK (request_key ~ '^[A-Za-z0-9_-]{16,100}$' AND length(request_fingerprint) = 64);

COMMENT ON TABLE crm.customer_link_overrides IS
    'Append-only manual link/unlink of a bill or Kitty account to a customer record (W10-02, OQ-04). Source rows are never modified; customers are never merged. Latest row per entity is current.';

CREATE OR REPLACE FUNCTION crm.reject_customer_link_override_mutation()
RETURNS trigger LANGUAGE plpgsql AS $link_history$
BEGIN
    RAISE EXCEPTION 'Customer link overrides are append-only. Record a new link or unlink instead.' USING ERRCODE = '55000';
END;
$link_history$;
DROP TRIGGER IF EXISTS customer_link_overrides_append_only ON crm.customer_link_overrides;
CREATE TRIGGER customer_link_overrides_append_only BEFORE UPDATE OR DELETE ON crm.customer_link_overrides
    FOR EACH ROW EXECUTE FUNCTION crm.reject_customer_link_override_mutation();
DROP TRIGGER IF EXISTS customer_link_overrides_no_truncate ON crm.customer_link_overrides;
CREATE TRIGGER customer_link_overrides_no_truncate BEFORE TRUNCATE ON crm.customer_link_overrides
    FOR EACH STATEMENT EXECUTE FUNCTION crm.reject_customer_link_override_mutation();

/* The current state per record: the latest event by id (lock order, see the
   header). customer_* name the customer a 'link' points at (NULL for an
   unlink). */
CREATE OR REPLACE VIEW crm.v_customer_link_current AS
SELECT DISTINCT ON (o.entity_type, o.entity_key)
       o.id,
       o.entity_type,
       o.entity_key,
       o.action,
       o.customer_id,
       c.unique_customer_id,
       c.branch_id  AS customer_branch_id,
       c.cust_id    AS customer_code,
       o.previous_customer_id,
       o.previous_link_method,
       o.reason,
       o.actor_type,
       o.actor_id,
       o.actor_name,
       o.created_at
  FROM crm.customer_link_overrides o
  LEFT JOIN crm.customers c ON c.id = o.customer_id
 ORDER BY o.entity_type, o.entity_key, o.id DESC;

COMMENT ON VIEW crm.v_customer_link_current IS
    'Current manual link state per bill or Kitty account: the latest crm.customer_link_overrides row.';

COMMIT;
