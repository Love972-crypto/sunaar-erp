-- W11-01 (CRM-11). Reception register (walk-in visit) Excel import.
--
-- Owner decisions, 14-Sep-2026 (docs/implementation/OWNER_DECISIONS_2026-09-14.md):
--   OQ-04  approves crm.walkin_import_batches and crm.walkin_visits. Approval
--          covers local implementation; applying this file to production needs
--          separate deployment authorization.
--   OQ-03  one visit = showroom + visit date + mobile number, using the register
--          serial number when the sheet has one. Branch managers and above
--          upload for their own showrooms. Same-day and 7-day conversion are
--          reported separately.
--   Still open: the register's column meanings. No sample sheet exists, so every
--   import maps its own columns (receptionVisits.service.js VISIT_FIELDS, a
--   provisional column list) and the batch records the mapping it used.
--
-- crm.walkin_import_batches — one uploaded register file for one showroom.
--   staged     parsed and validated; staged_rows holds the rows to publish.
--   published  its rows were inserted in one transaction with
--              ON CONFLICT (visit_key) DO NOTHING; inserted_rows and
--              skipped_existing_rows say how many were new.
--   failed     a publish rolled back: nothing from the file was saved and the
--              staged rows are kept so the publish can be retried.
--   discarded  withdrawn before publishing.
--   Re-uploading a file that was already published makes a NEW batch (history
--   shows both); its publish inserts 0. Only one STAGED batch may exist per
--   showroom, file checksum and column mapping.
--
-- crm.walkin_visits — one reception visit.
--   visit_key       'v1|<branch_id>|<visit date>|m:<last 10 mobile digits>'
--                   plus '|s:<register serial>' when the import mapped a serial
--                   column. UNIQUE: a re-upload never duplicates a visit.
--                   The key alone differs between an upload that mapped the
--                   serial and one that did not, so the service also skips a
--                   row whose showroom + visit date + mobile is already held
--                   under the other identity rule (batch identity_rule), and
--                   publishes one showroom at a time (advisory lock). Uses
--                   idx_walkin_visits_branch_date.
--   visitor_mobile  TEXT exactly as written in the register (leading zeros
--                   kept); mobile_last10 is the identity digits.
--   customer_id     set only when the row carries an exact customer code of
--                   that showroom (crm.customers.cust_id); never guessed from
--                   the mobile number.
--   A visit is never updated after insert (trigger below), and no import ever
--   writes crm.customers.
--
-- Idempotent and schema-qualified: every object is created IF NOT EXISTS or
-- replaced, and every CHECK and trigger is dropped and re-added, so a re-run is
-- a no-op. Needs core.branches (schema.sql) and crm.customers (crm-schema.sql).
BEGIN;

CREATE TABLE IF NOT EXISTS crm.walkin_import_batches (
    id                         BIGSERIAL   PRIMARY KEY,
    branch_id                  INTEGER     NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    file_name                  TEXT        NOT NULL,
    file_sha256                TEXT        NOT NULL,
    file_bytes                 INTEGER     NOT NULL,
    sheet_name                 TEXT,
    header_row                 INTEGER,
    mode                       TEXT        NOT NULL DEFAULT 'incremental',
    contract_version           TEXT        NOT NULL,
    column_mapping             JSONB       NOT NULL,
    mapping_sha256             TEXT        NOT NULL,
    identity_rule              TEXT        NOT NULL,   -- CHECKs are (re)applied below
    status                     TEXT        NOT NULL DEFAULT 'staged',
    total_rows                 INTEGER     NOT NULL,
    valid_rows                 INTEGER     NOT NULL,   -- distinct valid visits staged
    error_rows                 INTEGER     NOT NULL,
    warning_rows               INTEGER     NOT NULL,
    duplicate_in_file          INTEGER     NOT NULL,
    already_imported_at_stage  INTEGER     NOT NULL,
    customer_linked_rows       INTEGER     NOT NULL,
    first_visit_date           DATE,
    last_visit_date            DATE,
    staged_rows                JSONB,
    row_issues                 JSONB       NOT NULL DEFAULT '[]'::jsonb,
    issues_total               INTEGER     NOT NULL DEFAULT 0,
    inserted_rows              INTEGER,
    skipped_existing_rows      INTEGER,
    linked_inserted_rows       INTEGER,
    uploaded_by_type           TEXT        NOT NULL,
    uploaded_by_id             INTEGER     NOT NULL,
    uploaded_by_name           TEXT,
    uploaded_by_role           TEXT,
    stage_request_key          TEXT        NOT NULL,
    stage_request_fingerprint  TEXT        NOT NULL,
    publish_request_key        TEXT,
    published_by_type          TEXT,
    published_by_id            INTEGER,
    published_by_name          TEXT,
    published_by_role          TEXT,
    publish_attempts           INTEGER     NOT NULL DEFAULT 0,
    failure_code               TEXT,
    discarded_by_type          TEXT,
    discarded_by_id            INTEGER,
    discarded_by_name          TEXT,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    published_at               TIMESTAMPTZ,
    failed_at                  TIMESTAMPTZ,
    discarded_at               TIMESTAMPTZ
);

/* One request key, one staging: a retry of the same upload replays it. */
CREATE UNIQUE INDEX IF NOT EXISTS ux_walkin_import_batches_stage_request
    ON crm.walkin_import_batches (stage_request_key);
/* One publish key, one batch. */
CREATE UNIQUE INDEX IF NOT EXISTS ux_walkin_import_batches_publish_request
    ON crm.walkin_import_batches (publish_request_key) WHERE publish_request_key IS NOT NULL;
/* At most one open staging of the same file with the same column mapping per
   showroom. Published, failed and discarded batches of that file may repeat:
   the history keeps every upload. */
CREATE UNIQUE INDEX IF NOT EXISTS ux_walkin_import_batches_open_staging
    ON crm.walkin_import_batches (branch_id, file_sha256, mapping_sha256) WHERE status = 'staged';
/* Import history per showroom, newest first. */
CREATE INDEX IF NOT EXISTS idx_walkin_import_batches_history
    ON crm.walkin_import_batches (branch_id, created_at DESC, id DESC);
/* Per-showroom import coverage of a period (published batches only). */
CREATE INDEX IF NOT EXISTS idx_walkin_import_batches_coverage
    ON crm.walkin_import_batches (branch_id, first_visit_date, last_visit_date) WHERE status = 'published';

ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_status_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_status_check
    CHECK (status IN ('staged','published','failed','discarded'));
ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_mode_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_mode_check
    CHECK (mode = 'incremental');
ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_identity_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_identity_check
    CHECK (identity_rule IN ('showroom_date_mobile','showroom_date_mobile_serial'));
ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_file_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_file_check
    CHECK (length(file_name) BETWEEN 1 AND 200 AND file_sha256 ~ '^[0-9a-f]{64}$' AND mapping_sha256 ~ '^[0-9a-f]{64}$'
       AND file_bytes > 0 AND jsonb_typeof(column_mapping) = 'object');
ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_counts_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_counts_check
    CHECK (total_rows >= 0 AND valid_rows >= 0 AND error_rows >= 0 AND warning_rows >= 0 AND duplicate_in_file >= 0
       AND already_imported_at_stage >= 0 AND customer_linked_rows >= 0 AND issues_total >= 0 AND publish_attempts >= 0
       AND valid_rows + error_rows + duplicate_in_file = total_rows
       AND already_imported_at_stage <= valid_rows AND customer_linked_rows <= valid_rows
       AND (inserted_rows IS NULL OR (inserted_rows >= 0 AND skipped_existing_rows >= 0
            AND inserted_rows + skipped_existing_rows = valid_rows)));
ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_dates_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_dates_check
    CHECK ((first_visit_date IS NULL) = (last_visit_date IS NULL) AND (first_visit_date IS NULL OR first_visit_date <= last_visit_date));
/* People only: HTTP sessions are admin or employee accounts. */
ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_actor_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_actor_check
    CHECK (uploaded_by_type IN ('admin','employee') AND uploaded_by_id > 0
       AND (published_by_type IS NULL OR (published_by_type IN ('admin','employee') AND published_by_id > 0))
       AND (discarded_by_type IS NULL OR (discarded_by_type IN ('admin','employee') AND discarded_by_id > 0)));
ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_request_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_request_check
    CHECK (stage_request_key ~ '^[A-Za-z0-9_-]{16,100}$' AND stage_request_fingerprint ~ '^[0-9a-f]{64}$'
       AND (publish_request_key IS NULL OR publish_request_key ~ '^[A-Za-z0-9_-]{16,100}$'));
/* Each status carries exactly its own evidence: staged and failed batches keep
   the rows to publish; a published batch has its counts, key and time; a
   discarded batch has its time and nothing left to publish. */
ALTER TABLE crm.walkin_import_batches DROP CONSTRAINT IF EXISTS walkin_import_batches_state_check;
ALTER TABLE crm.walkin_import_batches ADD CONSTRAINT walkin_import_batches_state_check
    CHECK ((status IN ('staged','failed')) = (staged_rows IS NOT NULL)
       AND (status = 'published') = (published_at IS NOT NULL AND inserted_rows IS NOT NULL AND publish_request_key IS NOT NULL)
       AND (status = 'discarded') = (discarded_at IS NOT NULL)
       AND (status <> 'failed' OR failed_at IS NOT NULL)
       AND (staged_rows IS NULL OR jsonb_typeof(staged_rows) = 'array'));

COMMENT ON TABLE crm.walkin_import_batches IS
    'Reception register uploads (W11-01, OQ-03/OQ-04): one file for one showroom, staged then published. Every upload stays in the history; a re-upload of a published file publishes 0 new visits.';

CREATE TABLE IF NOT EXISTS crm.walkin_visits (
    id               BIGSERIAL   PRIMARY KEY,
    branch_id        INTEGER     NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    visit_key        TEXT        NOT NULL,
    visit_date       DATE        NOT NULL,
    visit_at         TIMESTAMPTZ,
    source_serial    TEXT,
    visitor_name     TEXT,
    visitor_mobile   TEXT,
    mobile_last10    TEXT,
    customer_code    TEXT,
    customer_id      BIGINT      REFERENCES crm.customers(id) ON DELETE RESTRICT,
    outcome          TEXT,
    batch_id         BIGINT      NOT NULL REFERENCES crm.walkin_import_batches(id) ON DELETE RESTRICT,
    source_row       INTEGER     NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

/* The visit identity: a re-upload inserts nothing it already holds. */
CREATE UNIQUE INDEX IF NOT EXISTS ux_walkin_visits_visit_key
    ON crm.walkin_visits (visit_key);
/* Period reads per showroom (metrics, coverage). */
CREATE INDEX IF NOT EXISTS idx_walkin_visits_branch_date
    ON crm.walkin_visits (branch_id, visit_date);
/* Visits linked to a customer, for conversion. */
CREATE INDEX IF NOT EXISTS idx_walkin_visits_customer
    ON crm.walkin_visits (customer_id, visit_date) WHERE customer_id IS NOT NULL;
/* The rows one batch added. */
CREATE INDEX IF NOT EXISTS idx_walkin_visits_batch
    ON crm.walkin_visits (batch_id);

ALTER TABLE crm.walkin_visits DROP CONSTRAINT IF EXISTS walkin_visits_key_check;
ALTER TABLE crm.walkin_visits ADD CONSTRAINT walkin_visits_key_check
    CHECK (length(visit_key) BETWEEN 1 AND 300 AND visit_key LIKE 'v1|%');
/* A visit is identified by a mobile number, a register serial, or both. */
ALTER TABLE crm.walkin_visits DROP CONSTRAINT IF EXISTS walkin_visits_identity_check;
ALTER TABLE crm.walkin_visits ADD CONSTRAINT walkin_visits_identity_check
    CHECK ((mobile_last10 IS NULL OR mobile_last10 ~ '^[0-9]{10}$') AND (mobile_last10 IS NOT NULL OR source_serial IS NOT NULL));
ALTER TABLE crm.walkin_visits DROP CONSTRAINT IF EXISTS walkin_visits_text_check;
ALTER TABLE crm.walkin_visits ADD CONSTRAINT walkin_visits_text_check
    CHECK ((source_serial IS NULL OR length(source_serial) BETWEEN 1 AND 50)
       AND (visitor_name IS NULL OR length(visitor_name) BETWEEN 1 AND 200)
       AND (visitor_mobile IS NULL OR length(visitor_mobile) BETWEEN 1 AND 40)
       AND (customer_code IS NULL OR length(customer_code) BETWEEN 1 AND 60)
       AND (outcome IS NULL OR length(outcome) BETWEEN 1 AND 500)
       AND source_row > 0);
/* A customer link exists only where the register named an exact customer code. */
ALTER TABLE crm.walkin_visits DROP CONSTRAINT IF EXISTS walkin_visits_customer_check;
ALTER TABLE crm.walkin_visits ADD CONSTRAINT walkin_visits_customer_check
    CHECK (customer_id IS NULL OR customer_code IS NOT NULL);

COMMENT ON TABLE crm.walkin_visits IS
    'Reception register visits (W11-01, OQ-03/OQ-04). visit_key = showroom + visit date + mobile (+ register serial when mapped) is unique; a visit already held under the other identity rule is not imported again; visits are never updated after insert.';

CREATE OR REPLACE FUNCTION crm.reject_walkin_visit_update()
RETURNS trigger LANGUAGE plpgsql AS $walkin_visit$
BEGIN
    RAISE EXCEPTION 'Reception visits are never updated. A re-upload skips visits that already exist.' USING ERRCODE = '55000';
END;
$walkin_visit$;
DROP TRIGGER IF EXISTS walkin_visits_no_update ON crm.walkin_visits;
CREATE TRIGGER walkin_visits_no_update BEFORE UPDATE ON crm.walkin_visits
    FOR EACH ROW EXECUTE FUNCTION crm.reject_walkin_visit_update();

COMMIT;
