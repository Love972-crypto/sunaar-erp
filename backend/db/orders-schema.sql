/* ───────────────────────────────────────────────────────────────────────
   orders schema — Advance Order Status snapshot from MSSQL
   SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo.

   The SP takes NO params and returns a HO-consolidated snapshot of the
   CURRENTLY-OPEN advance orders across all branches (customer booked, balance
   pending, not yet delivered). We store snapshot + lifecycle history:

     • Every sync upserts the open orders (status='open', last_seen refreshed).
     • An order that DROPS OFF the SP is marked 'closed' (delivered/cancelled)
       — but ONLY when its branch was present in that sync ("guarded close").
       A branch that vanishes entirely (server / HO-replication down) does NOT
       get its orders mass-closed; it is flagged in branch_snapshot and its
       still-open orders are closed only after ORDERS_STALE_HOURS of absence.
       This biases toward false-open (harmless, self-heals) over false-close
       (a real pending order disappearing from the board).

   Stable identity = (branch_code, order_id): raw ORDERID repeats across
   branches, so it is scoped by branch (rename-stable-keys pattern). Cnno is a
   globally-unique business reference (indexed, not enforced-unique so a source
   anomaly can never abort a whole sync).

   `public` stays empty. Idempotent — applied by `npm run migrate`.
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS orders;

-- ─── master: one lifecycle-tracked row per (branch_code, order_id) ──────
CREATE TABLE IF NOT EXISTS orders.advance_orders (
    branch_code     TEXT        NOT NULL,           -- raw SP "Branch" e.g. "CHK"
    order_id        INTEGER     NOT NULL,           -- raw SP ORDERID (per-branch)
    _branch_id      INTEGER,                        -- resolved core.branches.id
    order_no        TEXT,                           -- raw SP ORDERNO (shown in UI)
    cnno            TEXT,                           -- CN number (globally unique ref)
    order_date      DATE,                           -- SP ORDERDATE (dd/mm/yyyy)
    customer_name   TEXT,
    mobile          TEXT,
    cuid            INTEGER,                         -- source customer id (CUID)
    product         TEXT,
    goldrate        NUMERIC(18,2),
    rate_freeze     BOOLEAN,                         -- SP RateFreeze YES/NO
    total_order_wt  NUMERIC(18,3),
    balance_amount  NUMERIC(18,2),                   -- pending balance
    rso_name_raw    TEXT,                            -- raw SP RSONAME "MONIKA MEHTA-164"
    rso_name        TEXT,                            -- parsed name
    emp_code        TEXT,                            -- parsed emp code
    rso_key         TEXT,                            -- 'E:<code>' stable identity
    status          TEXT        NOT NULL DEFAULT 'open',  -- open | closed
    first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at       TIMESTAMPTZ,
    close_source    TEXT,                            -- 'dropped-off' | 'stale-absent'
    raw_row         JSONB,                           -- full SP row
    synced_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (branch_code, order_id)
);
CREATE INDEX IF NOT EXISTS idx_adv_status   ON orders.advance_orders (status);
CREATE INDEX IF NOT EXISTS idx_adv_branch   ON orders.advance_orders (_branch_id);
CREATE INDEX IF NOT EXISTS idx_adv_bcode    ON orders.advance_orders (branch_code);
CREATE INDEX IF NOT EXISTS idx_adv_rso_key  ON orders.advance_orders (rso_key);
CREATE INDEX IF NOT EXISTS idx_adv_order_dt ON orders.advance_orders (order_date);
CREATE INDEX IF NOT EXISTS idx_adv_cnno     ON orders.advance_orders (cnno);
CREATE INDEX IF NOT EXISTS idx_adv_open     ON orders.advance_orders (branch_code) WHERE status = 'open';

-- ─── per-sync run log (mirror collections.sync_log) ────────────────────
CREATE TABLE IF NOT EXISTS orders.sync_log (
    id            BIGSERIAL PRIMARY KEY,
    started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ,
    source        TEXT,                              -- 'manual' | 'adv-midnight-cron' | 'adv-intraday-cron' | ...
    sp_rows       INTEGER,
    opened        INTEGER,                           -- new open rows inserted
    updated       INTEGER,                           -- existing open rows refreshed
    closed        INTEGER,                           -- open → closed this run
    branches_seen TEXT,                              -- comma-separated
    status        TEXT,                              -- 'running' | 'success' | 'failed'
    error         TEXT
);
CREATE INDEX IF NOT EXISTS idx_adv_synclog_started ON orders.sync_log (started_at DESC);

-- ─── per-branch completeness snapshot (guards branch-vanish) ───────────
CREATE TABLE IF NOT EXISTS orders.branch_snapshot (
    branch_code   TEXT        PRIMARY KEY,
    open_count    INTEGER     NOT NULL DEFAULT 0,
    value_total   NUMERIC(18,2) NOT NULL DEFAULT 0,   -- Σ balance_amount of open orders
    last_seen_at  TIMESTAMPTZ,                        -- last sync where the branch appeared
    status        TEXT        NOT NULL DEFAULT 'present',  -- present | absent
    absent_since  TIMESTAMPTZ,                        -- when it first went absent
    last_source   TEXT,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── shared infra ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS orders.system_flags (
    flag       TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note       TEXT
);

COMMENT ON TABLE orders.advance_orders IS
    'Advance orders (SP_ADVPROORDERSTATUSREPORTS_AllBranchsInHo), snapshot + lifecycle. Open orders upserted each sync; dropped-off orders closed with a branch-presence guard.';
