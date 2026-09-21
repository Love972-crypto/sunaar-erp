-- OB-23 (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12): customer
-- identity across showrooms.
--
-- Identity is showroom + customer ID. crm.customers is already
-- UNIQUE (branch_id, cust_id) with unique_customer_id = '<branch_id>/<cust_id>',
-- and one person has one ID per showroom. The NEW rule links the same person
-- across showrooms AUTOMATICALLY on the mobile number alone, and the link is
-- COMPUTED ON READ from the normalised mobile
-- (backend/src/services/mobileIdentity.service.js). No new table: this file
-- only widens the approved crm.customer_link_overrides (OQ-04) so an admin can
-- record the exception, and an admin override ALWAYS wins over the automatic
-- link.
--
--   entity_type 'customer_identity'
--     entity_key   = crm.customers.unique_customer_id of the showroom record
--                    whose profile membership is being corrected
--     action 'link'   customer_id = the crm.customers row this record belongs
--                     with (a manual link the mobile does not give)
--     action 'unlink' customer_id NULL: this showroom record stands on its own,
--                     whatever the mobile says — the admin's answer to a shared
--                     family number that put two people in one profile
--     previous_link_method 'direct' = the automatic mobile link this replaces,
--                     'manual' an earlier override, 'none' no link at all
--
-- Unlike 'bill' and 'kitty_account', an identity link is deliberately NOT
-- restricted to one showroom: linking across showrooms is its whole purpose.
-- Customer masters are still never merged and no source row is ever written;
-- readers apply the current override after the automatic mobile link, exactly
-- as they already apply it after a source link.
--
-- Idempotent and schema-qualified: each CHECK is dropped and re-added, so a
-- re-run is a no-op. Needs migrations/2026_09_21_customer_link_overrides.sql,
-- which creates the table, and must be registered after it in db/migrate.js.
-- That earlier file owns the same entity_type CHECK with the two-value list,
-- and migrate.js re-runs every file on every run, so it was taught (2026-09-21
-- repair) to re-add its list only when the constraint has not already been
-- widened here. Without that guard the whole migration RUN — not this file —
-- fails with 23514 as soon as one 'customer_identity' row exists.
BEGIN;

/* The third entity type. A database that never ran this file keeps the
   two-value CHECK, so an identity write fails with 23514 and the service says
   the storage is not configured; identity READS need nothing from this file,
   because they simply find no override rows. */
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_entity_type_check;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_entity_type_check
    CHECK (entity_type IN ('bill','kitty_account','customer_identity'));

/* An identity override names a customer record, so its key must look like
   '<branch_id>/<cust_id>' — the unique_customer_id shape. The other entity
   types keep only the generic key check above them. */
ALTER TABLE crm.customer_link_overrides DROP CONSTRAINT IF EXISTS customer_link_overrides_identity_key_check;
ALTER TABLE crm.customer_link_overrides ADD CONSTRAINT customer_link_overrides_identity_key_check
    CHECK (entity_type <> 'customer_identity' OR entity_key ~ '^[1-9][0-9]{0,9}/.+$');

/* A record must never be linked to itself, but that is a cross-row rule (it
   compares entity_key with crm.customers.unique_customer_id), and a CHECK may
   not run a subquery. crmLinkOverrides.service.js refuses it before the
   insert, inside the same transaction that holds the record lock. */

/* Reading every identity override of one customer (the profile's "who was
   unlinked from me" probe) without scanning the bill and Kitty rows. */
CREATE INDEX IF NOT EXISTS idx_customer_link_overrides_identity
    ON crm.customer_link_overrides (entity_key, id DESC) WHERE entity_type = 'customer_identity';

COMMENT ON TABLE crm.customer_link_overrides IS
    'Append-only manual link/unlink of a bill, a Kitty account or a showroom customer record to a customer profile (W10-02 OQ-04; OB-23 identity). Source rows are never modified; customers are never merged. Latest row per entity is current.';

COMMIT;
