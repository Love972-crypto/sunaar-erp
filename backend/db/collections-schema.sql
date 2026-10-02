/* ───────────────────────────────────────────────────────────────────────
   collections schema — RSO collection data from MSSQL SP_RSO_Daily_Performance
   (the "COLLECTION" column), ingested EXACTLY like sales (backfill + daily
   re-sync + auto-heal), MINUS the RSO-change tracking. Feeds the Collection
   target head's achievement. See /docs (project_collection_pipeline memory).
   Rows are DAILY in production: one row per day per RSO (30 or 31 distinct
   dates a month since June 2026). A month's figure is the SUM over the month,
   as the Collection achievement does. `public` stays empty. Idempotent — `npm run migrate`.
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS collections;

-- ─── Per-(day, store, rso) collection rows; a month is their SUM ───────
CREATE TABLE IF NOT EXISTS collections.daily_performance (
    collection_date  DATE        NOT NULL,          -- the SP's DATE: one day per row in production
    synced_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    store_code       TEXT        NOT NULL,           -- raw SP STORE_CODE e.g. "2-CHK"
    code             TEXT,                           -- normalised branch code e.g. "CHK"
    rso_name_raw     TEXT        NOT NULL,           -- raw SP RSONAME e.g. "AARZOO-153"
    rso_name         TEXT,                           -- parsed name "AARZOO"
    emp_code         TEXT,                           -- parsed "153"
    rso_key          TEXT,                           -- 'E:153' (stable identity)
    collection_value NUMERIC(18,2),                  -- ACTUAL collection = COLLECTION − NEW_ENROLLMENT
    new_enrollment   NUMERIC(18,2),                  -- NEW_ENROLLMENT amount → Kitty achievement
    monthname        TEXT,
    year             INTEGER,
    raw_row          JSONB,                          -- full SP row (all other columns)
    _branch_id       INTEGER,                        -- resolved core.branches.id
    PRIMARY KEY (collection_date, store_code, rso_name_raw)
) PARTITION BY RANGE (collection_date);

ALTER TABLE collections.daily_performance ADD COLUMN IF NOT EXISTS new_enrollment NUMERIC(18,2);
CREATE INDEX IF NOT EXISTS idx_coll_rso_key   ON collections.daily_performance (rso_key);
CREATE INDEX IF NOT EXISTS idx_coll_branch    ON collections.daily_performance (_branch_id);
CREATE INDEX IF NOT EXISTS idx_coll_code      ON collections.daily_performance (code);
CREATE INDEX IF NOT EXISTS idx_coll_date      ON collections.daily_performance (collection_date);

-- ─── Backfill / sync progress tracker (mirror sales.sync_log) ──────────
CREATE TABLE IF NOT EXISTS collections.sync_log (
    id            BIGSERIAL PRIMARY KEY,
    month_key     TEXT      NOT NULL,               -- 'YYYY-MM'
    target_date   DATE,
    sync_kind     TEXT,                             -- 'month'
    started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ,
    source        TEXT,                             -- 'backfill' | 'midnight-cron' | 'manual' | 'auto-heal'
    sp_rows       INTEGER,
    inserted      INTEGER,
    deleted       INTEGER,
    status        TEXT,                             -- 'running' | 'success' | 'failed'
    error         TEXT
);
CREATE INDEX IF NOT EXISTS idx_coll_sync_log_month ON collections.sync_log (month_key);

-- ─── Per-(month, branch) completeness snapshot ─────────────────────────
CREATE TABLE IF NOT EXISTS collections.branch_day_sync (
    sale_date     DATE        NOT NULL,             -- = collection_date (month start)
    branch_code   TEXT        NOT NULL,
    rso_count     INTEGER     NOT NULL DEFAULT 0,
    value_total   NUMERIC(18, 2) NOT NULL DEFAULT 0,
    last_sync_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_source   TEXT,
    PRIMARY KEY (sale_date, branch_code)
);
CREATE INDEX IF NOT EXISTS idx_coll_bds_date   ON collections.branch_day_sync (sale_date);
CREATE INDEX IF NOT EXISTS idx_coll_bds_branch ON collections.branch_day_sync (branch_code);

-- ─── Auto-heal queue for missing (month, branch) cells ─────────────────
CREATE TABLE IF NOT EXISTS collections.branch_heal_queue (
    sale_date          DATE        NOT NULL,        -- = collection_date (month start)
    branch_code        TEXT        NOT NULL,
    first_detected_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at    TIMESTAMPTZ,
    next_attempt_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempt_count      INTEGER     NOT NULL DEFAULT 0,
    status             TEXT        NOT NULL DEFAULT 'pending',  -- pending | healed | stuck
    last_error         TEXT,
    healed_at          TIMESTAMPTZ,
    healed_value       NUMERIC(18, 2),
    PRIMARY KEY (sale_date, branch_code)
);
CREATE INDEX IF NOT EXISTS idx_coll_heal_due
    ON collections.branch_heal_queue (next_attempt_at) WHERE status = 'pending';

-- ─── shared infra ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS collections.system_flags (
    flag       TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note       TEXT
);

COMMENT ON TABLE collections.daily_performance IS
    'RSO collection (SP_RSO_Daily_Performance COLLECTION col), month-grained. Mirrors sales pipeline, no rso-change tracking.';
