-- Org master data audit trail (W8-05; findings SEC-07 and SEC-M2).
--
-- Owner approval: OQ-04 in docs/implementation/OWNER_DECISIONS_2026-09-14.md
-- (third batch) approves audit.entity_change_events. As with every approved
-- table, the approval covers local implementation; applying this file to the
-- production database needs separate deployment authorization.
--
-- One append-only row per create, update, delete or deactivate of org master
-- data: login accounts (hr.employees, identity.admins), showrooms
-- (core.branches), non-login staff (hr.staff) and categories
-- (core.categories). W9-01 reuses the same table for target, incentive,
-- scoring, Kitty cut-off and customer corrections, and owner decision U165
-- adds hiding or restoring an RSO in the "no target set" alert
-- ('rso_alert_status', keyed by the numeric emp code). U203 adds the
-- customer-level do-not-contact change ('customer_contact_restriction', keyed
-- by crm.customers.id; owner decision OQ-06). Each row keeps the actor,
-- the timestamp, an optional reason, the source reference (the API route or
-- the bulk-import row) and the before/after state.
--
-- U167 gives a month's target commands their own actions: 'lock', 'unlock',
-- 'copy' and 'finalize' (earlier they were recorded as 'update', with the
-- route in source_ref). Re-run this file before deploying the targets code
-- that writes them: until the action CHECK is widened, a lock, unlock, copy
-- or payout finalize fails closed with 409 ENTITY_AUDIT_NOT_CONFIGURED.
-- Rows already written as 'update' stay valid and are not rewritten.
--
-- Owner 16-Oct-2026 adds 'unfinalize': a Super admin's undo of a payout
-- finalize, whose before-state is the removed snapshot. Until this file is
-- re-run, an undo fails closed the same way (409 ENTITY_AUDIT_NOT_CONFIGURED)
-- and the month stays finalized.
--
-- Secrets never enter a state. The writer in
-- src/services/entityChange.service.js drops password hashes and records
-- password_changed:true instead; the CHECK below refuses a top-level
-- password_hash or password key as a second line of defence.
--
-- Apply BEFORE deploying the org code that writes it: without this table,
-- every user, admin, showroom, staff and category change fails closed with
-- 409 ENTITY_AUDIT_NOT_CONFIGURED instead of going unrecorded.
--
-- The audit schema itself comes from 00-schemas.sql. Every statement is
-- idempotent (IF NOT EXISTS, named constraints dropped and re-added,
-- CREATE OR REPLACE, DROP TRIGGER IF EXISTS), so re-running is a no-op.
BEGIN;

CREATE TABLE IF NOT EXISTS audit.entity_change_events (
    id           BIGSERIAL   PRIMARY KEY,
    entity_type  TEXT        NOT NULL,   -- CHECKs are (re)applied below
    entity_id    BIGINT      NOT NULL,
    action       TEXT        NOT NULL,
    actor_type   TEXT        NOT NULL,
    actor_id     INTEGER     NOT NULL,
    actor_name   TEXT,
    actor_role   TEXT,
    reason       TEXT,
    source_ref   TEXT,
    before_state JSONB,
    after_state  JSONB,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

/* Named constraints, dropped and re-added, so a later package can widen a
   list by editing this file and re-running it. Keep ENTITY_TYPES,
   ENTITY_ACTIONS and ACTOR_TYPES in entityChange.service.js identical;
   backend/test/orgAuditTrail.postgres.test.js compares them. */
ALTER TABLE audit.entity_change_events DROP CONSTRAINT IF EXISTS entity_change_events_entity_type_check;
-- OB-19 (owner decision 20-Sep-2026): 'customer_whatsapp_consent' is a
-- customer's WhatsApp opt-out, audited exactly like do-not-contact. Keep this
-- list in step with ENTITY_TYPES in entityChange.service.js; the list itself
-- carries no comment, because orgAuditTrail.postgres.test.js reads it.
ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_entity_type_check
    CHECK (entity_type IN ('employee','admin','branch','staff','category','vendor',
                           'target_scheme','incentive_config','scoring_config','kitty_cutoff',
                           'customer_date_correction','google_review_assignment',
                           'rso_alert_status','customer_contact_restriction',
                           'customer_whatsapp_consent'));
ALTER TABLE audit.entity_change_events DROP CONSTRAINT IF EXISTS entity_change_events_action_check;
ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_action_check
    CHECK (action IN ('create','update','delete','deactivate',
                      'lock','unlock','copy','finalize','unfinalize'));
ALTER TABLE audit.entity_change_events DROP CONSTRAINT IF EXISTS entity_change_events_actor_type_check;
ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_actor_type_check
    CHECK (actor_type IN ('admin','employee'));
ALTER TABLE audit.entity_change_events DROP CONSTRAINT IF EXISTS entity_change_events_ids_positive;
ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_ids_positive
    CHECK (entity_id > 0 AND actor_id > 0);
ALTER TABLE audit.entity_change_events DROP CONSTRAINT IF EXISTS entity_change_events_text_bounds;
ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_text_bounds
    CHECK ((reason IS NULL OR length(reason) BETWEEN 1 AND 1000)
       AND (source_ref IS NULL OR length(source_ref) BETWEEN 1 AND 300));
/* A create has no before-state and a delete no after-state; every event has
   at least one, and each state is a JSON object. */
ALTER TABLE audit.entity_change_events DROP CONSTRAINT IF EXISTS entity_change_events_state_shape;
ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_state_shape
    CHECK ((before_state IS NOT NULL OR after_state IS NOT NULL)
       AND (before_state IS NULL OR jsonb_typeof(before_state) = 'object')
       AND (after_state  IS NULL OR jsonb_typeof(after_state)  = 'object'));
ALTER TABLE audit.entity_change_events DROP CONSTRAINT IF EXISTS entity_change_events_no_secrets;
ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_no_secrets
    CHECK (NOT (COALESCE(before_state, '{}'::jsonb) ?| ARRAY['password_hash','password'])
       AND NOT (COALESCE(after_state,  '{}'::jsonb) ?| ARRAY['password_hash','password']));

-- One entity's history, newest first; one actor's changes, newest first.
CREATE INDEX IF NOT EXISTS idx_entity_change_events_entity
    ON audit.entity_change_events (entity_type, entity_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_entity_change_events_actor
    ON audit.entity_change_events (actor_type, actor_id, id DESC);

COMMENT ON TABLE audit.entity_change_events IS
    'Append-only master data change history (W8-05, OQ-04): actor, time, reason, source reference and before/after state without secrets. No edit or delete path; a correction is a new event.';

CREATE OR REPLACE FUNCTION audit.reject_entity_change_event_mutation()
RETURNS trigger LANGUAGE plpgsql AS $history$
BEGIN
    RAISE EXCEPTION 'Master data change history is append-only.' USING ERRCODE = '55000';
END;
$history$;
DROP TRIGGER IF EXISTS entity_change_events_append_only ON audit.entity_change_events;
CREATE TRIGGER entity_change_events_append_only BEFORE UPDATE OR DELETE ON audit.entity_change_events
    FOR EACH ROW EXECUTE FUNCTION audit.reject_entity_change_event_mutation();
DROP TRIGGER IF EXISTS entity_change_events_no_truncate ON audit.entity_change_events;
CREATE TRIGGER entity_change_events_no_truncate BEFORE TRUNCATE ON audit.entity_change_events
    FOR EACH STATEMENT EXECUTE FUNCTION audit.reject_entity_change_event_mutation();

COMMIT;
