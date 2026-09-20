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

/* ═══ Scheme customer account snapshot (CRM calling source) ════════════════
   Separate from monthly_performance: the upstream SP returns one row per
   customer scheme lifecycle, not an RSO/month aggregate.  A lifecycle key
   includes enrollment date + scheme type because the legacy ERP can reuse
   the same group/account number after an older scheme has closed.

   Every source row seen in a snapshot is marked seen_now=true. Within branch
   codes actually returned by that run, absent lifecycles are retained with
   seen_now=false so expandable history never disappears. A branch missing
   from a partial response keeps its last-known-good rows and is flagged via
   coverage/healing. Only GroupStatus=Active + Maturity_Type=OPEN + no close
   date is actionable for the monthly calling register. */
CREATE TABLE IF NOT EXISTS kitty.scheme_customer_accounts (
    source_record_key    TEXT         PRIMARY KEY,
    _branch_id           INTEGER      REFERENCES core.branches(id) ON DELETE RESTRICT,
    branch_code          TEXT         NOT NULL,
    source_branch_id     INTEGER,
    customer_id          TEXT         NOT NULL,
    customer_name        TEXT,
    mobile_number        TEXT,
    scheme_group_id      TEXT         NOT NULL,
    scheme_account_no    TEXT         NOT NULL,
    scheme_type          TEXT,
    scheme_amount        NUMERIC(18,2),
    enrollment_date      DATE,
    maturity_date        DATE,
    account_close_date   DATE,
    maturity_type        TEXT,
    rso_id_raw           TEXT,
    rso_name_raw         TEXT,
    rso_name             TEXT,
    rso_emp_code         INTEGER,
    installment_amount   NUMERIC(18,2),
    total_installments   INTEGER,
    paid_installments    INTEGER,
    maturity_amount      NUMERIC(18,2),
    draw_no              INTEGER,
    draw_date            DATE,
    draw_status          TEXT,
    group_status         TEXT,
    last_payment_date    DATE,
    pending_installments INTEGER      CHECK (pending_installments >= 0),
    is_actionable        BOOLEAN      NOT NULL DEFAULT FALSE,
    seen_now             BOOLEAN      NOT NULL DEFAULT TRUE,
    first_seen_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_seen_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_source          TEXT,
    raw_row              JSONB
);
CREATE INDEX IF NOT EXISTS idx_kitty_sca_branch
    ON kitty.scheme_customer_accounts (_branch_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_kitty_sca_calling
    ON kitty.scheme_customer_accounts (_branch_id, rso_emp_code, draw_date)
    WHERE seen_now = TRUE AND is_actionable = TRUE;
CREATE INDEX IF NOT EXISTS idx_kitty_sca_mobile
    ON kitty.scheme_customer_accounts (mobile_number);
/* Customer directory exact Kitty account search (W4-05, C360-19):
   scheme_account_no = $q, leading zeros kept (TEXT). Index only. */
CREATE INDEX IF NOT EXISTS idx_kitty_sca_account
    ON kitty.scheme_customer_accounts (scheme_account_no);

/* Full-snapshot audit.  Missing roster branches are persisted as JSON and
   never reduced to a console warning; a successful source call with an empty
   or non-actionable result is recorded as failed and does not replace the
   last known-good snapshot. */
CREATE TABLE IF NOT EXISTS kitty.scheme_calling_sync_log (
    id                    BIGSERIAL    PRIMARY KEY,
    source                TEXT,
    started_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    finished_at           TIMESTAMPTZ,
    raw_rows              INTEGER,
    normalized_rows       INTEGER,
    actionable_rows       INTEGER,
    source_branch_codes   JSONB,
    missing_branch_ids    JSONB,
    status                TEXT         NOT NULL DEFAULT 'running'
                                      CHECK (status IN ('running','success','partial','failed')),
    error                 TEXT
);
CREATE INDEX IF NOT EXISTS idx_kitty_scheme_sync_started
    ON kitty.scheme_calling_sync_log (started_at DESC);

/* Latest roster-completeness state.  Registered/not-trading and not-yet-open
   are explicit states, not zero-coverage failures. */
CREATE TABLE IF NOT EXISTS kitty.scheme_calling_branch_sync (
    branch_id          INTEGER      PRIMARY KEY REFERENCES core.branches(id) ON DELETE RESTRICT,
    branch_code        TEXT         NOT NULL,
    active_since       DATE,
    coverage_state     TEXT         NOT NULL
                                  CHECK (coverage_state IN ('covered','missing','not_yet_open','not_trading')),
    source_row_count   INTEGER,
    actionable_count   INTEGER,
    last_sync_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_source        TEXT,
    last_error         TEXT
);

/* A missing open branch is queued automatically.  Healing re-runs the global
   SP (there is deliberately no hard-coded BOID map) and checks the roster
   again. */
CREATE TABLE IF NOT EXISTS kitty.scheme_calling_heal_queue (
    branch_id          INTEGER      PRIMARY KEY REFERENCES core.branches(id) ON DELETE RESTRICT,
    branch_code        TEXT         NOT NULL,
    first_detected_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_attempt_at    TIMESTAMPTZ,
    next_attempt_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    attempt_count      INTEGER      NOT NULL DEFAULT 0,
    status             TEXT         NOT NULL DEFAULT 'pending'
                                  CHECK (status IN ('pending','healed','stuck')),
    last_error         TEXT,
    healed_at          TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_kitty_scheme_heal_due
    ON kitty.scheme_calling_heal_queue (next_attempt_at)
    WHERE status = 'pending';

COMMENT ON TABLE kitty.scheme_customer_accounts IS
    'Latest + retained lifecycle rows from SP_SchemeCustomerActiveGroupReport_AllBranchsInHo. Calling tasks use only current Active+OPEN rows; historical rows remain expandable.';
