/* ───────────────────────────────────────────────────────────────────────
   Payments schema — collection records per invoice, grouped by payment
   mode (APP / CASH / CC / CHEQUE / CN / CREDIT / NEFT / UPI / ADV / BOK /
   COA / GEP / GRN / IBT / SEP / SLS).

   Data source:  MSSQL SP `sp_PaymentWiseCollection(@FromDate, @ToDate)`
   (same SP currently used by the Reports → "Payment-Wise Collection"
   tab — reused here so backend doesn't fork.)

   Architecture (mirrors sales schema design):
     - Schema  `payments`
     - Table   `payments.collections` partitioned BY RANGE (invoice_date)
     - Monthly partitions:  payments.collections_YYYY_MM
       (auto-created on demand by paymentsStorage service)
     - Backfill:  2022-01 → current month (one-time)
     - Rolling:  current month re-synced daily (DELETE + INSERT);
                 intraday refresh every 10 min for today's date

   Primary key (invoice_date, code, doc_id) — partition key included.
   doc_id is the SP-provided unique invoice/voucher identifier.

   Unique business key (derived):  `customer_branch_key`
   = _branch_id || '/' || customer_id
   (RENAME-STABLE — uses the numeric branch_id, not the raw SP code, so
    a showroom code rename in `core.branches` doesn't break the key.
    The display label is computed in `payments.v_collections` from the
    CURRENT `core.branches.code` — see payments-views.sql.)
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS payments;

CREATE TABLE IF NOT EXISTS payments.collections (
    invoice_date  DATE         NOT NULL,
    synced_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),

    -- Identifiers
    code          TEXT         NOT NULL,        -- branch / showroom code
    invoice_no    TEXT,                          -- bill number
    doc_id        TEXT         NOT NULL,         -- unique voucher/doc id
    rownumber     INTEGER,                       -- SP row index (audit only)

    -- Customer
    customer_id   TEXT,                          -- raw customer id (string in SP)
    cut_name      TEXT,                          -- customer/cut name
    -- Stable customer key — uses numeric _branch_id, survives showroom code renames.
    -- NULL when _branch_id couldn't be resolved (unhealthy row).
    customer_branch_key TEXT
        GENERATED ALWAYS AS (_branch_id::text || '/' || COALESCE(customer_id, '')) STORED,

    -- RSO
    rso_name      TEXT,

    -- Invoice amount
    invoice_amt   NUMERIC(14,2),

    -- Payment modes (one column each, value is amount via that mode)
    app           NUMERIC(14,2),
    cash          NUMERIC(14,2),
    cc            NUMERIC(14,2),
    cheque        NUMERIC(14,2),
    cn            NUMERIC(14,2),
    credit        NUMERIC(14,2),
    neft          NUMERIC(14,2),
    upi           NUMERIC(14,2),
    adv           NUMERIC(14,2),
    bok           NUMERIC(14,2),
    coa           NUMERIC(14,2),
    gep           NUMERIC(14,2),
    grn           NUMERIC(14,2),
    ibt           NUMERIC(14,2),
    sep           NUMERIC(14,2),
    sls           NUMERIC(14,2),

    -- Resolved helpers
    _branch_id    INTEGER REFERENCES core.branches(id) ON DELETE SET NULL,

    -- Raw SP row (debug / future-proofing for new payment modes)
    raw_row       JSONB,

    PRIMARY KEY (invoice_date, code, doc_id)
) PARTITION BY RANGE (invoice_date);

-- Helpful indexes for common queries
CREATE INDEX IF NOT EXISTS idx_payments_collections_branch
    ON payments.collections (_branch_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_payments_collections_customer
    ON payments.collections (customer_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_payments_collections_invoice
    ON payments.collections (invoice_no);
CREATE INDEX IF NOT EXISTS idx_payments_collections_synced
    ON payments.collections (synced_at);

/* ─── system_flags (must exist before the migrations below) ─────────── */
CREATE TABLE IF NOT EXISTS payments.system_flags (
    flag       TEXT        PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note       TEXT
);

/* ─── One-shot migration: rename-stable customer_branch_key ────────────
   Old expression: code || '-' || customer_id   (raw SP code, fragile)
   New expression: _branch_id::text || '/' || customer_id  (rename-safe)

   PG rebuilds the STORED column for all existing rows automatically when
   DROP COLUMN + ADD COLUMN runs (cascades through every partition). Heavy
   one-time table rewrite — minutes on a multi-million-row table. After
   this, every row carries the stable key. The matching index gets dropped
   too; recreated below.
   ─────────────────────────────────────────────────────────────────── */
DO $cbk_v2$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM payments.system_flags WHERE flag = 'customer_branch_key_v2_branch_id') THEN
        ALTER TABLE payments.collections DROP COLUMN IF EXISTS customer_branch_key;
        ALTER TABLE payments.collections
            ADD COLUMN customer_branch_key TEXT
            GENERATED ALWAYS AS (_branch_id::text || '/' || COALESCE(customer_id, '')) STORED;
        INSERT INTO payments.system_flags (flag, note)
        VALUES ('customer_branch_key_v2_branch_id',
                'customer_branch_key now uses _branch_id (rename-stable) instead of raw SP code.');
        RAISE NOTICE 'Migrated payments.collections.customer_branch_key to _branch_id-based key.';
    END IF;
END
$cbk_v2$;
CREATE INDEX IF NOT EXISTS idx_payments_collections_cbk
    ON payments.collections (customer_branch_key);

/* Audit / sync history — mirrors sales.sync_log shape. */
CREATE TABLE IF NOT EXISTS payments.sync_log (
    id            SERIAL PRIMARY KEY,
    month_key     TEXT,                         -- YYYY-MM (NULL when a single-day sync)
    day_key       DATE,                         -- specific date when sync_kind = 'day'
    sync_kind     TEXT NOT NULL,                -- 'day' | 'month' | 'backfill'
    source        TEXT NOT NULL DEFAULT 'sp_PaymentWiseCollection',
    sp_rows       INTEGER,
    inserted      INTEGER,
    deleted       INTEGER,
    status        TEXT NOT NULL DEFAULT 'ok',   -- 'ok' | 'error'
    error         TEXT,
    started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_payments_sync_log_kind_started
    ON payments.sync_log (sync_kind, started_at DESC);

/* ───────────────────────────────────────────────────────────────────────
   Per (date, branch) presence tracker — used by the auto-heal cron to
   detect cells where MSSQL returned no rows for a branch (server down /
   data not pushed). Mirrors sales.branch_day_sync exactly.
   ─────────────────────────────────────────────────────────────────── */
CREATE TABLE IF NOT EXISTS payments.branch_day_sync (
    invoice_date    DATE        NOT NULL,
    branch_code     TEXT        NOT NULL,
    bills_count     INTEGER     NOT NULL DEFAULT 0,
    value_total     NUMERIC(18,2) NOT NULL DEFAULT 0,
    last_sync_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_source     TEXT,
    PRIMARY KEY (invoice_date, branch_code)
);

CREATE INDEX IF NOT EXISTS idx_payments_bds_date
    ON payments.branch_day_sync (invoice_date);
CREATE INDEX IF NOT EXISTS idx_payments_bds_branch
    ON payments.branch_day_sync (branch_code, invoice_date DESC);

/* ───────────────────────────────────────────────────────────────────────
   Auto-heal queue — when a (date, branch) cell looks empty even though
   peer branches have data on that date, push it here with exponential
   backoff. The heal cron picks pending rows and calls syncDate().
   Mirrors sales.branch_heal_queue.
   ─────────────────────────────────────────────────────────────────── */
CREATE TABLE IF NOT EXISTS payments.branch_heal_queue (
    invoice_date       DATE        NOT NULL,
    branch_code        TEXT        NOT NULL,
    status             TEXT        NOT NULL DEFAULT 'pending'
                                   CHECK (status IN ('pending', 'healed', 'stuck')),
    attempt_count      INTEGER     NOT NULL DEFAULT 0,
    first_detected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at    TIMESTAMPTZ,
    next_attempt_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    healed_at          TIMESTAMPTZ,
    healed_value       NUMERIC(18,2),
    last_error         TEXT,
    PRIMARY KEY (invoice_date, branch_code)
);

CREATE INDEX IF NOT EXISTS idx_payments_heal_status_next
    ON payments.branch_heal_queue (status, next_attempt_at);

/* ───────────────────────────────────────────────────────────────────────
   RSO change audit + reviews — mirrors sales.rso_changes / rso_change_reviews.
   Captures every voucher whose rso_name flipped between syncs. Used by
   CEO to spot mid-period reassignments and credit-grab manipulation.
   Auto-populated by paymentsStorage replaceDay/replaceMonth/storeReportRows.
   ─────────────────────────────────────────────────────────────────── */
CREATE TABLE IF NOT EXISTS payments.rso_changes (
    id            BIGSERIAL    PRIMARY KEY,
    invoice_date  DATE         NOT NULL,
    code          TEXT         NOT NULL,        -- branch code as SP returned at detection
    _branch_id    INTEGER,                       -- resolved branch_id (audit)
    invoice_no    TEXT,
    doc_id        TEXT         NOT NULL,
    old_rso       TEXT,
    new_rso       TEXT,
    old_emp_code  INTEGER,
    new_emp_code  INTEGER,
    detected_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pay_rso_changes_inv     ON payments.rso_changes (invoice_no);
CREATE INDEX IF NOT EXISTS idx_pay_rso_changes_doc     ON payments.rso_changes (doc_id);
CREATE INDEX IF NOT EXISTS idx_pay_rso_changes_branch  ON payments.rso_changes (_branch_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_pay_rso_changes_new     ON payments.rso_changes (new_rso);
CREATE INDEX IF NOT EXISTS idx_pay_rso_changes_old     ON payments.rso_changes (old_rso);
CREATE INDEX IF NOT EXISTS idx_pay_rso_changes_new_emp ON payments.rso_changes (new_emp_code);
CREATE INDEX IF NOT EXISTS idx_pay_rso_changes_detect  ON payments.rso_changes (detected_at DESC);

CREATE TABLE IF NOT EXISTS payments.rso_change_reviews (
    id            BIGSERIAL    PRIMARY KEY,
    invoice_date  DATE         NOT NULL,
    code          TEXT         NOT NULL,
    invoice_no    TEXT,
    doc_id        TEXT         NOT NULL,
    reviewed_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    reviewed_by   INTEGER,                            -- soft FK to identity.admins / hr.employees
    reviewer_name TEXT,
    note          TEXT,
    UNIQUE (invoice_date, code, doc_id)
);
CREATE INDEX IF NOT EXISTS idx_pay_rso_reviews_inv      ON payments.rso_change_reviews (invoice_no);
CREATE INDEX IF NOT EXISTS idx_pay_rso_reviews_reviewed ON payments.rso_change_reviews (reviewed_at DESC);
