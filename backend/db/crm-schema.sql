/* ───────────────────────────────────────────────────────────────────────
   CRM schema — customer master from
   `SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO`.

   Architecture mirrors sales / payments pipelines:
     - Schema `crm`
     - Table  `crm.customers`  (NOT partitioned — master data, ~tens of
              thousands of rows, dedup'd by (branch_id, cust_id))
     - Table  `crm.sync_log`   (audit per sync)
     - Table  `crm.system_flags` (one-shot migration tracker, e.g. the
              2022→yesterday backfill)
     - View   `crm.v_customers` projects CURRENT branch code so the
              display_customer_id auto-updates when a showroom is renamed
              — same rename-safe pattern as `payments.v_collections`.

   Unique key design (stable across showroom renames):
     - Stored:   unique_customer_id  = branch_id::text || '/' || cust_id
                 (uses numeric FK to core.branches — NEVER changes)
     - Display:  via view, branches.code || '/' || cust_id
                 (reflects the CURRENT showroom code)

   Storage layer responsibilities (crmStorage.service.js):
     - Drop any SP "Total" subtotal rows (BRANCH='Total', CUSTID=count)
     - Normalize 01-Jan-1900 → NULL for birthday / anniversary
     - Normalize 'na' / 'NA' → NULL for email
     - Parse RSONAME "Name-Id" → rso_name + rso_id (keep raw too)
     - Resolve BRANCH code → branch_id via core.branches; rows with no
       match are dropped + counted as skipped
     - ON CONFLICT (branch_id, cust_id) DO UPDATE to refresh changing
       fields (mobile, address, etc.)
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS crm;

CREATE TABLE IF NOT EXISTS crm.customers (
    id                   BIGSERIAL    PRIMARY KEY,

    -- Identity (stable composite key)
    branch_id            INTEGER      NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    cust_id              TEXT         NOT NULL,

    -- Stored unique key — never changes (uses numeric branch_id)
    unique_customer_id   TEXT
        GENERATED ALWAYS AS (branch_id::text || '/' || cust_id) STORED,

    -- Audit / debug
    branch_code_snapshot TEXT,                      -- whatever the SP returned at first sync ("CHK", "DLK")
    created_date         DATE,                      -- "DATE" column from SP — customer creation date

    -- Profile
    name                 TEXT,
    address              TEXT,
    mobile               TEXT,
    email                TEXT,
    birthday             DATE,                      -- 01-Jan-1900 normalized to NULL
    anniversary          DATE,                      -- 01-Jan-1900 normalized to NULL
    gst_no               TEXT,
    marital_status       TEXT,
    billing              BOOLEAN,
    kitty                BOOLEAN,

    -- Sales rep
    rso_name             TEXT,                      -- "SHILPA KUMARI"  (cleaned)
    rso_emp_code         INTEGER,                   -- 196              (parsed numeric suffix)
    rso_name_raw         TEXT,                      -- "SHILPA KUMARI-196" (audit)

    -- Sync metadata
    first_synced_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_synced_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_source          TEXT,
    raw_row              JSONB,                     -- full SP row for forward-compat / debug

    UNIQUE (branch_id, cust_id)
);

/* ─── One-shot migration: rso_id → rso_emp_code ────────────────────────
   Must run BEFORE any index/view that references rso_emp_code, so that
   on an upgrade path the rename happens before the new index creates.
   Older deployments created the column as `rso_id`. PG's RENAME is
   metadata-only — instant. Old indexes get renamed automatically. */
DO $rso_rename$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'crm' AND table_name = 'customers'
           AND column_name = 'rso_id'
    ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'crm' AND table_name = 'customers'
           AND column_name = 'rso_emp_code'
    ) THEN
        ALTER TABLE crm.customers RENAME COLUMN rso_id TO rso_emp_code;
        RAISE NOTICE 'Renamed crm.customers.rso_id → rso_emp_code.';
    END IF;
END
$rso_rename$;

CREATE INDEX IF NOT EXISTS idx_customers_branch    ON crm.customers (branch_id);
CREATE INDEX IF NOT EXISTS idx_customers_created   ON crm.customers (created_date DESC);
CREATE INDEX IF NOT EXISTS idx_customers_mobile    ON crm.customers (mobile);
CREATE INDEX IF NOT EXISTS idx_customers_name_lc   ON crm.customers (LOWER(name));
CREATE INDEX IF NOT EXISTS idx_customers_unique    ON crm.customers (unique_customer_id);
CREATE INDEX IF NOT EXISTS idx_customers_rso_emp_code ON crm.customers (rso_emp_code);
/* Last 10 mobile digits: the only phone comparison the CRM makes (directory
   mobile search, the shared-mobile count and Customer 360's "possible related
   records"; never a merge). The expression is exactly
   crmCustomer.service.js mobileLast10Sql, so those lookups can use this index
   instead of scanning crm.customers. */
CREATE INDEX IF NOT EXISTS idx_customers_mobile_last10
    ON crm.customers ((right(regexp_replace(COALESCE(mobile, ''), '\D', '', 'g'), 10)));

/* Older deploys may have left an `idx_customers_rso_id` index from when
   the column was named rso_id. The RENAME above only renames the column,
   not the index. Drop the legacy name if it survived. */
DROP INDEX IF EXISTS crm.idx_customers_rso_id;

-- ─── Sync audit ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS crm.sync_log (
    id            BIGSERIAL    PRIMARY KEY,
    sync_kind     TEXT         NOT NULL,         -- 'day' | 'month' | 'backfill' | 'report-trigger'
    from_date     DATE,
    to_date       DATE,
    source        TEXT,                          -- 'manual' | 'cron' | 'report-trigger' | 'backfill'
    sp_rows       INTEGER,                       -- rows returned by SP (after Total filter)
    inserted      INTEGER,                       -- new rows
    updated       INTEGER,                       -- existing rows refreshed via ON CONFLICT
    skipped       INTEGER,                       -- Total rows + unresolvable branches + bad rows
    status        TEXT         NOT NULL DEFAULT 'ok',   -- 'ok' | 'error'
    error         TEXT,
    started_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_crm_sync_log_started ON crm.sync_log (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_sync_log_kind    ON crm.sync_log (sync_kind, started_at DESC);

-- ─── One-shot migration tracker ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS crm.system_flags (
    flag       TEXT         PRIMARY KEY,
    applied_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    note       TEXT
);

/* ═══════════════════════════════════════════════════════════════════════
   Completeness + audit tables — mirror the sales/payments architecture
   so the CRM pipeline has the same auto-heal + audit guarantees.
   ═══════════════════════════════════════════════════════════════════════ */

/* Per (created_date, branch_id) counter — refreshed atomically after
   each sync inside crmStorage. Used by:
     - Health UI: "kis (date × branch) cell me kitne new customers aaye"
     - Heal cron: detect months/dates where a branch acquired 0 customers
                  while peer branches got many — possibly a missed sync.
   Mirrors sales.branch_day_sync shape. */
CREATE TABLE IF NOT EXISTS crm.branch_day_sync (
    created_date     DATE         NOT NULL,
    branch_id        INTEGER      NOT NULL,
    branch_code      TEXT,                              -- snapshot of branches.code at sync time
    customer_count   INTEGER      NOT NULL DEFAULT 0,
    last_sync_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_source      TEXT,
    PRIMARY KEY (created_date, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_crm_bds_date    ON crm.branch_day_sync (created_date);
CREATE INDEX IF NOT EXISTS idx_crm_bds_branch  ON crm.branch_day_sync (branch_id, created_date DESC);

/* Auto-heal queue — when a (date, branch) cell looks empty even though
   peer branches got customers that period AND this branch is normally
   active, the detection cron pushes a row here. The heal cron drains
   pending rows (oldest first), calls syncRange() to re-fetch from MSSQL,
   and updates status. Backoff ladder: 10m → 30m → 1h → 2h → 6h → 12h
   → 24h → 'stuck'. Mirrors sales.branch_heal_queue. */
CREATE TABLE IF NOT EXISTS crm.branch_heal_queue (
    created_date       DATE         NOT NULL,
    branch_id          INTEGER      NOT NULL,
    status             TEXT         NOT NULL DEFAULT 'pending'
                                    CHECK (status IN ('pending','healed','stuck')),
    attempt_count      INTEGER      NOT NULL DEFAULT 0,
    first_detected_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_attempt_at    TIMESTAMPTZ,
    next_attempt_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    healed_at          TIMESTAMPTZ,
    healed_count       INTEGER,
    last_error         TEXT,
    PRIMARY KEY (created_date, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_crm_heal_due
    ON crm.branch_heal_queue (next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_crm_heal_status
    ON crm.branch_heal_queue (status, first_detected_at DESC);

/* RSO change audit — every time a customer's rso_name flips between
   syncs. Used to spot mid-period reassignments and credit-grab
   manipulation by the CEO. Auto-populated by crmStorage UPSERT path
   (compares old vs new). Mirrors sales.rso_changes. */
CREATE TABLE IF NOT EXISTS crm.rso_changes (
    id           BIGSERIAL    PRIMARY KEY,
    branch_id    INTEGER      NOT NULL,
    cust_id      TEXT         NOT NULL,
    old_rso      TEXT,
    new_rso      TEXT,
    old_emp_code INTEGER,
    new_emp_code INTEGER,
    detected_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_crm_rso_changes_branch_cust
    ON crm.rso_changes (branch_id, cust_id);
CREATE INDEX IF NOT EXISTS idx_crm_rso_changes_new_rso
    ON crm.rso_changes (new_rso);
CREATE INDEX IF NOT EXISTS idx_crm_rso_changes_old_rso
    ON crm.rso_changes (old_rso);
CREATE INDEX IF NOT EXISTS idx_crm_rso_changes_new_emp
    ON crm.rso_changes (new_emp_code);
CREATE INDEX IF NOT EXISTS idx_crm_rso_changes_detect
    ON crm.rso_changes (detected_at DESC);

/* Admin "reviewed/OK" log for an RSO change on a customer. One row per
   (branch_id, cust_id) — covers ALL change rows for that customer.
   Mirrors sales.rso_change_reviews. */
CREATE TABLE IF NOT EXISTS crm.rso_change_reviews (
    id            BIGSERIAL    PRIMARY KEY,
    branch_id     INTEGER      NOT NULL,
    cust_id       TEXT         NOT NULL,
    reviewed_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    reviewed_by   INTEGER,                            -- soft FK to identity.admins / hr.employees
    reviewer_name TEXT,
    note          TEXT,
    UNIQUE (branch_id, cust_id)
);
CREATE INDEX IF NOT EXISTS idx_crm_rso_reviews_reviewed
    ON crm.rso_change_reviews (reviewed_at DESC);

-- ─── View — projects CURRENT branch code so renames cascade ──────────
-- Standardised column headers (same as payments.v_collections +
-- sales.v_transactions): branch_id, branch_code, branch_name,
-- customer_id, customer_name, rso_name, rso_emp_code, unique_customer_id.
DROP VIEW IF EXISTS crm.v_customers;
CREATE VIEW crm.v_customers AS
SELECT
    c.id,
    c.branch_id,
    b.code           AS branch_code,
    b.name           AS branch_name,
    c.branch_code_snapshot,
    c.cust_id        AS customer_id,         -- raw SP id, e.g. "41365" — use this for DISPLAY
    c.name           AS customer_name,
    c.unique_customer_id,                    -- internal stable key (branch_id/customer_id)
    c.created_date,
    c.address,
    c.mobile,
    c.email,
    c.birthday,
    c.anniversary,
    c.gst_no,
    c.marital_status,
    c.billing,
    c.kitty,
    c.rso_name,                              -- parsed clean name, e.g. "VIPIN KUMAR"
    c.rso_emp_code,                          -- parsed emp code, e.g. 9
    c.rso_name_raw,                          -- "VIPIN KUMAR-09" (audit)
    c.first_synced_at,
    c.last_synced_at,
    c.last_source
  FROM crm.customers c
  LEFT JOIN core.branches b ON b.id = c.branch_id;

COMMENT ON SCHEMA crm IS 'Customer master + future CRM tables (loyalty, segments, comms).';
COMMENT ON TABLE  crm.customers IS
    'Customer profiles from SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO. Dedup by (branch_id, cust_id). unique_customer_id stable across showroom renames.';
COMMENT ON VIEW   crm.v_customers IS
    'Customers with current branch code projected — use this for any UI / dashboard so renames cascade automatically.';

/* ─── The shared "reachable mobile" rule (OB-23) ──────────────────
   crm.junk_mobile() and crm.linkable_mobile() are the SQL side of the one
   reachability rule (owner decision 20-Sep-2026, OWNER_DECISIONS batch 12,
   backend/src/services/mobileIdentity.service.js). They live in
   db/migrations/2026_09_26_shared_mobile_rule.sql, which runs immediately
   before this file, because customer-reference-schema.sql needs them and a
   test that applies only that file must be able to apply them alone.

   They are NOT crm.valid_mobile() below, which additionally rejects any
   digit repeated six or more times: that is the Data Fill Rate SCORING
   rule (owner 2026-06-13) and must never be used for linking, because
   9922000000 is a real number somebody answers. */

/* ─── Mobile validity (Data Fill Rate) ─────────────────────────────────
   The SCORING rule (owner 2026-06-13), NOT the reachability rule above:
     - exactly 10 digits after stripping non-digits
     - first digit 6-9
     - no single digit repeated 6+ times total (kills 9999999999,
       9922000000, 9182888888 … junk numbers)
   IMMUTABLE so it can sit inside COUNT(*) FILTER (WHERE ...) efficiently.
   It is deliberately stricter than crm.linkable_mobile() and must never be
   used for linking: 9922000000 is a real number somebody answers. */
CREATE OR REPLACE FUNCTION crm.valid_mobile(p TEXT)
RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $fn$
DECLARE
    m TEXT := regexp_replace(COALESCE(p, ''), '\D', '', 'g');
    d INT;
BEGIN
    IF m !~ '^[6-9][0-9]{9}$' THEN RETURN FALSE; END IF;
    FOR d IN 0..9 LOOP
        IF (length(m) - length(replace(m, d::text, ''))) >= 6 THEN RETURN FALSE; END IF;
    END LOOP;
    RETURN TRUE;
END $fn$;

/* ─── Date corrections (override layer) ────────────────────────────────
   crm.customers.birthday / anniversary come from the SP, and the sync
   UPSERT RE-WRITES them every run (`birthday = COALESCE(EXCLUDED.birthday,
   …)`). So a fix made directly in PG would be wiped on the next sync.
   These *_corrected columns are an OVERRIDE the sync never touches; the
   Celebrations page reads COALESCE(corrected, sp). The original SP value
   stays in birthday/anniversary so the correction can be exported and
   pushed back to JewelDB (the permanent fix at source). */
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS corrected_birthday      DATE;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS corrected_anniversary   DATE;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS dates_corrected_by      INTEGER;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS dates_corrected_by_name TEXT;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS dates_corrected_at      TIMESTAMPTZ;

/* ─── Contact restriction: do not contact (W9-02) ──────────────────────
   Owner decisions, docs/implementation/OWNER_DECISIONS_2026-09-14.md:
     OQ-04  opt-out columns on crm.customers are approved (no separate table).
     OQ-06  do-not-contact is captured in the app. Any staff member may set it,
            for example during a call, and must give a reason. Only
            branch_manager and above may clear it, for their own showrooms.
            Every change is audited, and queues and thank-you generation skip
            a restricted customer and say why.

   Like the *_corrected dates above, these columns are CRM-owned. The source
   sync (crmStorage.service.js COLUMNS and its ON CONFLICT ... DO UPDATE list)
   never names them, so a re-sync leaves them unchanged.
   contactPrivacy.service.js is the only writer. It locks the row, writes the
   change and appends an audit row to crm.customer_activity_events on the
   follow-up where the change was made, all in one transaction.

     contact_restriction   'unknown'         nothing recorded (every row starts here)
                           'allowed'         a restriction was cleared
                           'do_not_call'     no outbound phone calls
                           'do_not_contact'  no outbound contact of any kind
     contact_restriction_reason / _source / _updated_*
                           the latest change: why, where it was made
                           ('call_disposition' | 'follow_up_action'), when and
                           by whom.
   Outbound follow-up calls and scheme calls to 'do_not_call' or
   'do_not_contact' are refused with 409. Inbound calls are still logged, and
   a scheme 'paid_resolved' or 'pending' entry (no contact) is still recorded.

   Adding a column with a constant default rewrites no row. Each CHECK has a
   name, so a later package can widen a list by editing its definition below
   and re-running this file.

   The CHECKs are re-added ONLY when one is missing or its definition differs
   (W10-03, from the W9-02 review). This file runs through migrate.js and
   crmStorage.ensureSchema() on every CRM sync start; an unconditional DROP +
   ADD scanned all of crm.customers under an exclusive lock each time.

   How: each wanted CHECK is written twice below — on a session-local probe
   table with the same column types, and in the static DROP + ADD that
   applies it to crm.customers. pg_get_constraintdef of the probe copy is the
   normalised wanted definition, so the comparison never depends on how a
   server version prints a CHECK. The static ADD is the rule of record: when
   the live constraint is missing or differs from the probe, it is dropped and
   re-added exactly as before, which validates every existing row. Keep the
   two copies identical (backend/test/crmCustomerMis.postgres.test.js checks
   they are); a mismatch can only cost the old re-validation on every run,
   never a wrong rule. */
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS contact_restriction                 TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS contact_restriction_reason          TEXT;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS contact_restriction_source          TEXT;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS contact_restriction_updated_at      TIMESTAMPTZ;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS contact_restriction_updated_by_type TEXT;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS contact_restriction_updated_by_id   INTEGER;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS contact_restriction_updated_by_name TEXT;

/* ─── WhatsApp consent (OB-19, owner decision 20-Sep-2026) ─────────────
   "WhatsApp consent is ASSUMED YES for every customer." There is no recorded
   consent to store, so there is no consent column: the screens state the
   assumption ("Assumed yes"), never a recorded yes. The only thing worth
   storing is the EXCEPTION — a customer who objects — and the owner directed
   that it use the already-approved crm.customers opt-out columns (OQ-04), not
   a new table.

     whatsapp_opt_out        FALSE (the assumption holds) or TRUE (the
                             customer said no to WhatsApp)
     whatsapp_opt_out_reason / _at / _by_*
                             the latest change: why, when and by whom, the
                             same shape as contact_restriction above, so the
                             writer can audit it exactly like do-not-contact.

   Do-not-contact still blocks contact regardless: this flag never re-opens a
   channel, it only closes one. Like the *_corrected dates and the contact
   restriction, these columns are CRM-owned — crmStorage.service.js COLUMNS
   and its ON CONFLICT list never name them, so a re-sync leaves them alone.

   THE WRITER SHIPPED, 21-Sep-2026 (OB-19). These columns are written by
   crmCustomer.changeCustomerWhatsappConsent, through
   contactPrivacy.changeWhatsappConsentTx, behind
   PATCH /api/crm/customers/whatsapp-consent (src/routes/crm.routes.js). Every
   change is audited in the SAME transaction under the entity type
   'customer_whatsapp_consent' - in entityChange.service.js ENTITY_TYPES and in
   the entity_type CHECK of db/migrations/2026_09_20_entity_change_events.sql.
   Only the EXCEPTION is stored: a customer with no row here reads as the
   assumed yes, which the profile labels "Assumed yes" and never as a recorded
   consent. Do not drop these columns. */
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS whatsapp_opt_out              BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS whatsapp_opt_out_reason       TEXT;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS whatsapp_opt_out_at           TIMESTAMPTZ;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS whatsapp_opt_out_by_type      TEXT;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS whatsapp_opt_out_by_id        INTEGER;
ALTER TABLE crm.customers ADD COLUMN IF NOT EXISTS whatsapp_opt_out_by_name      TEXT;
/* customers_contact_restriction_shape: 'unknown' carries no change record.
   Every other state records who changed it, when, where and why. The reason
   is mandatory (OQ-06). NULL-safe on purpose: a CHECK passes when its
   expression is NULL, and length(NULL) or NULL IN (...) is NULL, not FALSE.
   So each required column has an explicit IS NOT NULL, and the whole test is
   wrapped in COALESCE(..., FALSE), so a missing reason or actor type is
   rejected. */
DO $contact_restriction_checks$
BEGIN
    DROP TABLE IF EXISTS pg_temp.crm_contact_restriction_probe;
    CREATE TEMP TABLE pg_temp.crm_contact_restriction_probe (
        contact_restriction                 TEXT,
        contact_restriction_reason          TEXT,
        contact_restriction_source          TEXT,
        contact_restriction_updated_at      TIMESTAMPTZ,
        contact_restriction_updated_by_type TEXT,
        contact_restriction_updated_by_id   INTEGER,
        contact_restriction_updated_by_name TEXT,
        CONSTRAINT customers_contact_restriction_check
            CHECK (contact_restriction IN ('unknown','allowed','do_not_call','do_not_contact')),
        CONSTRAINT customers_contact_restriction_source_check
            CHECK (contact_restriction_source IS NULL
                OR contact_restriction_source IN ('call_disposition','follow_up_action','customer_profile')),
        CONSTRAINT customers_contact_restriction_shape
            CHECK (COALESCE(
                (contact_restriction = 'unknown'
                    AND contact_restriction_reason IS NULL AND contact_restriction_source IS NULL
                    AND contact_restriction_updated_at IS NULL AND contact_restriction_updated_by_type IS NULL
                    AND contact_restriction_updated_by_id IS NULL AND contact_restriction_updated_by_name IS NULL)
                OR (contact_restriction <> 'unknown'
                    AND contact_restriction_reason IS NOT NULL
                    AND length(contact_restriction_reason) BETWEEN 1 AND 2000
                    AND btrim(contact_restriction_reason) <> ''
                    AND contact_restriction_source IS NOT NULL
                    AND contact_restriction_updated_at IS NOT NULL
                    AND contact_restriction_updated_by_type IS NOT NULL
                    AND contact_restriction_updated_by_type IN ('admin','employee')
                    AND contact_restriction_updated_by_id IS NOT NULL),
                FALSE))
    );
    /* TRUE when crm.customers lacks the named CHECK or holds a different one. */
    CREATE OR REPLACE FUNCTION pg_temp.crm_contact_check_differs(check_name TEXT) RETURNS BOOLEAN
    LANGUAGE sql STABLE AS $differs$
        SELECT (SELECT pg_catalog.pg_get_constraintdef(con.oid) FROM pg_catalog.pg_constraint con
                 WHERE con.conrelid = 'crm.customers'::regclass AND con.conname = check_name AND con.contype = 'c')
               IS DISTINCT FROM
               (SELECT pg_catalog.pg_get_constraintdef(con.oid) FROM pg_catalog.pg_constraint con
                 WHERE con.conrelid = 'pg_temp.crm_contact_restriction_probe'::regclass AND con.conname = check_name)
    $differs$;

    IF pg_temp.crm_contact_check_differs('customers_contact_restriction_check') THEN
        ALTER TABLE crm.customers DROP CONSTRAINT IF EXISTS customers_contact_restriction_check;
        ALTER TABLE crm.customers ADD CONSTRAINT customers_contact_restriction_check
            CHECK (contact_restriction IN ('unknown','allowed','do_not_call','do_not_contact'));
    END IF;
    IF pg_temp.crm_contact_check_differs('customers_contact_restriction_source_check') THEN
        ALTER TABLE crm.customers DROP CONSTRAINT IF EXISTS customers_contact_restriction_source_check;
        ALTER TABLE crm.customers ADD CONSTRAINT customers_contact_restriction_source_check
            CHECK (contact_restriction_source IS NULL
                OR contact_restriction_source IN ('call_disposition','follow_up_action','customer_profile'));
    END IF;
    IF pg_temp.crm_contact_check_differs('customers_contact_restriction_shape') THEN
        ALTER TABLE crm.customers DROP CONSTRAINT IF EXISTS customers_contact_restriction_shape;
        ALTER TABLE crm.customers ADD CONSTRAINT customers_contact_restriction_shape
            CHECK (COALESCE(
                (contact_restriction = 'unknown'
                    AND contact_restriction_reason IS NULL AND contact_restriction_source IS NULL
                    AND contact_restriction_updated_at IS NULL AND contact_restriction_updated_by_type IS NULL
                    AND contact_restriction_updated_by_id IS NULL AND contact_restriction_updated_by_name IS NULL)
                OR (contact_restriction <> 'unknown'
                    AND contact_restriction_reason IS NOT NULL
                    AND length(contact_restriction_reason) BETWEEN 1 AND 2000
                    AND btrim(contact_restriction_reason) <> ''
                    AND contact_restriction_source IS NOT NULL
                    AND contact_restriction_updated_at IS NOT NULL
                    AND contact_restriction_updated_by_type IS NOT NULL
                    AND contact_restriction_updated_by_type IN ('admin','employee')
                    AND contact_restriction_updated_by_id IS NOT NULL),
                FALSE));
    END IF;

    DROP FUNCTION pg_temp.crm_contact_check_differs(TEXT);
    DROP TABLE pg_temp.crm_contact_restriction_probe;
END $contact_restriction_checks$;
COMMENT ON COLUMN crm.customers.contact_restriction IS
    'CRM-owned do-not-contact state (W9-02, OQ-04/OQ-06): unknown | allowed | do_not_call | do_not_contact. Never written by the source sync; changes are audited in crm.customer_activity_events.';

/* ═══════════════════════════════════════════════════════════════════════
   Celebrations — birthday / anniversary wishing register.

   ONE row per (branch_id, cust_id, celebration_date) — the actual calendar
   day being celebrated (this year's occurrence). A customer whose birthday
   AND anniversary fall on the SAME day shares ONE row, so CRM makes ONE
   call to wish both. State: call_status, celebrated flag, optional
   celebration photo (BYTEA, served via GET /api/crm/celebrations/photo/:id),
   notes. Names/dates join from crm.customers. Branch- + RSO-scoped.
   ═══════════════════════════════════════════════════════════════════════ */
/* v2 migration: the first cut keyed by (occasion, occasion_year). Re-key to
   (celebration_date) so same-day birthday+anniversary merge into one call.
   Brand-new table → safe to drop the old shape (no real wishing data yet). */
DO $celeb_mig$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'crm' AND table_name = 'celebrations'
                  AND column_name = 'occasion') THEN
        DROP TABLE crm.celebrations;
    END IF;
END $celeb_mig$;

CREATE TABLE IF NOT EXISTS crm.celebrations (
    id                BIGSERIAL    PRIMARY KEY,
    branch_id         INTEGER      NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    cust_id           TEXT         NOT NULL,
    celebration_date  DATE         NOT NULL,                 -- day being celebrated (this year's occurrence)
    call_status       TEXT         NOT NULL DEFAULT 'pending'
                          CHECK (call_status IN ('pending','wished','no_answer','wrong_number','wrong_date','skip')),
    celebrated        BOOLEAN      NOT NULL DEFAULT FALSE,
    photo_data        BYTEA,                                 -- celebration pic (optimized WebP); NULL = none
    photo_mime        TEXT,
    photo_size_bytes  INTEGER,
    photo_uploaded_at TIMESTAMPTZ,
    notes             TEXT,
    wished_by         INTEGER,                               -- soft FK identity.admins / hr.employees
    wished_by_name    TEXT,
    wished_at         TIMESTAMPTZ,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (branch_id, cust_id, celebration_date)
);
CREATE INDEX IF NOT EXISTS idx_crm_celeb_lookup
    ON crm.celebrations (branch_id, cust_id, celebration_date);
CREATE INDEX IF NOT EXISTS idx_crm_celeb_status
    ON crm.celebrations (celebration_date, call_status);

-- Explicit manager invitations use the same per-customer/day wish state.
ALTER TABLE crm.celebrations ADD COLUMN IF NOT EXISTS manager_events JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(manager_events) = 'array');
CREATE INDEX IF NOT EXISTS idx_celebrations_manager_events ON crm.celebrations (branch_id, celebration_date)
    WHERE manager_events <> '[]'::jsonb;

/* Keep the call_status CHECK in sync when statuses are added (e.g.
   'wrong_date' — flag a wrong DOB/DOA discovered on the call). Drop+re-add
   is the idempotent way to evolve a CHECK on an already-created table. */
ALTER TABLE crm.celebrations DROP CONSTRAINT IF EXISTS celebrations_call_status_check;
ALTER TABLE crm.celebrations ADD  CONSTRAINT celebrations_call_status_check
    CHECK (call_status IN ('pending','wished','no_answer','wrong_number','wrong_date','skip'));

COMMENT ON TABLE crm.celebrations IS
    'Birthday/anniversary wishing state per (customer, celebration day). celebration_date is the observed occurrence (crm.occurrence_on) inside the window it was listed in. Same-day birthday+anniversary share one row (one call). call status, celebrated flag, optional photo (BYTEA). Names/dates join from crm.customers.';

/* ─── Occasion occurrences (birthday, anniversary) ─────────────────────────
   crm.occurrence_on(occasion, year) is the calendar day an occasion is
   observed in that year: the same month and day, except that a 29-February
   occasion is observed on 28 February in a non-leap year (owner decision
   OQ-14, docs/implementation/OWNER_DECISIONS_2026-09-14.md).
   crm.next_occurrence(occasion, as_of) is the first observed day on or after
   as_of. Both are functions only (no table), IMMUTABLE (no clock: callers pass
   the IST business date) and return NULL when either argument is NULL.

   Window queries join a day series on occurrence_on(occasion, year(day)) = day
   instead of matching 'MM-DD' text. Text matching dropped 29 February in three
   years of four, and make_date(<window end year>, month, day) keyed a 28-Dec
   birthday in a 2026-12-25..2027-01-05 window to 2027-12-28 and raised
   'date field value out of range' for 29 February when the window ended in a
   non-leap year. LANGUAGE sql without STRICT keeps the body inlinable. */
CREATE OR REPLACE FUNCTION crm.occurrence_on(occasion_date DATE, occasion_year INTEGER)
RETURNS DATE
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $occurrence_on$
    SELECT CASE
        WHEN EXTRACT(MONTH FROM occasion_date) = 2 AND EXTRACT(DAY FROM occasion_date) = 29
         AND NOT (occasion_year % 4 = 0 AND (occasion_year % 100 <> 0 OR occasion_year % 400 = 0))
        THEN make_date(occasion_year, 2, 28)
        ELSE make_date(occasion_year, EXTRACT(MONTH FROM occasion_date)::int, EXTRACT(DAY FROM occasion_date)::int)
    END
$occurrence_on$;

CREATE OR REPLACE FUNCTION crm.next_occurrence(occasion_date DATE, as_of DATE)
RETURNS DATE
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $next_occurrence$
    SELECT CASE
        WHEN crm.occurrence_on(occasion_date, EXTRACT(YEAR FROM as_of)::int) >= as_of
        THEN crm.occurrence_on(occasion_date, EXTRACT(YEAR FROM as_of)::int)
        ELSE crm.occurrence_on(occasion_date, EXTRACT(YEAR FROM as_of)::int + 1)
    END
$next_occurrence$;

COMMENT ON FUNCTION crm.occurrence_on(DATE, INTEGER) IS
    'Day an occasion is observed in a year; 29 Feb is observed on 28 Feb in non-leap years (OQ-14). NULL in, NULL out.';
COMMENT ON FUNCTION crm.next_occurrence(DATE, DATE) IS
    'First observed occurrence of an occasion on or after as_of (pass the IST business date). NULL in, NULL out.';

/* ═══ Monthly active-scheme calling register ══════════════════════════════════
   Tasks snapshot the live Active+OPEN scheme facts for one calendar month.
   Metrics may refresh during the current month, while past months remain
   immutable.  Call attempts are append-only: status/remark history is never
   overwritten, and the latest event is the task's visible state. */
CREATE TABLE IF NOT EXISTS crm.scheme_call_tasks (
    id                   BIGSERIAL    PRIMARY KEY,
    cycle_month          DATE         NOT NULL CHECK (cycle_month = date_trunc('month', cycle_month)::date),
    /* Logical reference to kitty.scheme_customer_accounts.  Deliberately no
       FK: crm-schema.sql precedes kitty-schema.sql in the fresh-install
       migration order, and the retained source lifecycle key is immutable. */
    scheme_account_key   TEXT         NOT NULL,
    branch_id            INTEGER      NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    customer_id          TEXT         NOT NULL,
    customer_name        TEXT,
    mobile_number        TEXT,
    scheme_group_id      TEXT         NOT NULL,
    scheme_account_no    TEXT         NOT NULL,
    scheme_type          TEXT,
    scheme_amount        NUMERIC(18,2),
    enrollment_date      DATE,
    maturity_date        DATE,
    rso_name             TEXT,
    rso_emp_code         INTEGER,
    installment_amount   NUMERIC(18,2),
    total_installments   INTEGER,
    paid_installments    INTEGER,
    maturity_amount      NUMERIC(18,2),
    last_payment_date    DATE,
    draw_no              INTEGER,
    draw_date            DATE,
    pending_installments INTEGER      CHECK (pending_installments >= 0),
    source_active        BOOLEAN      NOT NULL DEFAULT TRUE,
    source_synced_at     TIMESTAMPTZ,
    created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    UNIQUE (cycle_month, scheme_account_key)
);
CREATE INDEX IF NOT EXISTS idx_crm_scheme_tasks_scope
    ON crm.scheme_call_tasks (cycle_month, branch_id, rso_emp_code);
CREATE INDEX IF NOT EXISTS idx_crm_scheme_tasks_due
    ON crm.scheme_call_tasks (cycle_month, draw_date, pending_installments);
CREATE INDEX IF NOT EXISTS idx_crm_scheme_tasks_customer
    ON crm.scheme_call_tasks (branch_id, customer_id, cycle_month DESC);

CREATE TABLE IF NOT EXISTS crm.scheme_call_events (
    id              BIGSERIAL    PRIMARY KEY,
    task_id         BIGINT       NOT NULL REFERENCES crm.scheme_call_tasks(id) ON DELETE RESTRICT,
    call_status     TEXT         NOT NULL
                                CHECK (call_status IN ('pending','payment_promised','paid_resolved','follow_up','no_answer','busy','wrong_number','refused')),
    remark          TEXT,
    follow_up_date  DATE,
    actor_id        INTEGER,
    actor_name      TEXT,
    actor_role      TEXT,
    actor_emp_code  INTEGER,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_crm_scheme_events_latest
    ON crm.scheme_call_events (task_id, created_at DESC, id DESC);

COMMENT ON TABLE crm.scheme_call_events IS
    'Append-only monthly scheme-calling attempts. Latest event is current state; earlier statuses and remarks remain auditable.';
