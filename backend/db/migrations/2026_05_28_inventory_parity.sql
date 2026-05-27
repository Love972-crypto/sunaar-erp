/* ═══════════════════════════════════════════════════════════════════════
   Migration: 2026_05_28_inventory_parity.sql
   Purpose : Bring the `inventory` pipeline up to parity with `sales`,
             `crm`, and `payments` by adding the 4 supporting tables
             needed for the Daily Stock Movement Ledger.

             Phase 1 of docs/DAILY_STOCK_LEDGER_RULEBOOK.md.

   Pattern : Mirrors `sales.*` exactly (sync_log, branch_day_sync,
             branch_heal_queue) and `crm.system_flags` for one-shot
             migration tracking.  Adapted for inventory semantics
             (snapshot_date instead of sale_date; _branch_id INT +
             _branch_code TEXT pair instead of bare branch_code; rows /
             distinct_tags counts instead of bills / pieces / value).

   Safe to re-run: every CREATE uses IF NOT EXISTS.
   Wrapped in BEGIN/COMMIT — partial application is impossible.
   ═══════════════════════════════════════════════════════════════════════ */

BEGIN;

-- ─── 1. inventory.sync_log ─────────────────────────────────────────────
--   Audit trail of every backfill / daily / month sync run.
--   Mirrors sales.sync_log structure.  status + sync_kind constrained
--   via CHECK so accidental typos don't poison dashboards.
CREATE TABLE IF NOT EXISTS inventory.sync_log (
    id            BIGSERIAL    PRIMARY KEY,
    month_key     TEXT,                                       -- 'YYYY-MM'
    target_date   DATE,                                       -- one-day target when sync_kind='day'
    sync_kind     TEXT         CHECK (sync_kind IN ('day','month','backfill')),
    started_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ,
    source        TEXT,                                       -- 'backfill' | 'daily-cron' | 'manual'
    sp_rows       INTEGER,                                    -- rows from SP
    inserted      INTEGER,                                    -- rows INSERTed into PG
    deleted       INTEGER,                                    -- rows DELETEd before INSERT
    status        TEXT         NOT NULL DEFAULT 'running'
                               CHECK (status IN ('running','success','failed')),
    error         TEXT
);
CREATE INDEX IF NOT EXISTS idx_inv_sync_log_month
    ON inventory.sync_log (month_key);
CREATE INDEX IF NOT EXISTS idx_inv_sync_log_target
    ON inventory.sync_log (target_date, status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_inv_sync_log_started
    ON inventory.sync_log (started_at DESC);

COMMENT ON TABLE inventory.sync_log IS
    'Audit log of each inventory backfill / daily / month sync. One row per run.';


-- ─── 2. inventory.system_flags ─────────────────────────────────────────
--   One-shot migration / backfill tracker.  Identical pattern to
--   crm.system_flags.  Use to mark events like
--   "inventory_backfill_2022_to_yesterday_done".
CREATE TABLE IF NOT EXISTS inventory.system_flags (
    flag        TEXT         PRIMARY KEY,
    applied_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    note        TEXT
);

COMMENT ON TABLE inventory.system_flags IS
    'One-shot migration / backfill tracker. Mirror of crm.system_flags.';


-- ─── 3. inventory.branch_day_sync ──────────────────────────────────────
--   Per-(snapshot_date, branch) completeness snapshot.  Refreshed
--   atomically inside the inventory replaceDay/replaceMonth functions
--   AFTER the main delete+insert but BEFORE COMMIT, so the snapshot
--   always matches what the stock table actually holds for that date.
--
--   Absence of a row means "no stock rows present for this branch on
--   this snapshot_date" — could be a real zero day OR a missed sync.
--   The detection cron distinguishes by cross-branch comparison.
--
--   _branch_id (INT) is the rename-stable key; _branch_code (TEXT) is
--   denormalised for display convenience.
CREATE TABLE IF NOT EXISTS inventory.branch_day_sync (
    snapshot_date   DATE         NOT NULL,
    _branch_id      INT          NOT NULL,
    _branch_code    TEXT,
    rows_count      INTEGER      NOT NULL DEFAULT 0,
    distinct_tags   INTEGER      NOT NULL DEFAULT 0,
    last_sync_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_source     TEXT,
    PRIMARY KEY (snapshot_date, _branch_id)
);
CREATE INDEX IF NOT EXISTS idx_inv_branch_day_sync_date
    ON inventory.branch_day_sync (snapshot_date);
CREATE INDEX IF NOT EXISTS idx_inv_branch_day_sync_branch
    ON inventory.branch_day_sync (_branch_id);

COMMENT ON TABLE inventory.branch_day_sync IS
    'Per (snapshot_date, _branch_id) completeness snapshot. Refreshed atomically by replaceDay/replaceMonth. Read by Sync Health UI and auto-heal cron.';


-- ─── 4. inventory.branch_heal_queue ────────────────────────────────────
--   Auto-heal queue for missing per-branch per-day cells.  Detection
--   cron writes one row per (snapshot_date, _branch_id) cell that
--   looks missing.  Heal cron picks due rows (status='pending' and
--   next_attempt_at <= NOW()), calls the inventory syncDate(), then
--   re-checks branch_day_sync to confirm.
--
--   status:
--     pending — awaiting next attempt
--     healed  — re-sync succeeded for this cell
--     stuck   — exhausted attempt_count cap (HO probably never had it)
--
--   Backoff ladder mirrors sales: 10m → 30m → 1h → 2h → 6h → 12h → 24h → stuck.
CREATE TABLE IF NOT EXISTS inventory.branch_heal_queue (
    snapshot_date        DATE         NOT NULL,
    _branch_id           INT          NOT NULL,
    _branch_code         TEXT,
    status               TEXT         NOT NULL DEFAULT 'pending'
                                      CHECK (status IN ('pending','healed','stuck')),
    attempt_count        INTEGER      NOT NULL DEFAULT 0,
    first_detected_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_attempt_at      TIMESTAMPTZ,
    next_attempt_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_error           TEXT,
    healed_at            TIMESTAMPTZ,
    healed_rows          INTEGER,
    PRIMARY KEY (snapshot_date, _branch_id)
);
CREATE INDEX IF NOT EXISTS idx_inv_heal_queue_due
    ON inventory.branch_heal_queue (next_attempt_at)
    WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_inv_heal_queue_status
    ON inventory.branch_heal_queue (status, first_detected_at DESC);

COMMENT ON TABLE inventory.branch_heal_queue IS
    'Auto-heal queue. Populated by detection cron, drained by heal cron. Exponential backoff per (snapshot_date, _branch_id) cell; 7+ attempts → stuck.';


COMMIT;
