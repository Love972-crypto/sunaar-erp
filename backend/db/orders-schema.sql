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

-- ─── Financial-year tag (April–March) ──────────────────────────────────
--  Order NUMBERS repeat every FY (2026-27 #1, 2027-28 #1 …). The snapshot PK
--  stays (branch_code, order_id) — empirically FY-unique among currently-open
--  orders — but fulfilment records (which persist across years) key on
--  (fy_year, branch_code, order_id). fy_year is a plain nullable column here
--  (derived from order_date); the reconcile sets it going forward and this
--  one-time backfill fills existing rows. Keeping the PK unchanged means a
--  running old backend is never broken by this migration.
ALTER TABLE orders.advance_orders ADD COLUMN IF NOT EXISTS fy_year INTEGER;
UPDATE orders.advance_orders
   SET fy_year = CASE WHEN EXTRACT(MONTH FROM order_date) >= 4
                      THEN EXTRACT(YEAR FROM order_date)::int
                      ELSE EXTRACT(YEAR FROM order_date)::int - 1 END
 WHERE fy_year IS NULL AND order_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_adv_fy ON orders.advance_orders (fy_year);

/* ═══════════════════════════════════════════════════════════════════════
   FULFILMENT TRACKING — mutable workflow layered on the read-only snapshot.
   One fulfilment row per actioned order, keyed FY-safe. Never mutates the
   snapshot. State machine mirrors vendors.orders (see fulfilment.service.js).
   ═══════════════════════════════════════════════════════════════════════ */

-- ─── master: one lifecycle row per (fy_year, branch_code, order_id) ─────
CREATE TABLE IF NOT EXISTS orders.advance_fulfilment (
    id              BIGSERIAL PRIMARY KEY,
    fy_year         INTEGER     NOT NULL,
    branch_code     TEXT        NOT NULL,           -- booking branch (raw SP Branch)
    order_id        INTEGER     NOT NULL,           -- raw SP ORDERID
    order_no        TEXT,                            -- raw SP ORDERNO (display)
    cnno            TEXT,                            -- CN number (display)
    stage           TEXT        NOT NULL DEFAULT 'sent_to_vendor'
        CHECK (stage IN ('sent_to_vendor','confirmed_by_vendor','rejected_by_vendor',
                         'dispatched','received_at_ho','sent_to_showroom',
                         'received_at_showroom','delivered','cancelled')),
    vendor_id       INTEGER     REFERENCES vendors.accounts(id) ON DELETE RESTRICT,
    dest_branch_id  INTEGER     REFERENCES core.branches(id),   -- showroom to receive
    inventory_remark TEXT,
    vendor_remark   TEXT,
    -- immutable vendor-brief snapshot (source order row remains untouched)
    requested_category     VARCHAR(20),
    requested_product_name VARCHAR(180),
    gross_weight_min       NUMERIC(12,3),
    gross_weight_max       NUMERIC(12,3),
    net_weight_min         NUMERIC(12,3),
    net_weight_max         NUMERIC(12,3),
    gold_carat             VARCHAR(50),
    diamond_color          VARCHAR(50),
    diamond_clarity        VARCHAR(50),
    gold_color             VARCHAR(50),
    diamond_carat_min      NUMERIC(12,3),
    diamond_carat_max      NUMERIC(12,3),
    -- vendor-email delivery is independent from the committed assignment
    notification_status       VARCHAR(20),
    notification_attempted_at TIMESTAMPTZ,
    notification_sent_at      TIMESTAMPTZ,
    notification_error        TEXT,
    -- per-stage timestamps
    sent_at             TIMESTAMPTZ,
    confirmed_at        TIMESTAMPTZ,
    rejected_at         TIMESTAMPTZ,
    dispatched_at       TIMESTAMPTZ,
    ho_received_at      TIMESTAMPTZ,
    showroom_sent_at    TIMESTAMPTZ,
    showroom_received_at TIMESTAMPTZ,
    delivered_at        TIMESTAMPTZ,
    cancelled_at        TIMESTAMPTZ,
    -- who created (sent to vendor)
    created_by_type TEXT,                            -- 'admin' | 'employee'
    created_by_id   INTEGER,
    created_by_name TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (fy_year, branch_code, order_id)          -- one fulfilment per order
);
CREATE INDEX IF NOT EXISTS idx_ful_stage   ON orders.advance_fulfilment (stage);
CREATE INDEX IF NOT EXISTS idx_ful_vendor  ON orders.advance_fulfilment (vendor_id);
CREATE INDEX IF NOT EXISTS idx_ful_dest    ON orders.advance_fulfilment (dest_branch_id);
CREATE INDEX IF NOT EXISTS idx_ful_bcode   ON orders.advance_fulfilment (branch_code);

-- Additive/idempotent upgrade for databases created before vendor briefs.
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS requested_category     VARCHAR(20);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS requested_product_name VARCHAR(180);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS gross_weight_min       NUMERIC(12,3);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS gross_weight_max       NUMERIC(12,3);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS net_weight_min         NUMERIC(12,3);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS net_weight_max         NUMERIC(12,3);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS gold_carat             VARCHAR(50);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS diamond_color          VARCHAR(50);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS diamond_clarity        VARCHAR(50);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS gold_color             VARCHAR(50);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS diamond_carat_min      NUMERIC(12,3);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS diamond_carat_max      NUMERIC(12,3);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS notification_status       VARCHAR(20);
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS notification_attempted_at TIMESTAMPTZ;
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS notification_sent_at      TIMESTAMPTZ;
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS notification_error        TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'orders' AND c.conname = 'advance_fulfilment_brief_check'
    ) THEN
        ALTER TABLE orders.advance_fulfilment
        ADD CONSTRAINT advance_fulfilment_brief_check CHECK (
            requested_category IS NULL OR (
                requested_category IN ('pjws','gold_plain','diamond')
                AND requested_product_name IS NOT NULL AND BTRIM(requested_product_name) <> ''
                AND (gross_weight_min IS NULL OR gross_weight_min > 0)
                AND (gross_weight_max IS NULL OR gross_weight_max > 0)
                AND (net_weight_min IS NULL OR net_weight_min > 0)
                AND (net_weight_max IS NULL OR net_weight_max > 0)
                AND (diamond_carat_min IS NULL OR diamond_carat_min > 0)
                AND (diamond_carat_max IS NULL OR diamond_carat_max > 0)
                AND (gross_weight_min IS NULL OR gross_weight_max IS NULL OR gross_weight_min <= gross_weight_max)
                AND (net_weight_min IS NULL OR net_weight_max IS NULL OR net_weight_min <= net_weight_max)
                AND (diamond_carat_min IS NULL OR diamond_carat_max IS NULL OR diamond_carat_min <= diamond_carat_max)
                AND (
                    (requested_category = 'pjws'
                     AND gross_weight_min IS NOT NULL AND gross_weight_max IS NOT NULL
                     AND net_weight_min IS NOT NULL AND net_weight_max IS NOT NULL
                     AND gold_carat IS NULL AND diamond_color IS NULL AND diamond_clarity IS NULL
                     AND gold_color IS NULL AND diamond_carat_min IS NULL AND diamond_carat_max IS NULL)
                    OR
                    (requested_category = 'gold_plain'
                     AND gross_weight_min IS NULL AND gross_weight_max IS NULL
                     AND net_weight_min IS NOT NULL AND net_weight_max IS NOT NULL
                     AND gold_carat IS NULL AND diamond_color IS NULL AND diamond_clarity IS NULL
                     AND gold_color IS NULL AND diamond_carat_min IS NULL AND diamond_carat_max IS NULL)
                    OR
                    (requested_category = 'diamond'
                     AND gross_weight_min IS NULL AND gross_weight_max IS NULL
                     AND net_weight_min IS NULL AND net_weight_max IS NULL
                     AND BTRIM(COALESCE(gold_carat,'')) <> ''
                     AND BTRIM(COALESCE(diamond_color,'')) <> ''
                     AND BTRIM(COALESCE(diamond_clarity,'')) <> ''
                     AND BTRIM(COALESCE(gold_color,'')) <> ''
                     AND diamond_carat_min IS NOT NULL AND diamond_carat_max IS NOT NULL)
                )
            )
        ) NOT VALID;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'orders' AND c.conname = 'advance_fulfilment_notification_check'
    ) THEN
        ALTER TABLE orders.advance_fulfilment
        ADD CONSTRAINT advance_fulfilment_notification_check
        CHECK (notification_status IS NULL OR notification_status IN ('pending','sent','failed')) NOT VALID;
    END IF;
END $$;

-- Searchable, user-extensible Diamond brief masters. Selected text is copied
-- onto fulfilment, so historical orders never change with master maintenance.
CREATE TABLE IF NOT EXISTS orders.advance_order_spec_options (
    id              BIGSERIAL PRIMARY KEY,
    option_type     VARCHAR(30) NOT NULL
        CHECK (option_type IN ('gold_carat','diamond_color','diamond_clarity','gold_color')),
    value           VARCHAR(50) NOT NULL CHECK (BTRIM(value) <> ''),
    sort_order      INTEGER NOT NULL DEFAULT 0,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_by_type TEXT,
    created_by_id   INTEGER,
    created_by_name TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_adv_spec_option_value
    ON orders.advance_order_spec_options (option_type, LOWER(BTRIM(value)));
CREATE INDEX IF NOT EXISTS idx_adv_spec_option_active
    ON orders.advance_order_spec_options (option_type, is_active, sort_order);

-- Intentionally starts empty. Inventory users add the specification values
-- their jewellery house actually uses through the Vendor Brief dropdowns.

-- ─── ≤5 order photos (BYTEA, like vendors.product_photos) ──────────────
CREATE TABLE IF NOT EXISTS orders.fulfilment_photos (
    id              BIGSERIAL PRIMARY KEY,
    fulfilment_id   BIGINT      NOT NULL REFERENCES orders.advance_fulfilment(id) ON DELETE CASCADE,
    file_data       BYTEA       NOT NULL,
    mime_type       TEXT,
    file_size_bytes INTEGER,
    sort_order      INTEGER     NOT NULL DEFAULT 0,
    photo_kind      VARCHAR(20) NOT NULL DEFAULT 'upload'
        CHECK (photo_kind IN ('reference','upload')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE orders.fulfilment_photos ADD COLUMN IF NOT EXISTS photo_kind VARCHAR(20) NOT NULL DEFAULT 'upload';
CREATE INDEX IF NOT EXISTS idx_ful_photo_ful ON orders.fulfilment_photos (fulfilment_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ful_photo_reference
    ON orders.fulfilment_photos (fulfilment_id) WHERE photo_kind = 'reference';
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'orders' AND c.conname = 'fulfilment_photos_kind_check'
    ) THEN
        ALTER TABLE orders.fulfilment_photos
        ADD CONSTRAINT fulfilment_photos_kind_check
        CHECK (photo_kind IN ('reference','upload')) NOT VALID;
    END IF;
END $$;

-- ─── Tag IDs assigned at HO receiving + showroom-arrival detection ──────
CREATE TABLE IF NOT EXISTS orders.fulfilment_tags (
    id                  BIGSERIAL PRIMARY KEY,
    fulfilment_id       BIGINT   NOT NULL REFERENCES orders.advance_fulfilment(id) ON DELETE CASCADE,
    tag_id              TEXT     NOT NULL,
    entered_by_type     TEXT,
    entered_by_id       INTEGER,
    entered_by_name     TEXT,
    entered_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    arrival_snapshot_date DATE,                      -- from stock_snapshots join
    arrival_age_ho      INTEGER,                      -- AGE_HO at first branch appearance
    arrival_no_daydiff  BOOLEAN,                      -- AGE_HO = 0 (same-day, no day-difference)
    bm_confirmed_at     TIMESTAMPTZ,                  -- Branch Manager manual confirm
    UNIQUE (fulfilment_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_ful_tag_tag ON orders.fulfilment_tags (tag_id);

-- ─── audit trail / timeline (mirror vendors.product_status_history) ────
CREATE TABLE IF NOT EXISTS orders.fulfilment_history (
    id              BIGSERIAL PRIMARY KEY,
    fulfilment_id   BIGINT      NOT NULL REFERENCES orders.advance_fulfilment(id) ON DELETE CASCADE,
    event_type      TEXT,                            -- 'stage_change' | 'note' | 'tag_added' | ...
    from_stage      TEXT,
    to_stage        TEXT,
    actor_type      TEXT,                            -- 'admin'|'employee'|'vendor'|'system'
    actor_id        INTEGER,
    actor_name      TEXT,
    actor_role      TEXT,
    reason          TEXT,
    metadata_json   JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ful_hist_ful ON orders.fulfilment_history (fulfilment_id, created_at);

COMMENT ON TABLE orders.advance_fulfilment IS
    'Fulfilment lifecycle per advance order (FY-safe key). sent_to_vendor→confirmed→dispatched→received_at_ho→sent_to_showroom→received_at_showroom→delivered. Never mutates orders.advance_orders.';

-- >>> W9-06 advance-order closure (owner decision OQ-11, sixth batch)
/* ─── LATE CANCELLATION AND DIRECT COMPLETION ─────────────────────────
   A cancellation once the piece has left the vendor (dispatched, received
   at HO, sent to the showroom) records what happened to the physical piece:
   returned to the vendor, kept at HO, or moved to showroom stock, with the
   reference that proves it. An admin may mark an order done outside the
   workflow only with a receipt reference. The disposition and reference of
   the LATEST cancellation or direct completion are kept on the row (cleared
   when the order is sent again); every earlier one stays in
   orders.fulfilment_history.metadata_json with the tag list. Additive,
   nullable and idempotent; existing rows keep NULL. */
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS cancel_disposition           TEXT;
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS cancel_disposition_reference TEXT;
ALTER TABLE orders.advance_fulfilment ADD COLUMN IF NOT EXISTS done_receipt_reference       TEXT;

DO $w9_06$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'orders' AND c.conname = 'advance_fulfilment_cancel_disposition_check'
    ) THEN
        ALTER TABLE orders.advance_fulfilment
        ADD CONSTRAINT advance_fulfilment_cancel_disposition_check CHECK (
            (cancel_disposition IS NULL AND cancel_disposition_reference IS NULL)
            OR (cancel_disposition IN ('returned_to_vendor', 'retained_at_ho', 'moved_to_showroom_stock')
                AND cancel_disposition_reference IS NOT NULL
                AND char_length(BTRIM(cancel_disposition_reference)) BETWEEN 3 AND 200)
        ) NOT VALID;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'orders' AND c.conname = 'advance_fulfilment_done_receipt_reference_check'
    ) THEN
        ALTER TABLE orders.advance_fulfilment
        ADD CONSTRAINT advance_fulfilment_done_receipt_reference_check CHECK (
            done_receipt_reference IS NULL
            OR char_length(BTRIM(done_receipt_reference)) BETWEEN 3 AND 200
        ) NOT VALID;
    END IF;
END $w9_06$;
-- <<< W9-06 advance-order closure

/* ═══════════════════════════════════════════════════════════════════════
   ENRICHMENT — product / vendor / PHOTO detail from the richer open-order SP
   SP_PROORDERSTATUSREPORTS_AllBranchInHO.

   That SP carries what the snapshot SP does NOT: the ordered item's photo,
   the (order-book) vendor + vendor tag, weight-range, size, making %, tag id,
   delivery date and qty. But it OMITS customer name / mobile / CN / balance
   and has NO reliable ORDERID (only ORDERNO) — so it can never DRIVE the
   snapshot; it only DECORATES it. One row per currently-open
   (branch_code, order_no), joined to orders.advance_orders on
   (branch_code, order_no). The photo is stored as an optimized WebP in BYTEA
   (like vendors.product_photos) and re-encoded only when the source image
   changes (photo_src_hash guard) so the 20-min cron doesn't churn the blobs.
   ═══════════════════════════════════════════════════════════════════════ */
CREATE TABLE IF NOT EXISTS orders.advance_order_detail (
    id              BIGSERIAL   PRIMARY KEY,
    branch_code     TEXT        NOT NULL,           -- normalised SP "Branch"
    order_no        TEXT        NOT NULL,           -- SP ORDERNO (join key with advance_orders)
    _branch_id      INTEGER,                        -- resolved branches.id
    order_date      DATE,                           -- SP ORDERDATE (FY-disambiguation)
    customer_id     INTEGER,                        -- SP Customerid (cross-check only)
    src_vendor_name TEXT,                           -- SP VENDERNAME (order-book / suggested vendor)
    src_vendor_tag  TEXT,                           -- SP VENDERTAGNO
    product_name    TEXT,                           -- SP PRODUCTNAME
    weight_range    TEXT,                           -- SP WeightRange
    size            TEXT,                           -- SP SIZE
    making_per      NUMERIC(12,3),                  -- SP MAKINGPER
    tag_id_no       TEXT,                           -- SP TAGIDNO
    delivery_date   DATE,                           -- SP DELIVERYDATE
    qty             INTEGER,                        -- SP QTY
    goldrate        NUMERIC(18,2),                  -- SP GOLDRATE
    rate_freeze     BOOLEAN,                        -- SP GOLDRATEFROGEN yes/no
    total_order_wt  NUMERIC(18,3),                  -- SP TOTALORDERWT
    rso_name_raw    TEXT,                           -- SP RSONAME "MONIKA MEHTA-164"
    rso_name        TEXT,                           -- parsed name
    emp_code        TEXT,                           -- parsed emp code
    rso_key         TEXT,                           -- 'E:<code>' stable identity
    fy_year         INTEGER,                        -- FY from order_date (April–March)
    image_status    TEXT,                           -- SP IMAGESTATUS
    photo_data      BYTEA,                          -- optimized WebP (NULL if no image)
    photo_mime      TEXT,
    photo_size      INTEGER,
    photo_src_hash  TEXT,                           -- sha of source JPEG → skip re-encode
    raw_row         JSONB,                          -- full SP row minus IMAGE bytes
    status          TEXT        NOT NULL DEFAULT 'open',   -- open | closed
    first_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at       TIMESTAMPTZ,
    close_source    TEXT,                           -- 'dropped-off' | 'stale-absent'
    synced_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (branch_code, order_no)
);
-- Columns added after the table's first release (idempotent for the existing row set).
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS total_order_wt NUMERIC(18,3);
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS rso_name_raw   TEXT;
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS rso_name       TEXT;
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS emp_code       TEXT;
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS rso_key        TEXT;
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS fy_year        INTEGER;
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS status         TEXT NOT NULL DEFAULT 'open';
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS closed_at      TIMESTAMPTZ;
ALTER TABLE orders.advance_order_detail ADD COLUMN IF NOT EXISTS close_source   TEXT;

CREATE INDEX IF NOT EXISTS idx_aod_branch  ON orders.advance_order_detail (_branch_id);
CREATE INDEX IF NOT EXISTS idx_aod_bcode   ON orders.advance_order_detail (branch_code);
CREATE INDEX IF NOT EXISTS idx_aod_bno     ON orders.advance_order_detail (branch_code, order_no);
CREATE INDEX IF NOT EXISTS idx_aod_status  ON orders.advance_order_detail (status);
CREATE INDEX IF NOT EXISTS idx_aod_rsokey  ON orders.advance_order_detail (rso_key);
CREATE INDEX IF NOT EXISTS idx_aod_orderdt ON orders.advance_order_detail (order_date);

COMMENT ON TABLE orders.advance_order_detail IS
    'PRIMARY source for the Advance Orders board (2026-07-07: owner wants ONLY SP_PROORDERSTATUSREPORTS_AllBranchInHO). Product photo + vendor + size/making/delivery + RSO/weight, keyed (branch_code, order_no). Snapshot + open/closed lifecycle (guarded close). No customer name/mobile/CN/balance (the SP does not return them). Supersedes the old-SP-driven orders.advance_orders (now dormant).';
