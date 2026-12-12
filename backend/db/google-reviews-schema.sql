/* ───────────────────────────────────────────────────────────────────────
   Google Reviews schema — showroom Google-review exports.

   Source: owner-maintained Excel export (one row per review):
     Date | Showroom Code | Name | Comment | Reply | Rating | RSO NAme | Emp Code

   Loaded by scripts/import-google-reviews.js (idempotent upsert) — manual
   runs only, never from cron/boot (pool-management rule).

   Conventions follow crm.customers:
     - branch_id INTEGER FK → core.branches(id) (rename-stable key); the
       sheet's code is kept as branch_code_snapshot for audit.
     - RSO tracked by emp code: rso_emp_code INTEGER + rso_name TEXT.
     - raw_row JSONB keeps the full sheet row for forward-compat.
     - UNIQUE (branch_id, review_ts, customer_name) → re-imports update
       in place (reply/rating edits flow in, no duplicates).
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS google_reviews;

CREATE TABLE IF NOT EXISTS google_reviews.reviews (
    id                   BIGSERIAL    PRIMARY KEY,

    -- Identity
    branch_id            INTEGER      NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    review_ts            TIMESTAMPTZ  NOT NULL,             -- sheet "Date" (ISO, µs precision)
    customer_name        TEXT         NOT NULL DEFAULT '',  -- sheet "Name" ('' so the UNIQUE key never sees NULL)

    -- Review body
    comment              TEXT,
    reply                TEXT,

    -- Rating: parsed 1–5 for analytics + raw word for audit ("FIVE")
    rating               SMALLINT     CHECK (rating BETWEEN 1 AND 5),
    rating_raw           TEXT,

    -- Sales rep (emp-code system, same as crm/sales)
    rso_name             TEXT,                              -- AI best-guess / sheet name ("Anu")
    rso_emp_code         INTEGER,                           -- 185 (manual map → real employee)

    -- RSO assignment (manual, from the Google Reviews console). The AI puts a
    -- best-guess name in rso_name; an admin/manager maps it to a real employee
    -- by setting rso_emp_code. The canonical name is JOINed live from
    -- hr.employees at read time (renames flow through). A branch_manager/manager
    -- may set it ONCE per review (rso_manager_locked flips true); admins/
    -- super_admins are unlimited.
    rso_assigned_by      TEXT,                              -- email of who mapped it
    rso_assigned_at      TIMESTAMPTZ,
    rso_manager_locked   BOOLEAN      NOT NULL DEFAULT FALSE,

    -- Audit / debug
    branch_code_snapshot TEXT,                              -- "CHK" as it appeared in the file

    -- Sync metadata
    first_synced_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_synced_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_source          TEXT,                              -- import file name
    raw_row              JSONB,

    UNIQUE (branch_id, review_ts, customer_name)
);

-- RSO-assignment columns for tables created before this feature (idempotent).
ALTER TABLE google_reviews.reviews ADD COLUMN IF NOT EXISTS rso_assigned_by    TEXT;
ALTER TABLE google_reviews.reviews ADD COLUMN IF NOT EXISTS rso_assigned_at    TIMESTAMPTZ;
ALTER TABLE google_reviews.reviews ADD COLUMN IF NOT EXISTS rso_manager_locked BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_greviews_branch   ON google_reviews.reviews (branch_id);
CREATE INDEX IF NOT EXISTS idx_greviews_ts       ON google_reviews.reviews (review_ts DESC);
CREATE INDEX IF NOT EXISTS idx_greviews_rso      ON google_reviews.reviews (rso_emp_code);
CREATE INDEX IF NOT EXISTS idx_greviews_rating   ON google_reviews.reviews (rating);
CREATE INDEX IF NOT EXISTS idx_greviews_name_lc  ON google_reviews.reviews (LOWER(customer_name));

-- ─── Import audit — one row per script run ─────────────────────────────
CREATE TABLE IF NOT EXISTS google_reviews.import_log (
    id            BIGSERIAL    PRIMARY KEY,
    imported_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    source_file   TEXT         NOT NULL,
    rows_in_file  INTEGER      NOT NULL DEFAULT 0,
    inserted      INTEGER      NOT NULL DEFAULT 0,
    updated       INTEGER      NOT NULL DEFAULT 0,
    skipped       INTEGER      NOT NULL DEFAULT 0,
    skipped_detail JSONB                                    -- { reason: count, samples: [...] }
);

/* ═══════════════════════════════════════════════════════════════════════
   n8n live-ingest path (replaces the old "save to Excel" step).

   Same philosophy as customer_reference.ingest_referral: n8n stays dumb.
   It calls ONE function with the raw review fields exactly as they come off
   the Google Business node (+ the AI-generated reply), and the database does
   every bit of the hard work — resolve the showroom code to a rename-stable
   branch_id, parse the timestamp, normalize the star rating ("FIVE" → 5),
   optionally enrich an RSO from the org master, and upsert duplicate-safe on
   (branch_id, review_ts, customer_name). Returns a JSONB receipt so n8n can
   branch on success / surface the error.

   n8n Postgres node → operation "Execute Query":
     SELECT google_reviews.ingest_review($1,$2,$3,$4,$5,$6,$7,$8,'n8n') AS receipt;
       $1 showroom code   (e.g. 'CHK')              -- HARD requirement
       $2 review_ts       (Google createTime, ISO)  -- HARD requirement
       $3 customer_name   (reviewer display name)
       $4 comment         (review text)             -- nullable
       $5 reply           (AI / posted reply)       -- nullable
       $6 rating          ('FIVE' or '5')           -- nullable
       $7 rso_name        (usually blank for Google reviews)
       $8 rso_emp_code    (usually blank for Google reviews)
   ═══════════════════════════════════════════════════════════════════════ */

-- Lenient timestamp parser: ISO 8601 from the Google API parses straight via
-- ::timestamptz; the Excel-style fallbacks mean a hand-edited row still loads.
-- Returns NULL on anything unparseable (caller treats NULL as a hard error).
CREATE OR REPLACE FUNCTION google_reviews.parse_flexible_ts(p TEXT)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql IMMUTABLE AS $fn$
BEGIN
    IF p IS NULL OR btrim(p) = '' THEN RETURN NULL; END IF;
    BEGIN RETURN p::timestamptz;                              EXCEPTION WHEN others THEN END;
    BEGIN RETURN to_timestamp(p, 'DD-Mon-YYYY HH24:MI:SS');   EXCEPTION WHEN others THEN END;
    BEGIN RETURN to_date(p, 'DD-Mon-YYYY')::timestamptz;      EXCEPTION WHEN others THEN END;
    BEGIN RETURN to_date(p, 'DD/MM/YYYY')::timestamptz;       EXCEPTION WHEN others THEN END;
    RETURN NULL;
END $fn$;

/* ─── RSO name → emp code (auto-match) ────────────────────────────────────
   n8n's AI usually gives only a first name ("Anu", "Ravi ji") and no emp
   code, and only reviews with rso_emp_code count for the RSO (scoring and
   the RSO's own view). match_rso maps that name to ONE active RSO
   (role 'user') of the review's own showroom, and never guesses:
     1. the whole name matches an RSO's full name, or
     2. a one-word name matches an RSO's first name,
   each only when exactly one RSO matches. No match or more than one → NULL,
   and the review stays in the "Unassigned" list for a manager to map.
   Comparison ignores case, punctuation and honorifics (Mr, Sir, Ji, Bhai…). */
CREATE OR REPLACE FUNCTION google_reviews.norm_person_name(p TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE AS $fn$
    SELECT NULLIF(array_to_string(ARRAY(
        SELECT t
          FROM unnest(regexp_split_to_array(
                   btrim(regexp_replace(lower(COALESCE(p, '')), '[^a-z]+', ' ', 'g')), ' '))
               WITH ORDINALITY AS u(t, n)
         WHERE t <> ''
           AND t NOT IN ('mr', 'mrs', 'ms', 'miss', 'sir', 'madam', 'mam', 'maam', 'maim',
                         'ji', 'bhai', 'didi', 'shri', 'sh', 'smt')
         ORDER BY n), ' '), '')
$fn$;

CREATE OR REPLACE FUNCTION google_reviews.match_rso(p_branch_id INTEGER, p_name TEXT)
RETURNS INTEGER LANGUAGE plpgsql STABLE AS $fn$
DECLARE
    v_name  TEXT := google_reviews.norm_person_name(p_name);
    v_codes INTEGER[];
BEGIN
    IF v_name IS NULL OR p_branch_id IS NULL THEN RETURN NULL; END IF;

    -- 1) Whole name.
    SELECT array_agg(DISTINCT e.emp_code::INTEGER) INTO v_codes
      FROM hr.employees e
     WHERE e.branch_id = p_branch_id AND e.is_active AND e.role = 'user'
       AND e.emp_code ~ '^[0-9]+$'
       AND google_reviews.norm_person_name(e.full_name) = v_name;
    IF cardinality(v_codes) = 1 THEN RETURN v_codes[1]; END IF;
    IF cardinality(v_codes) > 1 THEN RETURN NULL; END IF;   -- two RSOs with this name: a person decides

    -- 2) A one-word name against first names.
    IF position(' ' IN v_name) = 0 THEN
        SELECT array_agg(DISTINCT e.emp_code::INTEGER) INTO v_codes
          FROM hr.employees e
         WHERE e.branch_id = p_branch_id AND e.is_active AND e.role = 'user'
           AND e.emp_code ~ '^[0-9]+$'
           AND split_part(google_reviews.norm_person_name(e.full_name), ' ', 1) = v_name;
        IF cardinality(v_codes) = 1 THEN RETURN v_codes[1]; END IF;
    END IF;
    RETURN NULL;
END $fn$;

-- The one call n8n makes. Pass the review fields as text (plus an optional
-- source tag). Returns: { ok, action|error, ... }.
CREATE OR REPLACE FUNCTION google_reviews.ingest_review(
    p_showroom_code TEXT,
    p_review_ts     TEXT,
    p_customer_name TEXT,
    p_comment       TEXT,
    p_reply         TEXT,
    p_rating        TEXT,
    p_rso_name      TEXT DEFAULT NULL,
    p_rso_emp_code  TEXT DEFAULT NULL,
    p_source        TEXT DEFAULT 'n8n'
) RETURNS JSONB LANGUAGE plpgsql AS $fn$
DECLARE
    v_branch_id INTEGER;
    v_ts        TIMESTAMPTZ;
    v_name      TEXT;
    v_raw       TEXT;
    v_rating    SMALLINT;
    v_emp       INTEGER;
    v_rso_name  TEXT;
    v_match     TEXT;
    v_id        BIGINT;
    v_inserted  BOOLEAN;
BEGIN
    -- Showroom code → rename-stable branch_id (HARD requirement)
    SELECT id INTO v_branch_id
      FROM core.branches
     WHERE UPPER(code) = UPPER(btrim(COALESCE(p_showroom_code, '')));
    IF v_branch_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'unknown_showroom',
                                  'value', p_showroom_code);
    END IF;

    -- Review timestamp (ISO from Google; tolerant fallbacks for hand edits)
    v_ts := google_reviews.parse_flexible_ts(p_review_ts);
    IF v_ts IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'bad_review_ts', 'value', p_review_ts);
    END IF;

    -- '' (never NULL) so the UNIQUE (branch_id, review_ts, customer_name) key holds
    v_name := btrim(COALESCE(p_customer_name, ''));

    -- Rating: word (FIVE/FOUR/…) or numeric → 1–5; raw word kept for audit.
    -- Anything outside 1–5 stores a NULL rating (+ raw) to satisfy the CHECK.
    v_raw := NULLIF(btrim(COALESCE(p_rating, '')), '');
    v_rating := CASE lower(COALESCE(v_raw, ''))
        WHEN 'one'   THEN 1
        WHEN 'two'   THEN 2
        WHEN 'three' THEN 3
        WHEN 'four'  THEN 4
        WHEN 'five'  THEN 5
        ELSE NULLIF(regexp_replace(COALESCE(v_raw, ''), '\D', '', 'g'), '')::INTEGER
    END;
    IF v_rating IS NOT NULL AND v_rating NOT BETWEEN 1 AND 5 THEN
        v_rating := NULL;
    END IF;

    -- RSO is optional for Google reviews. If an emp code is supplied, prefer
    -- the org master name (hr.employees), else fall back to what was passed.
    v_emp := NULLIF(regexp_replace(COALESCE(p_rso_emp_code, ''), '\D', '', 'g'), '')::INTEGER;
    IF v_emp IS NOT NULL THEN
        v_match := 'emp_code';
        v_rso_name := COALESCE(
            (SELECT full_name FROM hr.employees WHERE emp_code = v_emp::TEXT),
            NULLIF(btrim(COALESCE(p_rso_name, '')), '')
        );
    ELSE
        -- No code: map the AI's name to the one RSO of this showroom it names.
        -- rso_name keeps the AI's own words; the assigned name is read live.
        v_emp := google_reviews.match_rso(v_branch_id, p_rso_name);
        IF v_emp IS NOT NULL THEN v_match := 'name'; END IF;
        v_rso_name := NULLIF(btrim(COALESCE(p_rso_name, '')), '');
    END IF;

    INSERT INTO google_reviews.reviews
        (branch_id, review_ts, customer_name, comment, reply,
         rating, rating_raw, rso_name, rso_emp_code,
         branch_code_snapshot, last_source, raw_row)
    VALUES (v_branch_id, v_ts, v_name,
            NULLIF(btrim(COALESCE(p_comment, '')), ''),
            NULLIF(btrim(COALESCE(p_reply, '')), ''),
            v_rating, v_raw, v_rso_name, v_emp,
            UPPER(btrim(p_showroom_code)), p_source,
            jsonb_build_object('showroom', p_showroom_code, 'review_ts', p_review_ts,
                               'customer_name', p_customer_name, 'comment', p_comment,
                               'reply', p_reply, 'rating', p_rating,
                               'rso_name', p_rso_name, 'rso_emp_code', p_rso_emp_code))
    -- A person's RSO decision outlives every re-sync (W9-01): once
    -- rso_assigned_at is set (googleReviews.service.js assignRso stamps it for
    -- an assign AND for an admin clear), the stored rso_emp_code / rso_name are
    -- kept. Not a bare COALESCE — that would repopulate a mapping an admin
    -- deliberately cleared. Reviews nobody has touched still take the synced RSO.
    ON CONFLICT (branch_id, review_ts, customer_name) DO UPDATE SET
        comment              = EXCLUDED.comment,
        reply                = EXCLUDED.reply,
        rating               = EXCLUDED.rating,
        rating_raw           = EXCLUDED.rating_raw,
        rso_name             = CASE WHEN google_reviews.reviews.rso_assigned_at IS NOT NULL
                                    THEN google_reviews.reviews.rso_name
                                    ELSE EXCLUDED.rso_name END,
        rso_emp_code         = CASE WHEN google_reviews.reviews.rso_assigned_at IS NOT NULL
                                    THEN google_reviews.reviews.rso_emp_code
                                    ELSE EXCLUDED.rso_emp_code END,
        branch_code_snapshot = EXCLUDED.branch_code_snapshot,
        last_synced_at       = NOW(),
        last_source          = EXCLUDED.last_source,
        raw_row              = EXCLUDED.raw_row
    RETURNING id, (xmax = 0) INTO v_id, v_inserted;

    RETURN jsonb_build_object(
        'ok', true,
        'action', CASE WHEN v_inserted THEN 'inserted' ELSE 'updated' END,
        'id', v_id, 'branch_id', v_branch_id, 'rating', v_rating, 'rso_name', v_rso_name,
        'rso_emp_code', v_emp, 'rso_match', v_match
    );
END $fn$;
