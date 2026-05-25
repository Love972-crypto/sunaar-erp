-- ════════════════════════════════════════════════════════════════════════
--   Sunaar The Jeweller ERP   |   Vendor Module Schema (v1)
-- ════════════════════════════════════════════════════════════════════════
--   Schema home: `vendors` (created in 00-schemas.sql)
--
--   Tables:
--     vendors.accounts             — vendor credentials + profile
--     vendors.products             — products uploaded by vendor
--     vendors.product_photos       — multiple photos per product
--     vendors.orders               — manager's vendor-product orders
--     vendors.order_items          — order line items WITH snapshot
--     vendors.order_status_history — full audit trail (who/when/what)
--     vendors.bulk_upload_logs     — bulk import audit
--
--   `vendor` is added to the connection search_path in config/db.js so
--   app code can use unqualified `accounts`, `products`, etc. DDL stays
--   schema-qualified per AGENTS.md rule #23.
-- ════════════════════════════════════════════════════════════════════════

-- ─── ACCOUNTS  (vendor credentials + profile) ───────────────────────────
CREATE TABLE IF NOT EXISTS vendors.accounts (
    id               SERIAL PRIMARY KEY,
    vendor_name      VARCHAR(180) NOT NULL,
    contact_person   VARCHAR(120) NOT NULL,
    email            VARCHAR(180) UNIQUE NOT NULL,
    mobile           VARCHAR(20)  UNIQUE NOT NULL,
    password_hash    VARCHAR(255) NOT NULL,
    is_active        BOOLEAN      NOT NULL DEFAULT TRUE,
    last_login_at    TIMESTAMPTZ,
    -- Who created/edited this vendor (admin or employee actor)
    created_by_type  VARCHAR(10)  CHECK (created_by_type IN ('admin', 'employee')),
    created_by_id    INTEGER,
    updated_by_type  VARCHAR(10)  CHECK (updated_by_type IN ('admin', 'employee', 'vendor')),
    updated_by_id    INTEGER,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vendors_email_lc ON vendors.accounts (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_vendors_mobile   ON vendors.accounts (mobile);
CREATE INDEX IF NOT EXISTS idx_vendors_active   ON vendors.accounts (is_active, created_at DESC);

-- ─── PRODUCTS  (vendor-uploaded jewellery items) ────────────────────────
CREATE TABLE IF NOT EXISTS vendors.products (
    id              SERIAL PRIMARY KEY,
    vendor_id       INTEGER       NOT NULL REFERENCES vendors.accounts(id) ON DELETE CASCADE,
    vendor_tag_id   VARCHAR(80)   NOT NULL,
    name            VARCHAR(180)  NOT NULL,
    master_category VARCHAR(20)   NOT NULL
                    CHECK (master_category IN ('gold-plain', 'diamond', 'antique')),
    gross_weight    NUMERIC(12,3) NOT NULL CHECK (gross_weight > 0),
    net_weight      NUMERIC(12,3) NOT NULL CHECK (net_weight    > 0),
    diamond_carat   NUMERIC(12,3),
    status          VARCHAR(20)   NOT NULL DEFAULT 'draft'
                    CHECK (status IN ('draft','submitted','under_review','approved','rejected','ordered','cancelled')),
    status_reason   TEXT,                       -- reject reason / cancel reason
    submitted_at    TIMESTAMPTZ,
    reviewed_at     TIMESTAMPTZ,
    reviewed_by_type VARCHAR(10)  CHECK (reviewed_by_type IN ('admin', 'employee')),
    reviewed_by_id   INTEGER,
    created_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    UNIQUE (vendor_id, vendor_tag_id),
    CHECK (net_weight <= gross_weight),
    -- Diamond products MUST have a carat value; non-diamond may leave it NULL
    CHECK (master_category <> 'diamond' OR (diamond_carat IS NOT NULL AND diamond_carat > 0))
);
CREATE INDEX IF NOT EXISTS idx_vp_vendor_status  ON vendors.products (vendor_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vp_status_created ON vendors.products (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vp_category       ON vendors.products (master_category, status, created_at DESC);

-- ─── PRODUCT PHOTOS  (multiple photos per product) ──────────────────────
-- Files stored at <UPLOAD_ROOT>/vendor-products/<vendor_id>/<product_id>/<file>.
-- `file_path` is RELATIVE so the upload root can move without DB updates.
CREATE TABLE IF NOT EXISTS vendors.product_photos (
    id           SERIAL PRIMARY KEY,
    product_id   INTEGER      NOT NULL REFERENCES vendors.products(id) ON DELETE CASCADE,
    file_path    VARCHAR(500) NOT NULL,
    mime_type    VARCHAR(60)  NOT NULL,
    file_size    INTEGER      NOT NULL,
    sort_order   INTEGER      NOT NULL DEFAULT 0,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vpp_product ON vendors.product_photos (product_id, sort_order, id);

-- ─── ORDERS  (manager → vendor orders) ──────────────────────────────────
CREATE TABLE IF NOT EXISTS vendors.orders (
    id                SERIAL PRIMARY KEY,
    order_no          VARCHAR(40) UNIQUE NOT NULL,
    vendor_id         INTEGER     NOT NULL REFERENCES vendors.accounts(id) ON DELETE RESTRICT,
    status            VARCHAR(30) NOT NULL DEFAULT 'draft_cart'
                      CHECK (status IN ('draft_cart','sent_to_vendor','confirmed_by_vendor',
                                        'rejected_by_vendor','cancelled_by_manager','completed')),
    manager_remarks   TEXT,
    vendor_remarks    TEXT,
    created_by_type   VARCHAR(10) CHECK (created_by_type IN ('admin', 'employee')),
    created_by_id     INTEGER,
    sent_at           TIMESTAMPTZ,
    confirmed_at      TIMESTAMPTZ,
    rejected_at       TIMESTAMPTZ,
    cancelled_at      TIMESTAMPTZ,
    completed_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vo_vendor_status  ON vendors.orders (vendor_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vo_status_created ON vendors.orders (status, created_at DESC);

-- ─── ORDER ITEMS  (with snapshot for historical integrity) ─────────────
-- Snapshot fields freeze the product data at the moment it was added to
-- the cart. Even if the vendor later edits the product, the order shows
-- what was actually ordered.
CREATE TABLE IF NOT EXISTS vendors.order_items (
    id                         SERIAL PRIMARY KEY,
    order_id                   INTEGER       NOT NULL REFERENCES vendors.orders(id)   ON DELETE CASCADE,
    product_id                 INTEGER       NOT NULL REFERENCES vendors.products(id) ON DELETE RESTRICT,
    snapshot_name              VARCHAR(180)  NOT NULL,
    snapshot_vendor_tag_id     VARCHAR(80)   NOT NULL,
    snapshot_master_category   VARCHAR(20)   NOT NULL,
    snapshot_gross_weight      NUMERIC(12,3) NOT NULL,
    snapshot_net_weight        NUMERIC(12,3) NOT NULL,
    snapshot_diamond_carat     NUMERIC(12,3),
    snapshot_primary_photo     VARCHAR(500),
    added_at                   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
    UNIQUE (order_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_voi_order   ON vendors.order_items (order_id);
CREATE INDEX IF NOT EXISTS idx_voi_product ON vendors.order_items (product_id);

-- ─── ORDER STATUS HISTORY  (full audit trail) ──────────────────────────
-- Every status transition is recorded with actor + remarks so the order
-- timeline can be reconstructed without inferring from timestamps.
CREATE TABLE IF NOT EXISTS vendors.order_status_history (
    id              BIGSERIAL PRIMARY KEY,
    order_id        INTEGER     NOT NULL REFERENCES vendors.orders(id) ON DELETE CASCADE,
    from_status     VARCHAR(30),
    to_status       VARCHAR(30) NOT NULL,
    actor_type      VARCHAR(10) NOT NULL CHECK (actor_type IN ('admin','employee','vendor','system')),
    actor_id        INTEGER,
    actor_name      VARCHAR(180),               -- denormalised so display survives user delete
    remarks         TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vosh_order_time ON vendors.order_status_history (order_id, created_at DESC);

-- ─── BULK UPLOAD LOGS  (per-file import audit) ─────────────────────────
CREATE TABLE IF NOT EXISTS vendors.bulk_upload_logs (
    id            SERIAL PRIMARY KEY,
    vendor_id     INTEGER      NOT NULL REFERENCES vendors.accounts(id) ON DELETE CASCADE,
    file_name     VARCHAR(255) NOT NULL,
    total_rows    INTEGER      NOT NULL DEFAULT 0,
    success_rows  INTEGER      NOT NULL DEFAULT 0,
    failed_rows   INTEGER      NOT NULL DEFAULT 0,
    errors_json   JSONB,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vbul_vendor ON vendors.bulk_upload_logs (vendor_id, created_at DESC);
