/* The one SQL form of the shared "reachable mobile" rule (OB-23).

   Owner decision 20-Sep-2026 (OWNER_DECISIONS_2026-09-14.md batch 12): ONE
   rule answers "may this mobile be treated as a real, reachable number?", and
   every caller that asks it uses that rule. In JavaScript that is
   backend/src/services/mobileIdentity.service.js (linkableMobile /
   linkableMobileSql). Inside the database it is the two functions below,
   which customer_reference.ingest_referral() calls.

   This is a migration of its own, applied immediately before crm-schema.sql,
   for one reason: customer-reference-schema.sql depends on these functions,
   and a suite that applies only that file (backend/test/
   customerReferenceInactive.postgres.test.js) must be able to apply the REAL
   definition rather than a copy written into a fixture.

   Idempotent and schema-qualified: CREATE SCHEMA IF NOT EXISTS plus CREATE OR
   REPLACE, so a re-run changes nothing. It creates no table.

   THE LITERAL LIST IS GENERATED from MOBILE_JUNK_PATTERNS in that JavaScript
   module. backend/test/mobileRuleCallers.test.js asserts that this file's
   literals are EXACTLY the module's, and
   backend/test/mobileRuleDatabase.postgres.test.js EXECUTES both sides against
   every literal and every owner-named junk form, so the two cannot drift. Do
   not edit the list by hand: add a pattern in the module and regenerate.

   NOT crm.valid_mobile() (crm-schema.sql), which also rejects any digit
   repeated six or more times. That is the Data Fill Rate SCORING rule (owner
   2026-06-13) and must never be used for linking: rejecting a real customer's
   number there costs a fill-rate point, while rejecting one for linking would
   split a real person's profile. */
BEGIN;

CREATE SCHEMA IF NOT EXISTS crm;

CREATE OR REPLACE FUNCTION crm.junk_mobile(p TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $fn$
    SELECT regexp_replace(COALESCE(p, ''), '\D', '', 'g') <> ''
       AND length(regexp_replace(COALESCE(p, ''), '\D', '', 'g')) >= 10
       AND right(regexp_replace(COALESCE(p, ''), '\D', '', 'g'), 10) = ANY (ARRAY[
        '0000000000', '0123456789', '0987654321', '1098765432', '1111111111',
        '1234567890', '2109876543', '2222222222', '2345678901', '3210987654',
        '3333333333', '3456789012', '4321098765', '4444444444', '4567890123',
        '5432109876', '5555555555', '5678901234', '6543210987', '6666666666',
        '6789012345', '7654321098', '7777777777', '7890123456', '8765432109',
        '8888888888', '8901234567', '9012345678', '9876543210', '9999999999'
    ]::TEXT[]);
$fn$;

CREATE OR REPLACE FUNCTION crm.linkable_mobile(p TEXT)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $fn$
    SELECT length(regexp_replace(COALESCE(p, ''), '\D', '', 'g')) >= 10
       AND right(regexp_replace(COALESCE(p, ''), '\D', '', 'g'), 10) ~ '^[6-9][0-9]{9}$'
       AND NOT crm.junk_mobile(p);
$fn$;

COMMIT;
