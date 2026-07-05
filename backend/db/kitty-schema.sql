/* ───────────────────────────────────────────────────────────────────────
   kitty schema — RSO/showroom saving-scheme (Kitty) achievement, sourced
   from MSSQL SP `SP_RSO-Wise-New-AND-PreMatured-Reports_HO`.

   Unlike collections (SP_RSO_Daily_Performance, which returns a DATE per
   month), THIS SP returns ONE aggregated row per (BO_CODE, RSO_NAME) for
   whatever date range is passed — there is NO date column in the output.
   So the pipeline runs the SP with a month's bounds and stamps the rows
   with that `period_month` itself.

   The SP output is SCHEME-GROUPED and DYNAMIC: columns are
   <SCHEME>_NEWACC / _NEWVALUE / _PREACC / _PREVALUE (e.g. "BDN 20_NEWVALUE",
   "YGS 12_PREACC") plus BO_CODE, RSO_NAME, GRANDACC, GRANDVALUE. Schemes are
   added/changed monthly, so the pipeline DISCOVERS schemes from the column
   names — never hardcodes them.

   Pre-matured cutoff: the SP has ONE global @PreMaturedINSTNO param, but each
   scheme has its own correct cutoff (e.g. BDN=8, YGS12=7, YGS8=6). The sync
   resolves per-scheme cutoffs from `kitty.scheme_cutoffs`, runs the SP once
   per distinct cutoff, and stitches each scheme's PRE columns from its
   matching run (NEW columns are cutoff-independent → taken from the default
   run).

   Owner rule (2026-06-09): **Kitty Achievement = GROSS NEW total**
   (SUM of new_value across schemes). Pre-matured/net are stored too (for
   display + the future incentive layer, which uses net) but do NOT change
   the achievement number.

   Mirrors the collections / sales 7-table parity pattern so no data ever
   silently slips. `public` stays empty. Idempotent — applied by
   `npm run migrate`.
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS kitty;

-- ─── 1. Per-(month, store, rso) Kitty performance ─────────────────────
CREATE TABLE IF NOT EXISTS kitty.monthly_performance (
    period_month     DATE        NOT NULL,           -- first-of-month (stamped by sync, SP has no date)
    synced_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    store_code       TEXT        NOT NULL,           -- raw SP BO_CODE e.g. "CHK"
    code             TEXT,                            -- normalised branch code
    rso_name_raw     TEXT        NOT NULL,           -- raw SP RSO_NAME e.g. "AARZOO-153"
    rso_name         TEXT,                            -- parsed name "AARZOO"
    emp_code         TEXT,                            -- parsed "153"
    rso_key          TEXT,                            -- 'E:153' (stable identity)
    _branch_id       INTEGER,                         -- resolved core.branches.id
    new_acc_total    INTEGER,                         -- Σ scheme NEWACC
    new_value_total  NUMERIC(18,2),                   -- Σ scheme NEWVALUE → KITTY ACHIEVEMENT (gross)
    pre_acc_total    INTEGER,                         -- Σ scheme PREACC (per-scheme cutoff)
    pre_value_total  NUMERIC(18,2),                   -- Σ scheme PREVALUE (per-scheme cutoff)
    net_acc_total    INTEGER,                         -- new_acc − pre_acc
    net_value_total  NUMERIC(18,2),                   -- new_value − pre_value (incentive base)
    schemes          JSONB,                           -- {"BDN 20":{new_acc,new_value,pre_acc,pre_value,cutoff}, ...}
    raw_row          JSONB,                           -- default-cutoff SP row (debug)
    PRIMARY KEY (period_month, store_code, rso_name_raw)
) PARTITION BY RANGE (period_month);

CREATE INDEX IF NOT EXISTS idx_kitty_mp_rso_key ON kitty.monthly_performance (rso_key);
CREATE INDEX IF NOT EXISTS idx_kitty_mp_branch  ON kitty.monthly_performance (_branch_id);
CREATE INDEX IF NOT EXISTS idx_kitty_mp_code    ON kitty.monthly_performance (code);
CREATE INDEX IF NOT EXISTS idx_kitty_mp_month   ON kitty.monthly_performance (period_month);

-- ─── 1b. Per-(month, period, store, rso) Kitty performance ────────────
--   RSO incentive "dynamic periods" (targets.incentive_settings.
--   kitty_periods_count K ≥ 2): the month is split into K consecutive
--   day-windows and the SAME SP is run per window (it aggregates whatever
--   date range it's given). K = 1 months never write here. Small table
--   (rows ≈ RSOs × K per month) — no partitioning.
CREATE TABLE IF NOT EXISTS kitty.period_performance (
    period_month     DATE        NOT NULL,           -- first-of-month (same key as monthly_performance)
    period_no        SMALLINT    NOT NULL,           -- 1..K within the month
    period_start     DATE        NOT NULL,
    period_end       DATE        NOT NULL,           -- inclusive
    synced_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    store_code       TEXT        NOT NULL,
    code             TEXT,
    rso_name_raw     TEXT        NOT NULL,
    rso_name         TEXT,
    emp_code         TEXT,
    rso_key          TEXT,
    _branch_id       INTEGER,
    new_acc_total    INTEGER,
    new_value_total  NUMERIC(18,2),
    pre_acc_total    INTEGER,
    pre_value_total  NUMERIC(18,2),
    net_acc_total    INTEGER,
    net_value_total  NUMERIC(18,2),
    schemes          JSONB,
    raw_row          JSONB,
    PRIMARY KEY (period_month, period_no, store_code, rso_name_raw)
);
CREATE INDEX IF NOT EXISTS idx_kitty_pp_rso_key ON kitty.period_performance (rso_key);
CREATE INDEX IF NOT EXISTS idx_kitty_pp_branch  ON kitty.period_performance (_branch_id);
CREATE INDEX IF NOT EXISTS idx_kitty_pp_month   ON kitty.period_performance (period_month);

-- ─── 2. Per-(month, scheme) pre-matured instalment-no config ──────────
--   scheme_name = '*'  → "Same for all" / default for the month.
--   Resolution order in code: specific scheme row → '*' row → hard default 6.
CREATE TABLE IF NOT EXISTS kitty.scheme_cutoffs (
    period_month       DATE     NOT NULL,            -- first-of-month
    scheme_name        TEXT     NOT NULL,            -- discovered scheme name, or '*' for same-all/default
    prematured_inst_no SMALLINT NOT NULL DEFAULT 6 CHECK (prematured_inst_no >= 1),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by         TEXT,
    PRIMARY KEY (period_month, scheme_name)
);

-- ─── 3. Discovered scheme registry (so the config UI can list schemes) ─
CREATE TABLE IF NOT EXISTS kitty.schemes (
    scheme_name      TEXT PRIMARY KEY,
    first_seen_month DATE,
    last_seen_month  DATE,
    is_active        BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── 4. Backfill / sync progress tracker (mirror collections.sync_log) ─
CREATE TABLE IF NOT EXISTS kitty.sync_log (
    id          BIGSERIAL PRIMARY KEY,
    month_key   TEXT      NOT NULL,                  -- 'YYYY-MM'
    target_date DATE,
    sync_kind   TEXT,                                -- 'month'
    started_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    source      TEXT,                                -- 'backfill' | 'midnight-cron' | 'intraday-cron' | 'manual' | 'auto-heal'
    sp_calls    INTEGER,                             -- how many SP runs (distinct cutoffs)
    sp_rows     INTEGER,
    inserted    INTEGER,
    deleted     INTEGER,
    status      TEXT,                                -- 'running' | 'success' | 'failed'
    error       TEXT
);
CREATE INDEX IF NOT EXISTS idx_kitty_sync_log_month ON kitty.sync_log (month_key);

-- ─── 5. Per-(month, branch) completeness snapshot ─────────────────────
CREATE TABLE IF NOT EXISTS kitty.branch_day_sync (
    sale_date    DATE        NOT NULL,               -- = period_month (month start)
    branch_code  TEXT        NOT NULL,
    rso_count    INTEGER     NOT NULL DEFAULT 0,
    value_total  NUMERIC(18,2) NOT NULL DEFAULT 0,   -- Σ new_value_total (achievement basis)
    last_sync_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_source  TEXT,
    PRIMARY KEY (sale_date, branch_code)
);
CREATE INDEX IF NOT EXISTS idx_kitty_bds_date   ON kitty.branch_day_sync (sale_date);
CREATE INDEX IF NOT EXISTS idx_kitty_bds_branch ON kitty.branch_day_sync (branch_code);

-- ─── 6. Auto-heal queue for missing (month, branch) cells ─────────────
CREATE TABLE IF NOT EXISTS kitty.branch_heal_queue (
    sale_date         DATE        NOT NULL,          -- = period_month (month start)
    branch_code       TEXT        NOT NULL,
    first_detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at   TIMESTAMPTZ,
    next_attempt_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    attempt_count     INTEGER     NOT NULL DEFAULT 0,
    status            TEXT        NOT NULL DEFAULT 'pending',  -- pending | healed | stuck
    last_error        TEXT,
    healed_at         TIMESTAMPTZ,
    healed_value      NUMERIC(18,2),
    PRIMARY KEY (sale_date, branch_code)
);
CREATE INDEX IF NOT EXISTS idx_kitty_heal_due
    ON kitty.branch_heal_queue (next_attempt_at) WHERE status = 'pending';

-- ─── 7. shared infra ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS kitty.system_flags (
    flag       TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note       TEXT
);

COMMENT ON TABLE kitty.monthly_performance IS
    'Kitty (saving-scheme) per-(month,store,rso) New + Pre-matured from SP_RSO-Wise-New-AND-PreMatured-Reports_HO. new_value_total = gross Kitty achievement. Schemes discovered dynamically; per-scheme pre-matured cutoffs in kitty.scheme_cutoffs.';
