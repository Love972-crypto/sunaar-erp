/* ═══════════════════════════════════════════════════════════════════════
   Analytics schema — cross-pipeline rollups, ledgers, and audit trails.

   First inhabitant: the Daily Stock Movement Ledger (per
   docs/DAILY_STOCK_LEDGER_RULEBOOK.md §3).  Future cross-pipeline
   rollups (vendor turn, sales cohort, customer LTV) live here too so
   no other schema (sales / inventory / crm) gets polluted with
   derived/aggregated artefacts.

   Naming convention inside `analytics`:
     - Master rollup tables          : analytics.<domain>_<grain>
                                        e.g. analytics.daily_stock_ledger
     - Companion parity / audit tables: analytics.<domain>_<purpose>
                                        e.g. analytics.ledger_sync_log
                                             analytics.ledger_branch_heal_queue

   The 7-table parity pattern (sync_log + system_flags + branch_day_sync
   + branch_heal_queue + rso_changes + rso_change_reviews + master) is
   the same one used by sales / payments / crm — see
   /docs/DAILY_STOCK_LEDGER_RULEBOOK.md §3 and the project memory note
   "Pipeline parity — the 7-table pattern".

   Safe to re-run: every CREATE uses IF NOT EXISTS.
   ═══════════════════════════════════════════════════════════════════════ */

CREATE SCHEMA IF NOT EXISTS analytics;

COMMENT ON SCHEMA analytics IS
    'Cross-pipeline rollups, ledgers, and audit trails. First inhabitant: Daily Stock Movement Ledger.';


-- ─── 1. analytics.daily_stock_ledger ───────────────────────────────────
--   Master rollup, one row per (ledger_date, _branch_id, main_category).
--   Open / arrivals / transfers / returns / sales / unknown_out / close
--   in pieces, net-weight and (for diamond) carat.  recon_pcs_delta +
--   recon_status make the identity equation auditable; recon_status
--   'SKIP_STALE' is reserved for rows where upstream snapshots were
--   missing so they're not mis-counted as warnings/failures.
--
--   Convention (LOCK FOREVER): snapshot_date = D represents OPENING of
--   trading day D, i.e. CLOSE of D-1.  So:
--     open  = snap(D)
--     close = snap(D+1)
--     txns  = WHERE sale_date = D
CREATE TABLE IF NOT EXISTS analytics.daily_stock_ledger (
    ledger_date              DATE          NOT NULL,
    _branch_id               INTEGER       NOT NULL,
    main_category            TEXT          NOT NULL
                                           CHECK (main_category IN (
                                               'gold-plain',
                                               'diamond-jewellery',
                                               'pjws',
                                               'others'
                                           )),

    /* ─── Opening (= close of D-1) ─────────────────────────────────── */
    open_pcs                 INTEGER       NOT NULL DEFAULT 0,
    open_net_weight          NUMERIC(14,3) NOT NULL DEFAULT 0,
    open_carat               NUMERIC(14,3) NOT NULL DEFAULT 0,
    open_value               NUMERIC(16,2) NOT NULL DEFAULT 0,

    /* ─── New arrivals (in snap(D+1), absent from snap(D) anywhere) ── */
    new_arrival_pcs          INTEGER       NOT NULL DEFAULT 0,
    new_arrival_weight       NUMERIC(14,3) NOT NULL DEFAULT 0,
    new_arrival_carat        NUMERIC(14,3) NOT NULL DEFAULT 0,
    new_arrival_value        NUMERIC(16,2) NOT NULL DEFAULT 0,

    /* ─── Transfers IN (tag at THIS branch today, OTHER branch y'day) */
    transfer_in_pcs          INTEGER       NOT NULL DEFAULT 0,
    transfer_in_weight       NUMERIC(14,3) NOT NULL DEFAULT 0,
    transfer_in_carat        NUMERIC(14,3) NOT NULL DEFAULT 0,

    /* ─── Customer returns (qty = -1 in sales.transactions for D) ──── */
    customer_return_pcs      INTEGER       NOT NULL DEFAULT 0,
    customer_return_weight   NUMERIC(14,3) NOT NULL DEFAULT 0,
    customer_return_carat    NUMERIC(14,3) NOT NULL DEFAULT 0,

    /* ─── Sales (qty = 1 matched to yesterday-snap tag at this branch) */
    sale_pcs                 INTEGER       NOT NULL DEFAULT 0,
    sale_weight              NUMERIC(14,3) NOT NULL DEFAULT 0,
    sale_carat               NUMERIC(14,3) NOT NULL DEFAULT 0,
    sale_value               NUMERIC(16,2) NOT NULL DEFAULT 0,

    /* ─── Transfers OUT (tag at OTHER branch today, THIS branch y'day) */
    transfer_out_pcs         INTEGER       NOT NULL DEFAULT 0,
    transfer_out_weight      NUMERIC(14,3) NOT NULL DEFAULT 0,
    transfer_out_carat       NUMERIC(14,3) NOT NULL DEFAULT 0,

    /* ─── Unknown OUT (gone from all snaps, no sale/return found) ──── */
    unknown_out_pcs          INTEGER       NOT NULL DEFAULT 0,
    unknown_out_weight       NUMERIC(14,3) NOT NULL DEFAULT 0,

    /* ─── Same-day churn (sold tag NEVER appeared in any snapshot) ─── */
    same_day_churn_pcs       INTEGER       NOT NULL DEFAULT 0,
    same_day_churn_weight    NUMERIC(14,3) NOT NULL DEFAULT 0,
    same_day_churn_value     NUMERIC(16,2) NOT NULL DEFAULT 0,

    /* ─── Orphan sale (sale for tag with NO snap history) — investig. ─ */
    orphan_sale_pcs          INTEGER       NOT NULL DEFAULT 0,

    /* ─── Closing (= snap(D+1) summed per branch × category) ──────── */
    close_pcs                INTEGER       NOT NULL DEFAULT 0,
    close_net_weight         NUMERIC(14,3) NOT NULL DEFAULT 0,
    close_carat              NUMERIC(14,3) NOT NULL DEFAULT 0,
    close_value              NUMERIC(16,2) NOT NULL DEFAULT 0,

    /* ─── Reconciliation deltas + status ──────────────────────────── */
    recon_pcs_delta          INTEGER       NOT NULL DEFAULT 0,
    recon_weight_delta       NUMERIC(14,3) NOT NULL DEFAULT 0,
    recon_status             TEXT          NOT NULL DEFAULT 'OK'
                                           CHECK (recon_status IN (
                                               'OK',
                                               'WARN',
                                               'FAIL',
                                               'SKIP_STALE'
                                           )),

    computed_at              TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

    PRIMARY KEY (ledger_date, _branch_id, main_category)
);
CREATE INDEX IF NOT EXISTS idx_ledger_date_branch
    ON analytics.daily_stock_ledger (ledger_date, _branch_id);
CREATE INDEX IF NOT EXISTS idx_ledger_branch_date_desc
    ON analytics.daily_stock_ledger (_branch_id, ledger_date DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_date_main_category
    ON analytics.daily_stock_ledger (ledger_date, main_category);
CREATE INDEX IF NOT EXISTS idx_ledger_recon_status_not_ok
    ON analytics.daily_stock_ledger (recon_status)
    WHERE recon_status <> 'OK';

COMMENT ON TABLE analytics.daily_stock_ledger IS
    'Daily Stock Movement Ledger — per (ledger_date, _branch_id, main_category). Open/Arrival/Transfer/Sale/Return/UnknownOut/Close with identity-equation reconciliation. Convention: open=snap(D), close=snap(D+1), txns@sale_date=D.';


-- ─── 2. analytics.tag_movement_events ──────────────────────────────────
--   Full tag-level audit log driving the rollup.  One row per
--   detected event per tag per day.  Drill-down source for any cell in
--   analytics.daily_stock_ledger.
--
--   _tag_id is stored normalised (UPPER + TRIM) so joins back to
--   inventory.stock_snapshots._tag_id and sales.transactions.tagid are
--   trivial.  VARCHAR(120) matches inventory.stock_snapshots._tag_id;
--   sales-side tagid is unlimited TEXT but truncates safely at 120.
--
--   confidence is used by the anomaly review queue: low/medium events
--   surface in the admin Anomalies card by default.
CREATE TABLE IF NOT EXISTS analytics.tag_movement_events (
    id                BIGSERIAL    PRIMARY KEY,
    event_date        DATE         NOT NULL,
    _tag_id           VARCHAR(120) NOT NULL,
    event_type        TEXT         NOT NULL
                                   CHECK (event_type IN (
                                       'arrival',
                                       'sale',
                                       'return',
                                       'transfer_in',
                                       'transfer_out',
                                       'same_day_churn',
                                       'unknown_out',
                                       'orphan_sale',
                                       'reclassify',
                                       'in_transit',
                                       'suspected_rename',
                                       'data_conflict'
                                   )),
    from_branch_id    INTEGER,
    to_branch_id      INTEGER,
    main_category     TEXT
                                   CHECK (main_category IS NULL OR main_category IN (
                                       'gold-plain',
                                       'diamond-jewellery',
                                       'pjws',
                                       'others'
                                   )),
    net_weight        NUMERIC(14,3),
    carat             NUMERIC(14,3),
    value             NUMERIC(16,2),
    source            TEXT         NOT NULL
                                   CHECK (source IN (
                                       'snapshot_diff',
                                       'sales_match',
                                       'inferred'
                                   )),
    confidence        TEXT         NOT NULL DEFAULT 'high'
                                   CHECK (confidence IN ('high','medium','low')),
    notes             TEXT,
    detected_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tme_date_type
    ON analytics.tag_movement_events (event_date, event_type);
CREATE INDEX IF NOT EXISTS idx_tme_tag_date_desc
    ON analytics.tag_movement_events (_tag_id, event_date DESC);
CREATE INDEX IF NOT EXISTS idx_tme_to_branch_in
    ON analytics.tag_movement_events (to_branch_id, event_date)
    WHERE event_type IN ('arrival', 'transfer_in');
CREATE INDEX IF NOT EXISTS idx_tme_from_branch_out
    ON analytics.tag_movement_events (from_branch_id, event_date)
    WHERE event_type IN ('sale', 'transfer_out', 'unknown_out');
CREATE INDEX IF NOT EXISTS idx_tme_review_queue
    ON analytics.tag_movement_events (event_type)
    WHERE confidence IN ('low', 'medium');

COMMENT ON TABLE analytics.tag_movement_events IS
    'Tag-level event audit log for the daily ledger. One row per detected movement per tag. Drill-down source for analytics.daily_stock_ledger cells.';


-- ─── 3. analytics.ledger_sync_log ──────────────────────────────────────
--   Mirror of inventory.sync_log / sales.sync_log.  One row per ledger
--   build run.  Adds rows_written so health checks can verify the
--   master table grew by the expected amount per run.
CREATE TABLE IF NOT EXISTS analytics.ledger_sync_log (
    id            BIGSERIAL    PRIMARY KEY,
    target_date   DATE,
    sync_kind     TEXT         CHECK (sync_kind IN ('day','month','backfill')),
    started_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    finished_at   TIMESTAMPTZ,
    source        TEXT,                                       -- 'backfill' | 'daily-cron' | 'manual' | 'healing'
    /* 'partial' = rows were written but a trading showroom was missing from
       the closing snapshot. It is a real outcome, not a failure: without it
       the audit UPDATE throws and takes the whole ledger run down, which is
       exactly the case this table exists to record. Existing databases are
       widened by migrations/2026_09_12_ledger_partial_status.sql — this
       CREATE is IF NOT EXISTS and only shapes a fresh one. */
    status        TEXT         NOT NULL DEFAULT 'running'
                               CHECK (status IN ('running','success','failed','partial')),
    error         TEXT,
    rows_written  INTEGER                                     -- master rollup rows upserted
);
CREATE INDEX IF NOT EXISTS idx_ledger_sync_log_target
    ON analytics.ledger_sync_log (target_date, status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_sync_log_started
    ON analytics.ledger_sync_log (started_at DESC);

COMMENT ON TABLE analytics.ledger_sync_log IS
    'Audit log of each ledger build / healing run. Mirror of inventory.sync_log with rows_written column.';


-- ─── 4. analytics.ledger_system_flags ──────────────────────────────────
--   One-shot migration / backfill marker.  Identical shape to
--   inventory.system_flags / crm.system_flags.
CREATE TABLE IF NOT EXISTS analytics.ledger_system_flags (
    flag        TEXT         PRIMARY KEY,
    applied_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    note        TEXT
);

COMMENT ON TABLE analytics.ledger_system_flags IS
    'One-shot migration / backfill marker for the ledger pipeline. Mirror of inventory.system_flags.';


-- ─── 5. analytics.ledger_branch_day_sync ───────────────────────────────
--   Per-(ledger_date, _branch_id) completeness snapshot.  Refreshed
--   atomically inside the ledger build/heal services after the master
--   upsert but before COMMIT.  cats_count = number of main_category
--   rows actually written for this (date, branch) — should equal the
--   number of canonical slugs that had any activity.
CREATE TABLE IF NOT EXISTS analytics.ledger_branch_day_sync (
    ledger_date   DATE         NOT NULL,
    _branch_id    INTEGER      NOT NULL,
    cats_count    INTEGER      NOT NULL DEFAULT 0,
    last_sync_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_source   TEXT,
    PRIMARY KEY (ledger_date, _branch_id)
);
CREATE INDEX IF NOT EXISTS idx_ledger_bds_date
    ON analytics.ledger_branch_day_sync (ledger_date);
CREATE INDEX IF NOT EXISTS idx_ledger_bds_branch
    ON analytics.ledger_branch_day_sync (_branch_id);

COMMENT ON TABLE analytics.ledger_branch_day_sync IS
    'Per (ledger_date, _branch_id) completeness snapshot. Refreshed atomically by ledger build / heal. Read by Sync Health UI and detection cron.';


-- ─── 6. analytics.ledger_branch_heal_queue ─────────────────────────────
--   Auto-heal queue for missing per-branch per-day cells.  Identical
--   pattern + backoff ladder to inventory.branch_heal_queue.
--
--   IMPORTANT (caught by F1 in Phase 1): the column is `healed_rows`,
--   NOT `healed_rows_count`.  Keep parity with inventory.branch_heal_queue.
--
--   status:
--     pending — awaiting next attempt (next_attempt_at <= NOW())
--     healed  — re-build succeeded for this cell
--     stuck   — exhausted attempt_count cap
--
--   Backoff ladder: 10m → 30m → 1h → 2h → 6h → 12h → 24h → stuck.
CREATE TABLE IF NOT EXISTS analytics.ledger_branch_heal_queue (
    ledger_date          DATE         NOT NULL,
    _branch_id           INTEGER      NOT NULL,
    status               TEXT         NOT NULL DEFAULT 'pending'
                                      CHECK (status IN ('pending','healed','stuck')),
    attempt_count        INTEGER      NOT NULL DEFAULT 0,
    first_detected_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_attempt_at      TIMESTAMPTZ,
    next_attempt_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_error           TEXT,
    healed_at            TIMESTAMPTZ,
    healed_rows          INTEGER,
    PRIMARY KEY (ledger_date, _branch_id)
);
CREATE INDEX IF NOT EXISTS idx_ledger_heal_queue_due
    ON analytics.ledger_branch_heal_queue (next_attempt_at)
    WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_ledger_heal_queue_status
    ON analytics.ledger_branch_heal_queue (status, first_detected_at DESC);

COMMENT ON TABLE analytics.ledger_branch_heal_queue IS
    'Auto-heal queue. Populated by detection cron, drained by heal cron. Exponential backoff per (ledger_date, _branch_id) cell; 7+ attempts → stuck.';


-- ─── 7. analytics.ledger_anomaly_reviews ───────────────────────────────
--   Admin acknowledgement log for anomalous tag movement events
--   (unknown_out, orphan_sale, data_conflict, suspected_rename …).
--   Keyed on (ledger_date, _tag_id, event_type) so a single tag with
--   the same anomaly on multiple days can be reviewed independently.
CREATE TABLE IF NOT EXISTS analytics.ledger_anomaly_reviews (
    ledger_date    DATE         NOT NULL,
    _tag_id        VARCHAR(120) NOT NULL,
    event_type     TEXT         NOT NULL
                                CHECK (event_type IN (
                                    'arrival',
                                    'sale',
                                    'return',
                                    'transfer_in',
                                    'transfer_out',
                                    'same_day_churn',
                                    'unknown_out',
                                    'orphan_sale',
                                    'reclassify',
                                    'in_transit',
                                    'suspected_rename',
                                    'data_conflict'
                                )),
    reviewed_by    INTEGER,                                  -- soft FK → identity.admins.id / hr.employees.id
    reviewer_name  TEXT,                                     -- denormalised for display
    reviewed_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    note           TEXT,
    PRIMARY KEY (ledger_date, _tag_id, event_type)
);
CREATE INDEX IF NOT EXISTS idx_ledger_anomaly_reviews_date
    ON analytics.ledger_anomaly_reviews (ledger_date);
CREATE INDEX IF NOT EXISTS idx_ledger_anomaly_reviews_tag
    ON analytics.ledger_anomaly_reviews (_tag_id);
CREATE INDEX IF NOT EXISTS idx_ledger_anomaly_reviews_event_type
    ON analytics.ledger_anomaly_reviews (event_type);

COMMENT ON TABLE analytics.ledger_anomaly_reviews IS
    'Admin review log: marks (ledger_date, _tag_id, event_type) anomalies as acknowledged. One row per anomaly per tag per day.';


-- ─── 8. analytics.ledger_recon_failures ────────────────────────────────
--   Diagnostic table for rows where the identity equation failed
--   (recon_status IN ('WARN','FAIL')).  Keyed identically to the master
--   so we can quickly look up "why did this row warn?".  resolved_at +
--   resolution_note let admins close out a failure with an audit trail.
CREATE TABLE IF NOT EXISTS analytics.ledger_recon_failures (
    ledger_date         DATE          NOT NULL,
    _branch_id          INTEGER       NOT NULL,
    main_category       TEXT          NOT NULL
                                      CHECK (main_category IN (
                                          'gold-plain',
                                          'diamond-jewellery',
                                          'pjws',
                                          'others'
                                      )),
    recon_pcs_delta     INTEGER       NOT NULL,
    recon_weight_delta  NUMERIC(14,3) NOT NULL,
    detected_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    resolved_at         TIMESTAMPTZ,
    resolution_note     TEXT,
    PRIMARY KEY (ledger_date, _branch_id, main_category)
);
CREATE INDEX IF NOT EXISTS idx_ledger_recon_failures_date
    ON analytics.ledger_recon_failures (ledger_date);
CREATE INDEX IF NOT EXISTS idx_ledger_recon_failures_branch
    ON analytics.ledger_recon_failures (_branch_id);
CREATE INDEX IF NOT EXISTS idx_ledger_recon_failures_unresolved
    ON analytics.ledger_recon_failures (detected_at DESC)
    WHERE resolved_at IS NULL;

COMMENT ON TABLE analytics.ledger_recon_failures IS
    'Diagnostic table for rows where the identity equation failed (recon_status WARN/FAIL). Keyed identically to analytics.daily_stock_ledger. resolved_at + note for admin sign-off.';
