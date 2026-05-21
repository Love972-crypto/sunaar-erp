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
   = branch_code || '-' || customer_id
   (user requirement: "showroom code & customer id mila k unique id banegi")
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
    customer_branch_key TEXT
        GENERATED ALWAYS AS (code || '-' || COALESCE(customer_id, '')) STORED,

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
