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

   Primary key (sale_date, code, invno, tagid) — partition key included,
   natural uniqueness on (branch, bill, line item).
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
    qty          INTEGER,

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
    _branch_id     INTEGER,      -- FK-ish to public.branches.id (loosely joined; no constraint to allow stale codes)

    PRIMARY KEY (sale_date, code, invno, tagid)
) PARTITION BY RANGE (sale_date);

/* If table existed before this migration, add helper columns now. */
ALTER TABLE sales.transactions
    ADD COLUMN IF NOT EXISTS _main_category TEXT,
    ADD COLUMN IF NOT EXISTS _branch_id     INTEGER;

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
    started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ,
    source        TEXT,                         -- 'backfill' | 'daily-cron' | 'manual'
    sp_rows       INTEGER,                      -- rows from SP
    inserted      INTEGER,                      -- rows INSERTed into PG
    deleted       INTEGER,                      -- rows DELETEd before INSERT
    status        TEXT,                         -- 'running' | 'success' | 'failed'
    error         TEXT
);
CREATE INDEX IF NOT EXISTS idx_sales_sync_log_month ON sales.sync_log (month_key);

COMMENT ON SCHEMA sales IS 'Sales transactions partitioned by month (sale_date)';
COMMENT ON TABLE  sales.transactions IS 'Per-line-item sales from SP_GetTagWiseSaleDetailsHo. Monthly partitions auto-created.';
COMMENT ON TABLE  sales.sync_log IS 'Audit log of each month backfill / daily sync.';
