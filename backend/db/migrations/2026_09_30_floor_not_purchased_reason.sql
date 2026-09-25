-- Floor gate: why a customer did not buy (owner decision 24-Sep-2026).
--
-- When an RSO closes a customer who did NOT purchase, they pick one reason:
--   rate_high         Rate zyada          (price too high)
--   design_not_liked  Design pasand nahi  (did not like the design)
--   just_looking      Sirf dekhne aaye    (just looking)
--   come_later        Baad me aayenge     (will come later)
--   no_stock          Stock nahi tha      (item not in stock)
--   other             Other               (not_purchased_note is required)
--
-- Columns on crm.floor_visits, no new table. The manager's close-incomplete
-- reason stays in close_reason and is a separate thing. Visits closed before
-- this file have no reason: the MIS shows them as "No reason recorded",
-- never dropped or merged. The service requires the reason on close; the
-- CHECKs only refuse a code outside the list, "Other" without a note, and a
-- reason on a customer who did purchase.
--
-- Apply BEFORE deploying the floor code that writes these columns. Keep the
-- list identical to NOT_PURCHASED_REASONS in src/services/floorWheel.js.
-- Idempotent: safe to re-run.

ALTER TABLE crm.floor_visits
    ADD COLUMN IF NOT EXISTS not_purchased_reason TEXT,
    ADD COLUMN IF NOT EXISTS not_purchased_note   TEXT;

ALTER TABLE crm.floor_visits DROP CONSTRAINT IF EXISTS floor_visits_not_purchased_reason_check;
ALTER TABLE crm.floor_visits
    ADD CONSTRAINT floor_visits_not_purchased_reason_check
    CHECK (not_purchased_reason IS NULL OR not_purchased_reason IN (
        'rate_high', 'design_not_liked', 'just_looking', 'come_later', 'no_stock', 'other'));

ALTER TABLE crm.floor_visits DROP CONSTRAINT IF EXISTS floor_visits_not_purchased_other_note;
ALTER TABLE crm.floor_visits
    ADD CONSTRAINT floor_visits_not_purchased_other_note
    CHECK (not_purchased_reason IS DISTINCT FROM 'other' OR NULLIF(btrim(not_purchased_note), '') IS NOT NULL);

ALTER TABLE crm.floor_visits DROP CONSTRAINT IF EXISTS floor_visits_not_purchased_only_no;
ALTER TABLE crm.floor_visits
    ADD CONSTRAINT floor_visits_not_purchased_only_no
    CHECK (purchased IS DISTINCT FROM TRUE OR not_purchased_reason IS NULL);

COMMENT ON COLUMN crm.floor_visits.not_purchased_reason IS
    'Why the customer did not purchase, picked by the RSO on close: rate_high, '
    'design_not_liked, just_looking, come_later, no_stock, other. NULL on a visit '
    'closed before 24-Sep-2026 (shown as "No reason recorded").';
COMMENT ON COLUMN crm.floor_visits.not_purchased_note IS
    'Free text for not_purchased_reason = other.';
