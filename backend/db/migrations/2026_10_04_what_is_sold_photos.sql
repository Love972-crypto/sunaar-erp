-- What Is Sold photos (owner request 4-Oct-2026, table approved by the owner).
--
-- Staff add up to five photos to a sold piece on the What Is Sold screen, and
-- the vendor sees them on the replacement order line that piece becomes.
--
-- A piece is keyed by its source_line_key: 'WIS-' + the first 32 hex digits
-- of sha256(sale date, showroom code, invoice no, normalised tag id), exactly
-- what buildReplacementLine (whatIsSold.service.js) computes and what a send
-- stores in vendors.order_items.source_line_key. So the photos need no link
-- table: an order line finds its piece's photos by that one key, before and
-- after the piece is sent, and on a re-sent order too. sale_date,
-- branch_code, invoice_no and normalized_tag_id repeat the key's parts so a
-- row can be read without recomputing the hash.
--
-- Bytes live in the database as WebP BYTEA, like vendors.product_photos and
-- orders.fulfilment_photos. The five-photo limit is enforced by the service
-- under a per-piece advisory lock, not by a constraint here.
--
-- No foreign key: a sold piece is a row of the mutable sales feed, not a row
-- of any table this one could reference.
--
-- Needs only the sales schema (sales-schema.sql). Apply before the code that
-- serves the photo endpoints; until then uploads and lists answer 409
-- STORAGE_NOT_CONFIGURED and order lines simply carry no piece photos.
-- Idempotent: safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS sales.what_is_sold_photos (
    id                BIGSERIAL   PRIMARY KEY,
    source_line_key   TEXT        NOT NULL,
    sale_date         DATE,
    branch_code       TEXT,
    invoice_no        TEXT,
    normalized_tag_id TEXT,
    file_data         BYTEA       NOT NULL,
    mime_type         TEXT        NOT NULL,
    file_size_bytes   INTEGER     NOT NULL,
    sort_order        INTEGER     NOT NULL DEFAULT 0,
    uploaded_by_type  TEXT,
    uploaded_by_id    INTEGER,
    uploaded_by_name  TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wis_photos_source_line
    ON sales.what_is_sold_photos (source_line_key, sort_order, id);

COMMENT ON TABLE sales.what_is_sold_photos IS
    'Photos staff add to a What Is Sold piece (at most 5 per piece, enforced by the service). '
    'source_line_key equals vendors.order_items.source_line_key of the replacement line the piece becomes.';

COMMIT;
