-- ════════════════════════════════════════════════════════════════════════
--   Sunaar The Jeweller ERP   |   Vendor Module Schema (v1)
-- ════════════════════════════════════════════════════════════════════════
--   Schema home: `vendors` (created in 00-schemas.sql)
--
--   Tables:
--     vendors.accounts             — vendor credentials + profile
--     vendors.source_vendor_mappings — source sales name → portal account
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
-- `main_categories` is the set of canonical category slugs the vendor
-- supplies. Values MUST come from the canonical four — kept identical to
-- core.categories.main_category and sales.transactions._main_category so
-- vendor / catalog / sales analytics all join cleanly on the same key:
--     'gold-plain' | 'diamond-jewellery' | 'pjws' | 'others'
-- Phase A (2026-05-26) migration aligned vendors.products.master_category
-- to these same slugs; legacy 'diamond'/'antique' were rewritten.
CREATE TABLE IF NOT EXISTS vendors.accounts (
    id               SERIAL PRIMARY KEY,
    vendor_name      VARCHAR(180) NOT NULL,
    contact_person   VARCHAR(120) NOT NULL,
    email            VARCHAR(180) UNIQUE NOT NULL,
    mobile           VARCHAR(20)  UNIQUE NOT NULL,
    password_hash    VARCHAR(255) NOT NULL,
    is_active        BOOLEAN      NOT NULL DEFAULT TRUE,
    last_login_at    TIMESTAMPTZ,
    session_version  INTEGER      NOT NULL DEFAULT 0,
    main_categories  TEXT[]       NOT NULL DEFAULT ARRAY[]::TEXT[],
    -- Who created/edited this vendor (admin or employee actor)
    created_by_type  VARCHAR(10)  CHECK (created_by_type IN ('admin', 'employee')),
    created_by_id    INTEGER,
    updated_by_type  VARCHAR(10)  CHECK (updated_by_type IN ('admin', 'employee', 'vendor')),
    updated_by_id    INTEGER,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
-- Back-compat for pre-Phase-A databases that already have vendors.accounts.
ALTER TABLE vendors.accounts
    ADD COLUMN IF NOT EXISTS main_categories TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX IF NOT EXISTS idx_vendors_email_lc ON vendors.accounts (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_vendors_mobile   ON vendors.accounts (mobile);
CREATE INDEX IF NOT EXISTS idx_vendors_active   ON vendors.accounts (is_active, created_at DESC);

-- ─── SOURCE VENDOR MAPPINGS  (sales source → portal account) ───────────
-- Sales feeds identify a vendor by free-form text while the portal routes
-- orders by vendors.accounts.id. Keep that resolution explicit and audited;
-- never guess a portal recipient from a fuzzy name match at order time.
CREATE TABLE IF NOT EXISTS vendors.source_vendor_mappings (
    id                       BIGSERIAL PRIMARY KEY,
    source_system            VARCHAR(80) NOT NULL,
    raw_vendor_name          TEXT        NOT NULL,
    normalized_vendor_name   TEXT        NOT NULL,
    vendor_id                INTEGER     NOT NULL REFERENCES vendors.accounts(id) ON DELETE RESTRICT,
    is_active                BOOLEAN     NOT NULL DEFAULT TRUE,
    created_by_type          VARCHAR(10) CHECK (created_by_type IN ('admin', 'employee', 'system')),
    created_by_id            INTEGER,
    created_by_name          TEXT,
    updated_by_type          VARCHAR(10) CHECK (updated_by_type IN ('admin', 'employee', 'system')),
    updated_by_id            INTEGER,
    updated_by_name          TEXT,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT source_vendor_mappings_source_not_blank
        CHECK (NULLIF(BTRIM(source_system), '') IS NOT NULL),
    CONSTRAINT source_vendor_mappings_raw_name_not_blank
        CHECK (NULLIF(BTRIM(raw_vendor_name), '') IS NOT NULL),
    CONSTRAINT source_vendor_mappings_normalized_name_not_blank
        CHECK (
            NULLIF(BTRIM(normalized_vendor_name), '') IS NOT NULL
            AND normalized_vendor_name = UPPER(BTRIM(normalized_vendor_name))
        ),
    CONSTRAINT source_vendor_mappings_normalized_key_unique
        UNIQUE (source_system, normalized_vendor_name)
);
CREATE INDEX IF NOT EXISTS idx_source_vendor_mappings_vendor
    ON vendors.source_vendor_mappings (vendor_id, is_active);

-- ─── PRODUCTS  (vendor-uploaded jewellery items) ────────────────────────
-- master_category uses the four canonical slugs (aligned 2026-05-26 Phase A):
--   'gold-plain' | 'diamond-jewellery' | 'pjws' | 'others'
-- These match sales.transactions._main_category and core.categories.main_category
-- so vendor catalog rows join cleanly to sales + stock analytics.
CREATE TABLE IF NOT EXISTS vendors.products (
    id              SERIAL PRIMARY KEY,
    vendor_id       INTEGER       NOT NULL REFERENCES vendors.accounts(id) ON DELETE CASCADE,
    vendor_tag_id   VARCHAR(80)   NOT NULL,
    name            VARCHAR(180)  NOT NULL,
    master_category VARCHAR(20)   NOT NULL
                    CHECK (master_category IN ('gold-plain', 'diamond-jewellery', 'pjws', 'others')),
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
    -- Diamond-jewellery products MUST have a carat value; non-diamond may leave it NULL
    CHECK (master_category <> 'diamond-jewellery' OR (diamond_carat IS NOT NULL AND diamond_carat > 0))
);
CREATE INDEX IF NOT EXISTS idx_vp_vendor_status  ON vendors.products (vendor_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vp_status_created ON vendors.products (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vp_category       ON vendors.products (master_category, status, created_at DESC);

/* Vendor-reported availability: zero is out of stock, omission is unknown.
   Historical values from the former DEFAULT 1 require separate review. */
ALTER TABLE vendors.products
    ADD COLUMN IF NOT EXISTS stock_pcs INTEGER;
ALTER TABLE vendors.products ALTER COLUMN stock_pcs DROP DEFAULT;
ALTER TABLE vendors.products DROP CONSTRAINT IF EXISTS vp_stock_pcs_positive;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.check_constraints
         WHERE constraint_schema = 'vendors'
           AND constraint_name   = 'vp_stock_pcs_nonnegative'
    ) THEN
        ALTER TABLE vendors.products
            ADD CONSTRAINT vp_stock_pcs_nonnegative CHECK (stock_pcs >= 0);
    END IF;
END $$;

/* Diamond extras: color grade (D-M), clarity grade (FL..I3),
   total diamond piece count, and combined coloured-stone carat
   weight (rubies / emeralds / sapphires set alongside diamonds).
   Antique extras: stone weight in grams (gemstones embedded in
   the piece — separate from gold net weight). All nullable for
   back-compat with rows uploaded before these columns existed. */
ALTER TABLE vendors.products
    ADD COLUMN IF NOT EXISTS diamond_color       VARCHAR(8),
    ADD COLUMN IF NOT EXISTS diamond_clarity     VARCHAR(8),
    ADD COLUMN IF NOT EXISTS diamond_pcs         INTEGER,
    ADD COLUMN IF NOT EXISTS stone_weight        NUMERIC(12,3),
    ADD COLUMN IF NOT EXISTS color_stones_carat  NUMERIC(12,3);
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.check_constraints
         WHERE constraint_schema = 'vendors'
           AND constraint_name   = 'vp_diamond_pcs_positive'
    ) THEN
        ALTER TABLE vendors.products
            ADD CONSTRAINT vp_diamond_pcs_positive
            CHECK (diamond_pcs IS NULL OR diamond_pcs > 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.check_constraints
         WHERE constraint_schema = 'vendors'
           AND constraint_name   = 'vp_stone_weight_positive'
    ) THEN
        ALTER TABLE vendors.products
            ADD CONSTRAINT vp_stone_weight_positive
            CHECK (stone_weight IS NULL OR stone_weight > 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.check_constraints
         WHERE constraint_schema = 'vendors'
           AND constraint_name   = 'vp_color_stones_carat_positive'
    ) THEN
        ALTER TABLE vendors.products
            ADD CONSTRAINT vp_color_stones_carat_positive
            CHECK (color_stones_carat IS NULL OR color_stones_carat > 0);
    END IF;
END $$;

-- ─── PRODUCT PHOTOS  (multiple photos per product) ──────────────────────
-- Photo BYTES live in `file_data` (BYTEA) — single source of truth, ships
-- with every backup, identical on local + VPS. `file_path` is kept as a
-- logical reference like `db/<vendor>/<product>/img-<N>.webp` for new
-- rows (NOT a real disk path) and as the legacy relative path for old
-- rows uploaded before the BYTEA migration. The serve route at
-- /api/photos/:id reads `file_data` first and falls back to disk when
-- `file_data IS NULL` (legacy rows that haven't been backfilled yet).
CREATE TABLE IF NOT EXISTS vendors.product_photos (
    id              SERIAL PRIMARY KEY,
    product_id      INTEGER      NOT NULL REFERENCES vendors.products(id) ON DELETE CASCADE,
    file_path       VARCHAR(500) NOT NULL,                  -- logical ref (db/...) or legacy disk path
    mime_type       VARCHAR(60)  NOT NULL,                  -- e.g. 'image/webp'
    file_size       INTEGER      NOT NULL,                  -- legacy on-disk size (kept for back-compat)
    sort_order      INTEGER      NOT NULL DEFAULT 0,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    -- BYTEA storage (Phase: photos-to-DB, 2026-05-26):
    file_data       BYTEA,                                  -- the actual image bytes (NULL on legacy rows)
    file_size_bytes INTEGER                                 -- length of file_data (mirror of LENGTH(file_data))
);
-- ALTER fallbacks so existing DBs pick up the new columns idempotently.
ALTER TABLE vendors.product_photos
    ADD COLUMN IF NOT EXISTS file_data       BYTEA,
    ADD COLUMN IF NOT EXISTS file_size_bytes INTEGER;
CREATE INDEX IF NOT EXISTS idx_vpp_product ON vendors.product_photos (product_id, sort_order, id);
-- Fast filter for "which rows still need backfilling from disk".
CREATE INDEX IF NOT EXISTS idx_vpp_data_present
    ON vendors.product_photos ((file_data IS NOT NULL));

-- ─── ORDERS  (catalog / sold-piece replacement → vendor) ────────────────
CREATE TABLE IF NOT EXISTS vendors.orders (
    id                SERIAL PRIMARY KEY,
    order_no          VARCHAR(40) UNIQUE NOT NULL,
    vendor_id         INTEGER     NOT NULL REFERENCES vendors.accounts(id) ON DELETE RESTRICT,
    order_type        VARCHAR(20) NOT NULL DEFAULT 'catalog',
    source_batch_id   UUID,
    status            VARCHAR(30) NOT NULL DEFAULT 'draft_cart'
                      CHECK (status IN ('draft_cart','pending_approval','sent_to_vendor',
                                        'confirmed_by_vendor','dispatched','rejected_by_vendor',
                                        'rejected_by_approver','cancelled_by_manager','completed')),
    vendor_instructions TEXT,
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

-- Branch that requested the vendor order. Existing rows may be NULL from
-- pre-branch-scoped orders; all branch-scoped staff orders set this.
ALTER TABLE vendors.orders
    ADD COLUMN IF NOT EXISTS branch_id INTEGER,
    ADD COLUMN IF NOT EXISTS order_type VARCHAR(20) NOT NULL DEFAULT 'catalog',
    ADD COLUMN IF NOT EXISTS source_batch_id UUID,
    ADD COLUMN IF NOT EXISTS vendor_instructions TEXT;

/* Early replacement rows stored the vendor-facing instruction in the
   generic manager_remarks field. Preserve it before later lifecycle remarks
   (for example cancellation) use that legacy field for another purpose. */
UPDATE vendors.orders
   SET vendor_instructions = manager_remarks
 WHERE order_type = 'replacement'
   AND vendor_instructions IS NULL
   AND NULLIF(BTRIM(manager_remarks), '') IS NOT NULL;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint
         WHERE conname = 'vendors_orders_branch_id_fkey'
           AND conrelid = 'vendors.orders'::regclass
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_branch_id_fkey
            FOREIGN KEY (branch_id) REFERENCES core.branches(id) ON DELETE RESTRICT;
    END IF;
    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint
         WHERE conname = 'vendors_orders_order_type_check'
           AND conrelid = 'vendors.orders'::regclass
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_order_type_check
            CHECK (order_type IN ('catalog', 'replacement'));
    END IF;
END $$;
/* ─── Showroom approval gate (2026-09) ──────────────────────────────────
   Orders raised by a showroom role (manager / branch_manager /
   floor_manager) land in 'pending_approval' and only reach the vendor once
   an admin or inventory user approves. Rejection is terminal and carries a
   required reason.

   submitted_at doubles as the durable "this order went through approval"
   marker: appendBranchScope keys off it so an approver keeps sight of a
   showroom's order even when that branch is not in their own branch_ids.

   approved_by_* records whoever DECIDED — approve or reject. There is no
   approved_at on purpose: the decision time is sent_at when approved and
   rejected_at when rejected, and status tells the two apart. */
ALTER TABLE vendors.orders
    ADD COLUMN IF NOT EXISTS submitted_at     TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS approved_by_type VARCHAR(10),
    ADD COLUMN IF NOT EXISTS approved_by_id   INTEGER,
    ADD COLUMN IF NOT EXISTS approval_reason  TEXT,
    ADD COLUMN IF NOT EXISTS dispatched_at    TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS dispatch_reference TEXT,
    ADD COLUMN IF NOT EXISTS dispatched_by_type VARCHAR(10),
    ADD COLUMN IF NOT EXISTS dispatched_by_id INTEGER;

DO $vo_approval$
BEGIN
    /* The inline CHECK from CREATE TABLE is auto-named orders_status_check;
       a previous run of this block leaves vendors_orders_status_check. Drop
       whichever exists, then re-add under the stable name. Guarded on the
       definition so a boot migrate on an already-widened DB skips the
       ACCESS EXCLUSIVE lock and the full re-validation scan. Skip only when
       the live check already names pending_approval, rejected_by_approver
       AND dispatched — otherwise this file used to leave a pre-dispatch
       list in place and the service's list/export SELECTs 500'd. */
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'vendors.orders'::regclass
           AND contype  = 'c'
           AND conname  = 'vendors_orders_status_check'
           AND pg_get_constraintdef(oid) LIKE '%pending_approval%'
           AND pg_get_constraintdef(oid) LIKE '%rejected_by_approver%'
           AND pg_get_constraintdef(oid) LIKE '%dispatched%'
    ) THEN
        ALTER TABLE vendors.orders DROP CONSTRAINT IF EXISTS orders_status_check;
        ALTER TABLE vendors.orders DROP CONSTRAINT IF EXISTS vendors_orders_status_check;
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_status_check
            CHECK (status IN ('draft_cart','pending_approval','sent_to_vendor',
                              'confirmed_by_vendor','dispatched','rejected_by_vendor',
                              'rejected_by_approver','cancelled_by_manager','completed'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname  = 'vendors_orders_approved_by_type_check'
           AND conrelid = 'vendors.orders'::regclass
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_approved_by_type_check
            CHECK (approved_by_type IS NULL OR approved_by_type IN ('admin','employee'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'vendors.orders'::regclass
           AND conname  = 'vendors_orders_dispatched_by_type_check'
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_dispatched_by_type_check
            CHECK (dispatched_by_type IS NULL OR dispatched_by_type IN ('admin','employee','vendor'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'vendors.orders'::regclass
           AND conname  = 'vendors_orders_dispatch_recorded_check'
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_dispatch_recorded_check
            CHECK ((dispatch_reference IS NULL OR BTRIM(dispatch_reference) <> '')
               AND (status <> 'dispatched' OR (dispatched_at IS NOT NULL AND dispatch_reference IS NOT NULL)));
    END IF;
END
$vo_approval$;

/* The approval queue and its sidebar badge both hit exactly this predicate.
   Partial, so it only ever holds live pending rows — the COUNT is an
   index-only scan. Ordering matches listOrders (created_at DESC, id DESC). */
CREATE INDEX IF NOT EXISTS idx_vo_pending_approval
    ON vendors.orders (created_at DESC, id DESC)
    WHERE status = 'pending_approval';

/* In-transit ageing (dispatch to receipt) reads exactly this predicate. */
CREATE INDEX IF NOT EXISTS idx_vo_dispatched
    ON vendors.orders (dispatched_at)
    WHERE status = 'dispatched';

CREATE INDEX IF NOT EXISTS idx_vo_branch_created ON vendors.orders (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vo_type_created
    ON vendors.orders (order_type, created_at DESC);
-- One What Is Sold action batch may create one replacement order per
-- vendor + branch group. This boundary makes retries idempotent while
-- still permitting the same batch to span more than one branch.
CREATE UNIQUE INDEX IF NOT EXISTS idx_vo_replacement_source_group
    ON vendors.orders (source_batch_id, vendor_id, COALESCE(branch_id, 0))
    WHERE order_type = 'replacement' AND source_batch_id IS NOT NULL;

UPDATE vendors.orders o
   SET branch_id = e.branch_id
  FROM hr.employees e
 WHERE o.branch_id IS NULL
   AND o.created_by_type = 'employee'
   AND o.created_by_id = e.id
   AND e.branch_id IS NOT NULL;

-- ─── ORDER ITEMS  (with snapshot for historical integrity) ─────────────
-- Snapshot fields freeze the product data at the moment it was added to
-- the cart. Even if the vendor later edits the product, the order shows
-- what was actually ordered.
CREATE TABLE IF NOT EXISTS vendors.order_items (
    id                         SERIAL PRIMARY KEY,
    order_id                   INTEGER       NOT NULL REFERENCES vendors.orders(id)   ON DELETE CASCADE,
    product_id                 INTEGER       REFERENCES vendors.products(id) ON DELETE RESTRICT,
    source_line_key            TEXT,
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

/* Manager-specified order quantity per line item. Defaults to 1 so
   pre-quantity rows behave the same way they used to. */
ALTER TABLE vendors.order_items
    ALTER COLUMN product_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS source_line_key TEXT;
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.check_constraints
         WHERE constraint_schema = 'vendors'
           AND constraint_name   = 'voi_quantity_positive'
    ) THEN
        ALTER TABLE vendors.order_items
            ADD CONSTRAINT voi_quantity_positive CHECK (quantity > 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint
         WHERE conname = 'voi_product_or_source_line_required'
           AND conrelid = 'vendors.order_items'::regclass
    ) THEN
        ALTER TABLE vendors.order_items
            ADD CONSTRAINT voi_product_or_source_line_required
            CHECK (
                product_id IS NOT NULL
                OR NULLIF(BTRIM(source_line_key), '') IS NOT NULL
            );
    END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS idx_voi_order_source_line
    ON vendors.order_items (order_id, source_line_key)
    WHERE source_line_key IS NOT NULL;

-- >>> W6-03 order line cancellation
/* ─── ORDER LINE CANCELLATION (W6-03) ──────────────────────────────────
   Per-line cancellation of the unreceived remainder. Additive and
   idempotent: cancelled_qty never exceeds the ordered quantity, and the
   metadata records who released the pieces and why. The order's norm
   capacity is released in inventory.order_commitments (cancelled_pcs);
   these columns are the ORDER's own record of what was dropped, so a line
   that never reached a commitment (a draft cart) still carries its history.

   W6-03 finalises pre-confirmation cancellation (draft_cart,
   pending_approval, sent_to_vendor). After the vendor has confirmed, the
   owner's OQ-10 policy applies; its request columns on vendors.orders and
   the line's vendor reference live in the W8-02 block below. */
ALTER TABLE vendors.order_items
    ADD COLUMN IF NOT EXISTS cancelled_qty     INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cancel_reason     TEXT,
    ADD COLUMN IF NOT EXISTS cancelled_by_type VARCHAR(10),
    ADD COLUMN IF NOT EXISTS cancelled_by_id   INTEGER,
    ADD COLUMN IF NOT EXISTS cancelled_at      TIMESTAMPTZ;
DO $voi_cancel$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'voi_cancelled_qty_within_quantity'
           AND conrelid = 'vendors.order_items'::regclass
    ) THEN
        ALTER TABLE vendors.order_items
            ADD CONSTRAINT voi_cancelled_qty_within_quantity
            CHECK (cancelled_qty >= 0 AND cancelled_qty <= quantity);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'voi_cancelled_by_type_check'
           AND conrelid = 'vendors.order_items'::regclass
    ) THEN
        ALTER TABLE vendors.order_items
            ADD CONSTRAINT voi_cancelled_by_type_check
            CHECK (cancelled_by_type IS NULL OR cancelled_by_type IN ('admin', 'employee'));
    END IF;
END
$voi_cancel$;
/* "Which lines still owe pieces" is the question every cancellation, receipt
   and exception read asks; partial so it only ever holds open lines. */
CREATE INDEX IF NOT EXISTS idx_voi_order_open
    ON vendors.order_items (order_id)
    WHERE cancelled_qty < quantity;
-- <<< W6-03 order line cancellation

-- >>> W8-02 post-confirmation cancellation
/* ─── CANCELLATION AFTER VENDOR CONFIRMATION (W8-02, owner OQ-10) ──────
   Once the vendor has confirmed (confirmed_by_vendor, dispatched or
   completed), inventory or admin finalise a cancellation with the vendor's
   reference and a reason. There is no vendor acceptance step. Only the
   unreceived remainder is released, and received pieces keep their history.

   A showroom user, or an approver still waiting for the vendor's
   reference, records a cancellation REQUEST. A request is not final: the
   order's commitments do not move until inventory or admin accept it (with
   the vendor reference) or decline it. One order holds at most one pending
   request. The four columns below are that request, and the service clears
   all four when it is decided (the CHECK below enforces three of them). Every request and decision is also kept
   in audit.stock_order_events, so clearing the columns loses no history.

   cancellation_request JSONB shape:
     { lines: [{ line_id, name, vendor_product_code, quantity,
                 remaining_at_request }],
       all_eligible, reason, requested_by_name, ineligible: [...] }

   cancel_vendor_reference is the vendor's reference (credit note, e-mail
   or call reference) behind the line's latest post-confirmation
   cancellation. Pre-confirmation withdrawals leave it NULL. */
ALTER TABLE vendors.orders
    ADD COLUMN IF NOT EXISTS cancellation_requested_at      TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancellation_requested_by_type VARCHAR(10),
    ADD COLUMN IF NOT EXISTS cancellation_requested_by_id   INTEGER,
    ADD COLUMN IF NOT EXISTS cancellation_request           JSONB;
ALTER TABLE vendors.order_items
    ADD COLUMN IF NOT EXISTS cancel_vendor_reference TEXT;
DO $vo_cancel_request$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'vendors_orders_cancellation_requested_by_type_check'
           AND conrelid = 'vendors.orders'::regclass
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_cancellation_requested_by_type_check
            CHECK (cancellation_requested_by_type IS NULL
                OR cancellation_requested_by_type IN ('admin', 'employee'));
    END IF;
    /* A request is its JSON, its time and its requester type together, or
       none of the three: a half-written request would show as pending with
       nothing to decide. cancellation_requested_by_id is not part of this
       check; the service always writes it with the request and clears it
       with the other three. */
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'vendors_orders_cancellation_request_shape_check'
           AND conrelid = 'vendors.orders'::regclass
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_cancellation_request_shape_check
            CHECK ((cancellation_request IS NULL) = (cancellation_requested_at IS NULL)
               AND (cancellation_request IS NULL) = (cancellation_requested_by_type IS NULL)
               AND (cancellation_request IS NULL OR jsonb_typeof(cancellation_request) = 'object'));
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'voi_cancel_vendor_reference_not_blank'
           AND conrelid = 'vendors.order_items'::regclass
    ) THEN
        ALTER TABLE vendors.order_items
            ADD CONSTRAINT voi_cancel_vendor_reference_not_blank
            CHECK (cancel_vendor_reference IS NULL OR BTRIM(cancel_vendor_reference) <> '');
    END IF;
END
$vo_cancel_request$;
/* The approvers' "cancellations waiting for a decision" read; partial, so
   it only ever holds orders with a pending request. */
CREATE INDEX IF NOT EXISTS idx_vo_cancellation_requested
    ON vendors.orders (cancellation_requested_at)
    WHERE cancellation_requested_at IS NOT NULL;
-- <<< W8-02 post-confirmation cancellation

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

-- ─── PRODUCT STATUS HISTORY  (full audit trail per product) ───────────
-- Mirrors vendors.order_status_history shape exactly. Every product
-- transition (created, submitted, approved, rejected, deleted_by_staff,
-- unpublished, restored, photo_added, photo_removed, edited) is
-- recorded with the actor + an optional reason / metadata blob so the
-- product timeline can be reconstructed without inferring from
-- timestamps. Used by Phase 4 timeline UI and the admin review queue.
CREATE TABLE IF NOT EXISTS vendors.product_status_history (
    id              BIGSERIAL PRIMARY KEY,
    product_id      INTEGER     NOT NULL REFERENCES vendors.products(id) ON DELETE CASCADE,
    event_type      VARCHAR(30) NOT NULL,  -- 'created','submitted','approved','rejected','deleted_by_staff','unpublished','restored','photo_added','photo_removed','edited'
    from_status     VARCHAR(20),
    to_status       VARCHAR(20),
    actor_type      VARCHAR(10) NOT NULL CHECK (actor_type IN ('admin','employee','vendor','system')),
    actor_id        INTEGER,
    actor_name      VARCHAR(180),
    actor_role      VARCHAR(30),           -- 'super_admin'|'admin'|'inventory'|'vendor'|... — for richer UI
    reason          TEXT,                  -- rejection/deletion reason
    metadata_json   JSONB,                 -- e.g. {"photo_id":42}, {"field":"price","old":"100","new":"120"}
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vpsh_product_time ON vendors.product_status_history (product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vpsh_event ON vendors.product_status_history (event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_vpsh_actor ON vendors.product_status_history (actor_type, actor_id);

-- Free-form admin remark stored on the product itself (kept in addition
-- to the immutable history row above — convenient for "what was the
-- most recent reason" lookups without joining history).
ALTER TABLE vendors.products ADD COLUMN IF NOT EXISTS review_reason TEXT;
