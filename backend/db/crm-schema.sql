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

/* ─── Mobile validity (Data Fill Rate) ─────────────────────────────────
   A "valid" Indian mobile (same rule as customer_reference.ingest_referral):
     - exactly 10 digits after stripping non-digits
     - first digit 6-9
     - no single digit repeated 6+ times total (kills 9999999999,
       9922000000, 9182888888 … junk numbers)
   IMMUTABLE so it can sit inside COUNT(*) FILTER (WHERE …) efficiently. */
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

/* Keep the call_status CHECK in sync when statuses are added (e.g.
   'wrong_date' — flag a wrong DOB/DOA discovered on the call). Drop+re-add
   is the idempotent way to evolve a CHECK on an already-created table. */
ALTER TABLE crm.celebrations DROP CONSTRAINT IF EXISTS celebrations_call_status_check;
ALTER TABLE crm.celebrations ADD  CONSTRAINT celebrations_call_status_check
    CHECK (call_status IN ('pending','wished','no_answer','wrong_number','wrong_date','skip'));

COMMENT ON TABLE crm.celebrations IS
    'Birthday/anniversary wishing state per (customer, celebration day). Same-day birthday+anniversary share one row (one call). call status, celebrated flag, optional photo (BYTEA). Names/dates join from crm.customers.';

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
