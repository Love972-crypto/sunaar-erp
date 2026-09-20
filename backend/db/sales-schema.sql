/* ───────────────────────────────────────────────────────────────────────
   Sales schema — historical + rolling-current-month sales transactions.
   Data source: MSSQL SP_GetTagWiseSaleDetailsHo (one row per tag line item).

   Architecture:
     - Schema `sales`
     - Table `sales.transactions` PARTITIONED BY RANGE (sale_date)
     - Per-month partitions: sales.transactions_YYYY_MM
       (auto-created on demand by salesStorage service)
     - Backfill: Jan-2022 → Apr-2026 (locked, read-only after fill)
     - Rolling: Current month re-synced daily (DELETE + INSERT)

   Primary key (sale_date, code, invno, tagid, qty) — partition key
   included; qty (1 = sale, -1 = return) distinguishes same-day sale
   and return rows that share the same (invno, tagid).  Without qty in
   the PK, ON CONFLICT DO NOTHING silently dropped return rows whose
   GRN date equalled the original sale date, under-counting returns.
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS sales;

CREATE TABLE IF NOT EXISTS sales.transactions (
    sale_date    DATE        NOT NULL,
    synced_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    -- Identifiers
    code         TEXT        NOT NULL,    -- branch code
    ordertype    TEXT,
    invno        TEXT        NOT NULL,    -- bill number
    invdate      TEXT,                    -- raw "14/May/2026" string from SP
    tagid        TEXT        NOT NULL,    -- unique product line item
    tagno        TEXT,

    -- Categories
    mastercat    TEXT,
    productcat   TEXT,
    cat          TEXT,

    -- Weights / qty
    gw           NUMERIC(14,3),
    nw           NUMERIC(14,3),
    qty          INTEGER NOT NULL DEFAULT 0,    -- 1 = sale, -1 = return (part of PK)

    -- Material + rates
    rawmaterial  TEXT,
    goldrate     NUMERIC(14,2),
    bodgoldrate  NUMERIC(14,2),
    invgoldprice NUMERIC(14,2),

    -- Diamond
    dmdwt        NUMERIC(14,3),
    dmdprice     NUMERIC(14,2),
    dmdcolor     TEXT,
    dmdclarity   TEXT,

    -- Colored stone
    cswt         NUMERIC(14,3),
    csprice      NUMERIC(14,2),

    -- Kundan
    kundwt       NUMERIC(14,3),
    kundprice    NUMERIC(14,2),

    -- Solitaire
    solwt        NUMERIC(14,3),
    solprice     NUMERIC(14,2),
    solcolor     TEXT,
    solclarity   TEXT,

    -- Making
    mkgcharcode  TEXT,
    makingper    NUMERIC(10,2),
    making       NUMERIC(14,2),
    netmaking    NUMERIC(14,2),

    -- Discounts
    discpercent     NUMERIC(10,2),
    itemleveldisc   NUMERIC(14,2),
    billleveldisc   NUMERIC(14,2),
    slsdisc         NUMERIC(14,2),
    loyaltydisc     NUMERIC(14,2),
    drawdisc        NUMERIC(14,2),
    discvoucher     NUMERIC(14,2),
    totaldiscount   NUMERIC(14,2),

    -- Tax + final price
    taxamount                   NUMERIC(14,2),
    mrpwithouttax               NUMERIC(14,2),
    mrpwithtax                  NUMERIC(14,2),
    finalsalepricewithouttax    NUMERIC(14,2),
    finalsalepricewithtax       NUMERIC(14,2),
    farnciessalevaluewithouttax NUMERIC(14,2),
    farnciessalevaluewithtax    NUMERIC(14,2),

    -- People
    vendortagno  TEXT,
    rsoname      TEXT,
    vendorname   TEXT,

    -- Misc
    age          INTEGER,
    sourcename   TEXT,
    age_in_ho    INTEGER,
    mfgrate      NUMERIC(10,2),
    stock_value  NUMERIC(14,2),
    size         TEXT,
    design       TEXT,
    mfg_type     TEXT,
    gender       TEXT,
    margin       NUMERIC(10,2),
    grndate      TEXT,
    pswt1        NUMERIC(14,3),

    /* ─── Resolved helpers (computed at insert/backfill) ─────────── */
    _main_category TEXT,         -- normalised slug: gold-plain | diamond-jewellery | pjws | others
    _branch_id     INTEGER,      -- FK-ish to core.branches.id (loosely joined; no constraint to allow stale codes)

    PRIMARY KEY (sale_date, code, invno, tagid, qty)
) PARTITION BY RANGE (sale_date);

/* If table existed before this migration, add helper columns now. */
ALTER TABLE sales.transactions
    ADD COLUMN IF NOT EXISTS _main_category TEXT,
    ADD COLUMN IF NOT EXISTS _branch_id     INTEGER;

/* ─── Migrate PK to include qty ────────────────────────────────────────
   Older deployments had PK (sale_date, code, invno, tagid).  Same-day
   sale + return rows shared identical natural keys and ON CONFLICT
   silently dropped the return row, under-counting returns.  Expand
   the PK to include qty so qty=1 (sale) and qty=-1 (return) survive
   side-by-side. */
DO $migrate_pk$
DECLARE
    has_qty_in_pk BOOLEAN;
BEGIN
    SELECT EXISTS (
        SELECT 1
          FROM pg_constraint c
          JOIN pg_attribute a
            ON a.attrelid = c.conrelid
           AND a.attnum   = ANY(c.conkey)
         WHERE c.contype = 'p'
           AND c.conrelid = 'sales.transactions'::regclass
           AND a.attname  = 'qty'
    ) INTO has_qty_in_pk;

    IF NOT has_qty_in_pk THEN
        UPDATE sales.transactions SET qty = 0 WHERE qty IS NULL;
        ALTER TABLE sales.transactions ALTER COLUMN qty SET NOT NULL;
        ALTER TABLE sales.transactions ALTER COLUMN qty SET DEFAULT 0;
        ALTER TABLE sales.transactions DROP CONSTRAINT IF EXISTS transactions_pkey;
        ALTER TABLE sales.transactions
            ADD PRIMARY KEY (sale_date, code, invno, tagid, qty);
    END IF;
END
$migrate_pk$;

/* Helpful indexes on the parent table (PG will create on each partition). */
CREATE INDEX IF NOT EXISTS idx_sales_branch    ON sales.transactions (code);
CREATE INDEX IF NOT EXISTS idx_sales_rso       ON sales.transactions (rsoname);
CREATE INDEX IF NOT EXISTS idx_sales_invno     ON sales.transactions (invno);
CREATE INDEX IF NOT EXISTS idx_sales_master    ON sales.transactions (mastercat);
CREATE INDEX IF NOT EXISTS idx_sales_main_cat  ON sales.transactions (_main_category);
CREATE INDEX IF NOT EXISTS idx_sales_branch_id ON sales.transactions (_branch_id);

/* Backfill / sync progress tracker — one row per month worked. */
CREATE TABLE IF NOT EXISTS sales.sync_log (
    id            BIGSERIAL PRIMARY KEY,
    month_key     TEXT      NOT NULL,           -- 'YYYY-MM'
    target_date   DATE,                         -- one-day refresh target when sync_kind='day'
    sync_kind     TEXT,                         -- 'day' | 'month'
    started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ,
    source        TEXT,                         -- 'backfill' | 'daily-cron' | 'manual'
    sp_rows       INTEGER,                      -- rows from SP
    inserted      INTEGER,                      -- rows INSERTed into PG
    deleted       INTEGER,                      -- rows DELETEd before INSERT
    status        TEXT,                         -- 'running' | 'success' | 'failed'
    error         TEXT
);
ALTER TABLE sales.sync_log
    ADD COLUMN IF NOT EXISTS target_date DATE,
    ADD COLUMN IF NOT EXISTS sync_kind   TEXT;
CREATE INDEX IF NOT EXISTS idx_sales_sync_log_month ON sales.sync_log (month_key);
CREATE INDEX IF NOT EXISTS idx_sales_sync_log_target ON sales.sync_log (target_date, status, started_at DESC);

COMMENT ON SCHEMA sales IS 'Sales transactions partitioned by month (sale_date)';
COMMENT ON TABLE  sales.transactions IS 'Per-line-item sales from SP_GetTagWiseSaleDetailsHo. Monthly partitions auto-created.';
COMMENT ON TABLE  sales.sync_log IS 'Audit log of each month backfill / daily sync.';

/* ─── Per-branch per-day completeness tracker ──────────────────────────
   One row per (sale_date, branch_code).  Refreshed atomically inside
   replaceDay() / replaceMonth() — after the main transactions DELETE +
   INSERT but before COMMIT — so the snapshot always matches what the
   transactions table actually holds for that date.

   Used by:
     - Sync Health UI: "which (date × branch) cells are missing?"
     - Auto-heal cron: detect cells where other branches have data but
       this one is empty AND this branch is normally active → queue for
       re-fetch from MSSQL.

   Absence of a row means "no transactions present for this branch on
   this date" — could be a real zero-sales day, OR a missed sync.  The
   detection logic distinguishes by cross-branch + trailing-history
   comparison, not by this table alone. */
CREATE TABLE IF NOT EXISTS sales.branch_day_sync (
    sale_date     DATE        NOT NULL,
    branch_code   TEXT        NOT NULL,
    bills_count   INTEGER     NOT NULL DEFAULT 0,
    pieces_count  INTEGER     NOT NULL DEFAULT 0,
    value_total   NUMERIC(18, 2) NOT NULL DEFAULT 0,
    last_sync_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_source   TEXT,
    PRIMARY KEY (sale_date, branch_code)
);
CREATE INDEX IF NOT EXISTS idx_branch_day_sync_date ON sales.branch_day_sync (sale_date);
CREATE INDEX IF NOT EXISTS idx_branch_day_sync_branch ON sales.branch_day_sync (branch_code);
COMMENT ON TABLE sales.branch_day_sync IS
    'Per (sale_date, branch_code) completeness snapshot. Refreshed atomically by replaceDay/replaceMonth. Read by Sync Health UI and auto-heal cron.';

/* ─── Auto-heal queue for missing per-branch per-day cells ─────────────
   Detection cron writes one row per (sale_date, branch_code) cell that
   looks missing.  Heal cron picks due rows, calls syncDate(sale_date)
   to re-fetch from MSSQL, then re-checks branch_day_sync to confirm.

   status:
     pending — awaiting next attempt (next_attempt_at <= NOW())
     healed  — re-sync brought value > 0 for this cell
     stuck   — exhausted attempt_count cap (HO probably never had it)

   Backoff ladder: 10m → 30m → 1h → 2h → 6h → 12h → 24h → stuck. */
CREATE TABLE IF NOT EXISTS sales.branch_heal_queue (
    sale_date          DATE        NOT NULL,
    branch_code        TEXT        NOT NULL,
    first_detected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at    TIMESTAMPTZ,
    next_attempt_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempt_count      INTEGER     NOT NULL DEFAULT 0,
    status             TEXT        NOT NULL DEFAULT 'pending',
    last_error         TEXT,
    healed_at          TIMESTAMPTZ,
    healed_value       NUMERIC(18, 2),
    PRIMARY KEY (sale_date, branch_code)
);
CREATE INDEX IF NOT EXISTS idx_heal_queue_due
    ON sales.branch_heal_queue (next_attempt_at)
    WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_heal_queue_status
    ON sales.branch_heal_queue (status, first_detected_at DESC);
COMMENT ON TABLE sales.branch_heal_queue IS
    'Auto-heal queue. Populated by detection cron, drained by heal cron. Exponential backoff per cell; 7+ attempts → stuck.';

/* ─── RSO change audit ─────────────────────────────────────────────────
   New events capture the full source row key and before/after evidence.
   Old events lack source code and quantity and remain legacy_unresolved;
   current transaction rows cannot safely restore their historical identity. */
CREATE TABLE IF NOT EXISTS sales.rso_changes (
    id           BIGSERIAL    PRIMARY KEY,
    sale_date    DATE         NOT NULL,
    invno        TEXT         NOT NULL,
    tagid        TEXT         NOT NULL,
    old_rso      TEXT,
    new_rso      TEXT,
    source_code  TEXT,
    source_qty   INTEGER,
    source_row_id TEXT,
    branch_id    INTEGER,
    previous_branch_id INTEGER,
    unique_bill_id TEXT,
    sync_log_id  BIGINT,
    identity_state TEXT NOT NULL DEFAULT 'legacy_unresolved',
    before_snapshot JSONB,
    after_snapshot JSONB,
    detected_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_rso_changes_sale   ON sales.rso_changes (sale_date);
CREATE INDEX IF NOT EXISTS idx_rso_changes_invno  ON sales.rso_changes (invno);
CREATE INDEX IF NOT EXISTS idx_rso_changes_new    ON sales.rso_changes (new_rso);
CREATE INDEX IF NOT EXISTS idx_rso_changes_old    ON sales.rso_changes (old_rso);
CREATE INDEX IF NOT EXISTS idx_rso_changes_detect ON sales.rso_changes (detected_at);

COMMENT ON TABLE sales.rso_changes IS
    'Append-only RSO field changes from day/month replacement. New events use full source identity; historical unidentified events remain unresolved.';

/* Append-only review history. Legacy tuple notes cannot identify a source
   row and never cover a new verified change. See coordinated migration. */
CREATE TABLE IF NOT EXISTS sales.rso_change_reviews (
    id            BIGSERIAL    PRIMARY KEY,
    sale_date     DATE         NOT NULL,
    invno         TEXT         NOT NULL,
    tagid         TEXT         NOT NULL,
    reviewed_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    reviewed_by   INTEGER,                    -- users.id (soft FK)
    reviewer_name TEXT,                       -- denormalised for display
    note          TEXT,
    source_row_id TEXT,
    through_change_id BIGINT,
    action        TEXT NOT NULL DEFAULT 'legacy_review',
    referenced_review_id BIGINT
);
CREATE INDEX IF NOT EXISTS idx_rso_change_reviews_sale ON sales.rso_change_reviews (sale_date);
COMMENT ON TABLE sales.rso_change_reviews IS
    'Append-only source-anchored review/revoke events; legacy notes retain unresolved identity.';

/* ─── What Is Sold: next-day replenishment action history ────────────
   The source sales table is refreshed with DELETE + INSERT, therefore
   this workflow deliberately keeps a soft source key and an immutable
   snapshot instead of a foreign key to sales.transactions.

   Each transition is appended. Exactly one row per source occurrence is
   marked current; changing status first retires that row and then inserts
   the next version in the same transaction. */
CREATE TABLE IF NOT EXISTS sales.replenishment_action_log (
    id                    BIGSERIAL    PRIMARY KEY,
    batch_id              UUID         NOT NULL,

    source_sale_date      DATE         NOT NULL,
    source_branch_id      INTEGER,
    source_branch_code    TEXT         NOT NULL,
    source_invoice_no     TEXT         NOT NULL,
    source_tag_id         TEXT         NOT NULL,
    normalized_tag_id     TEXT         NOT NULL,

    category              TEXT         NOT NULL
                                      CHECK (category IN ('diamond-jewellery', 'pjws')),
    product_name          TEXT,
    showroom_name         TEXT,
    vendor_name           TEXT,
    vendor_tag_id         TEXT,
    gross_weight          NUMERIC(14,3),
    net_weight            NUMERIC(14,3),
    diamond_carat         NUMERIC(14,3),
    age                   INTEGER,
    age_in_ho             INTEGER,

    action_status         TEXT         NOT NULL
                                      CHECK (action_status IN ('pending', 'ordered', 'skipped')),
    order_reference       TEXT,
    skip_reason           TEXT,
    note                  TEXT,

    -- Portal order linkage is a soft snapshot.  The vendor/order schemas are
    -- deployed independently, so this audit table intentionally has no hard
    -- cross-schema foreign keys.
    portal_vendor_id      INTEGER,
    portal_vendor_name    TEXT,
    vendor_order_id       INTEGER,
    vendor_order_no       TEXT,
    portal_sent_at        TIMESTAMPTZ,
    vendor_instructions   TEXT,

    actor_account_type    TEXT,
    actor_id              TEXT,
    actor_name            TEXT,
    actor_role            TEXT         NOT NULL,
    acted_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    is_current            BOOLEAN      NOT NULL DEFAULT TRUE,

    CHECK (
        action_status <> 'skipped'
        OR NULLIF(BTRIM(skip_reason), '') IS NOT NULL
    )
);

/* Existing installations already have the replenishment table.  Keep every
   addition idempotent because sales-schema.sql runs once per backend boot. */
ALTER TABLE sales.replenishment_action_log
    ADD COLUMN IF NOT EXISTS source_branch_id   INTEGER,
    ADD COLUMN IF NOT EXISTS product_name       TEXT,
    ADD COLUMN IF NOT EXISTS portal_vendor_id   INTEGER,
    ADD COLUMN IF NOT EXISTS portal_vendor_name TEXT,
    ADD COLUMN IF NOT EXISTS vendor_order_id    INTEGER,
    ADD COLUMN IF NOT EXISTS vendor_order_no    TEXT,
    ADD COLUMN IF NOT EXISTS portal_sent_at     TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS vendor_instructions TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_replenishment_action_current_key
    ON sales.replenishment_action_log
       (source_sale_date, source_branch_code, source_invoice_no, normalized_tag_id)
    WHERE is_current;
CREATE INDEX IF NOT EXISTS idx_replenishment_action_current_status
    ON sales.replenishment_action_log (action_status, source_sale_date DESC)
    WHERE is_current;
CREATE INDEX IF NOT EXISTS idx_replenishment_action_tag_history
    ON sales.replenishment_action_log
       (normalized_tag_id, source_sale_date DESC, acted_at DESC);
CREATE INDEX IF NOT EXISTS idx_replenishment_action_vendor_order
    ON sales.replenishment_action_log (vendor_order_id)
    WHERE vendor_order_id IS NOT NULL;

COMMENT ON TABLE sales.replenishment_action_log IS
    'Append-only Pending/Ordered/Skipped history for eligible sold tags. Source columns are immutable snapshots because sales.transactions is re-synced by replacement.';
