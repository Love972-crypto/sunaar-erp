/* ───────────────────────────────────────────────────────────────────────
   Customer Reference schema — the showroom referral register.

   Source: owner-maintained Excel register (one row per reference):
     Date | Showroom Code | Emp ID | Emp Name | Who gave the reference? |
     Referred Customer Name | Referred Customer Mobile

   Loaded by scripts/import-customer-references.js (idempotent upsert) —
   manual runs only, never from cron/boot (pool-management rule).

   OB-23 (owner decision 20-Sep-2026): the mobile rules here are NOT written
   out again. ingest_referral() calls crm.linkable_mobile() / crm.junk_mobile()
   (db/migrations/2026_09_26_shared_mobile_rule.sql, the SQL side of
   backend/src/services/mobileIdentity.service.js) for "is this number
   reachable", and crm.valid_mobile() (crm-schema.sql) for the separate Data
   Fill Rate rule. Apply that migration before this file.

   Conventions follow crm.customers:
     - branch_id INTEGER FK → core.branches(id) (rename-stable key); the
       sheet's code is kept as branch_code_snapshot for audit.
     - The sheet's "Emp ID/Emp Name" IS the RSO (emp-code system) → stored
       as rso_emp_code INTEGER NOT NULL + rso_name TEXT, same column names
       as everywhere else (standardized headers rule).
     - referred_mobile is REQUIRED (a reference without a callable number
       is not actionable) and normalized to digits-only by the importer.
     - UNIQUE (branch_id, ref_date, rso_emp_code, referred_mobile) →
       re-imports update names in place, no duplicates.
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS customer_reference;

CREATE TABLE IF NOT EXISTS customer_reference.referrals (
    id                   BIGSERIAL    PRIMARY KEY,

    -- Identity
    branch_id            INTEGER      NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT,
    ref_date             DATE         NOT NULL,             -- sheet "Date" (04-Jan-2026)
    rso_emp_code         INTEGER      NOT NULL,             -- sheet "Emp ID" (the RSO who logged it)
    referred_mobile      TEXT         NOT NULL,             -- digits-only (importer normalizes)

    -- People
    rso_name             TEXT,                              -- sheet "Emp Name"
    referrer_name        TEXT         NOT NULL DEFAULT '',  -- "Who gave the reference?"
    referred_name        TEXT         NOT NULL DEFAULT '',  -- "Referred Customer Name"

    -- Audit / debug
    branch_code_snapshot TEXT,                              -- "MMK" as it appeared in the file

    -- Sync metadata
    first_synced_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_synced_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_source          TEXT,                              -- import file name
    raw_row              JSONB,

    UNIQUE (branch_id, ref_date, rso_emp_code, referred_mobile)
);

CREATE INDEX IF NOT EXISTS idx_creference_branch  ON customer_reference.referrals (branch_id);
CREATE INDEX IF NOT EXISTS idx_creference_date    ON customer_reference.referrals (ref_date DESC);
CREATE INDEX IF NOT EXISTS idx_creference_rso     ON customer_reference.referrals (rso_emp_code);
CREATE INDEX IF NOT EXISTS idx_creference_mobile  ON customer_reference.referrals (referred_mobile);

-- ─── Import audit — one row per script run ─────────────────────────────
CREATE TABLE IF NOT EXISTS customer_reference.import_log (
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

   The whole point: n8n stays dumb. It calls ONE function with the raw
   form values exactly as the showroom RSO typed them, and the database
   does every bit of the hard work — resolve the showroom code to a
   rename-stable branch_id, enrich the RSO name from the org master
   (hr.employees, i.e. Organization → Users), normalize the mobile and
   date, and upsert duplicate-safe. The function returns a JSONB receipt
   so n8n can branch on success / show the error.
   ═══════════════════════════════════════════════════════════════════════ */

-- Lenient date parser: accepts ISO ('2026-01-04', full timestamps) AND
-- the old Excel style ('04-Jan-2026', '4 Jan 2026'). Returns NULL if it
-- can't make sense of the input (caller treats NULL as a hard error).
CREATE OR REPLACE FUNCTION customer_reference.parse_flexible_date(p TEXT)
RETURNS DATE LANGUAGE plpgsql IMMUTABLE AS $fn$
BEGIN
    IF p IS NULL OR btrim(p) = '' THEN RETURN NULL; END IF;
    BEGIN RETURN p::date;                       EXCEPTION WHEN others THEN END;
    BEGIN RETURN to_date(p, 'DD-Mon-YYYY');      EXCEPTION WHEN others THEN END;
    BEGIN RETURN to_date(p, 'FMDD Mon YYYY');     EXCEPTION WHEN others THEN END;
    BEGIN RETURN to_date(p, 'DD/MM/YYYY');        EXCEPTION WHEN others THEN END;
    RETURN NULL;
END $fn$;

-- The one call n8n makes. Pass the seven form values as text (plus an
-- optional source tag). Returns: { ok, action|error, ... }.
CREATE OR REPLACE FUNCTION customer_reference.ingest_referral(
    p_showroom_code TEXT,
    p_ref_date      TEXT,
    p_emp_code      TEXT,
    p_emp_name      TEXT,
    p_referrer      TEXT,
    p_referred_name TEXT,
    p_mobile        TEXT,
    p_source        TEXT DEFAULT 'n8n'
) RETURNS JSONB LANGUAGE plpgsql AS $fn$
DECLARE
    v_branch_id INTEGER;
    v_active    BOOLEAN;
    v_date      DATE;
    v_emp       INTEGER;
    v_mobile    TEXT;
    v_name      TEXT;
    v_id        BIGINT;
    v_inserted  BOOLEAN;
    v_dup       RECORD;
BEGIN
    -- Showroom code → rename-stable branch_id (HARD requirement)
    SELECT id, is_active INTO v_branch_id, v_active
      FROM core.branches
     WHERE UPPER(code) = UPPER(btrim(COALESCE(p_showroom_code, '')));
    IF v_branch_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'unknown_showroom',
                                  'value', p_showroom_code);
    END IF;
    -- A deactivated showroom takes no new work (owner decision, batch 7), and
    -- a referral is new work. Checked here, before any insert, so the n8n
    -- form, the in-app create (admins skip the service-level active check)
    -- and the bulk import (ingest_referral_bulk loops over this function)
    -- all refuse it. Existing referrals of a closed showroom stay as history.
    IF v_active IS FALSE THEN
        RETURN jsonb_build_object('ok', false, 'error', 'inactive_showroom',
                                  'value', p_showroom_code);
    END IF;

    v_date := customer_reference.parse_flexible_date(p_ref_date);
    IF v_date IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'bad_date', 'value', p_ref_date);
    END IF;

    v_emp := NULLIF(regexp_replace(COALESCE(p_emp_code, ''), '\D', '', 'g'), '')::INTEGER;
    IF v_emp IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'missing_emp_code', 'value', p_emp_code);
    END IF;

    -- OB-23 step 1 of the shared rule: normalise to the LAST 10 digits, so a
    -- number typed with a +91 prefix, spaces or dashes is the SAME lead as the
    -- plain one - and the "logged once" duplicate check further down really
    -- catches it, instead of storing a second 12-digit row for one person.
    -- right() returns the whole string when it is shorter than 10, so a short
    -- number still fails the format check below.
    v_mobile := right(regexp_replace(COALESCE(p_mobile, ''), '\D', '', 'g'), 10);
    -- OB-23 (owner decision 20-Sep-2026): a referral is a lead somebody will
    -- CALL, so "is this mobile reachable?" is exactly the shared question.
    -- This used to hand-write the Indian-mobile pattern and the repeated-digit
    -- loop, two of the three divergent copies of that rule; both come from the
    -- functions that own them (crm-schema.sql), which are the SQL side of
    -- backend/src/services/mobileIdentity.service.js.
    --   crm.linkable_mobile  10 digits starting 6-9, and not a placeholder
    --                        or a straight run. NEW behaviour: 1234567890
    --                        and 9876543210 were accepted as leads before.
    --   crm.valid_mobile     the separate Data Fill Rate rule (owner
    --                        2026-06-13): no digit repeated 6+ times.
    -- A placeholder now says so ('placeholder_mobile') instead of coming back
    -- as 'repeated_digit'; the number is refused either way.
    IF NOT crm.linkable_mobile(v_mobile) THEN
        RETURN jsonb_build_object('ok', false, 'value', p_mobile,
            'error', CASE WHEN crm.junk_mobile(v_mobile) THEN 'placeholder_mobile' ELSE 'invalid_mobile' END);
    END IF;
    IF NOT crm.valid_mobile(v_mobile) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'repeated_digit', 'value', p_mobile);
    END IF;

    -- Owner rule (2026-06-13): a referred mobile is logged ONCE. If this
    -- number is already a reference (ANY showroom / RSO / date), reject it
    -- so the same lead can't be referred twice. Single source of truth —
    -- the in-app form, n8n, and any other caller all inherit this block.
    SELECT r.ref_date, r.rso_emp_code, r.rso_name, b.code AS showroom_code
      INTO v_dup
      FROM customer_reference.referrals r
      JOIN core.branches b ON b.id = r.branch_id
     WHERE r.referred_mobile = v_mobile
     ORDER BY r.ref_date ASC, r.id ASC
     LIMIT 1;
    IF FOUND THEN
        RETURN jsonb_build_object(
            'ok', false, 'error', 'duplicate_mobile', 'value', v_mobile,
            'existing', jsonb_build_object(
                'ref_date',     v_dup.ref_date,
                'rso_emp_code', v_dup.rso_emp_code,
                'rso_name',     v_dup.rso_name,
                'showroom',     v_dup.showroom_code));
    END IF;

    -- RSO name: prefer the org master (hr.employees), fall back to what
    -- the form sent. So the stored name always matches Organization → Users
    -- when the emp code is a known user, and still records unknown reps.
    v_name := COALESCE(
        (SELECT full_name FROM hr.employees WHERE emp_code = v_emp::TEXT),
        NULLIF(btrim(p_emp_name), '')
    );

    INSERT INTO customer_reference.referrals
        (branch_id, ref_date, rso_emp_code, referred_mobile,
         rso_name, referrer_name, referred_name, branch_code_snapshot, last_source, raw_row)
    VALUES (v_branch_id, v_date, v_emp, v_mobile,
            v_name, btrim(COALESCE(p_referrer, '')), btrim(COALESCE(p_referred_name, '')),
            UPPER(btrim(p_showroom_code)), p_source,
            jsonb_build_object('showroom', p_showroom_code, 'date', p_ref_date,
                               'emp_code', p_emp_code, 'emp_name', p_emp_name,
                               'referrer', p_referrer, 'referred_name', p_referred_name,
                               'mobile', p_mobile))
    ON CONFLICT (branch_id, ref_date, rso_emp_code, referred_mobile) DO UPDATE SET
        rso_name             = EXCLUDED.rso_name,
        referrer_name        = EXCLUDED.referrer_name,
        referred_name        = EXCLUDED.referred_name,
        branch_code_snapshot = EXCLUDED.branch_code_snapshot,
        last_synced_at       = NOW(),
        last_source          = EXCLUDED.last_source,
        raw_row              = EXCLUDED.raw_row
    RETURNING id, (xmax = 0) INTO v_id, v_inserted;

    RETURN jsonb_build_object(
        'ok', true,
        'action', CASE WHEN v_inserted THEN 'inserted' ELSE 'updated' END,
        'id', v_id, 'branch_id', v_branch_id, 'rso_emp_code', v_emp,
        'rso_name', v_name
    );
END $fn$;

/* Dropdown sources for the n8n form (so the showroom + RSO pickers come
   straight from the org master, never hand-typed):
     SELECT * FROM customer_reference.v_showroom_options;
     SELECT * FROM customer_reference.v_rso_options;            -- all branches
     SELECT * FROM customer_reference.v_rso_options WHERE branch_id = $1;  -- one showroom
*/
CREATE OR REPLACE VIEW customer_reference.v_showroom_options AS
    SELECT id AS branch_id, code AS showroom_code, COALESCE(name, location) AS showroom_name
      FROM core.branches
     WHERE is_active
     ORDER BY code;

/* RSO = an employee on the 'user' role (Organization → Users). Managers /
   branch managers / inventory are NOT RSOs (owner 2026-06-13). Single-branch
   by nature, so the primary branch_id IS their showroom. */
CREATE OR REPLACE VIEW customer_reference.v_rso_options AS
    SELECT e.emp_code::INTEGER AS emp_code, e.full_name AS rso_name,
           e.role, e.branch_id, b.code AS showroom_code
      FROM hr.employees e
      JOIN core.branches b ON b.id = e.branch_id
     WHERE e.is_active AND e.role = 'user' AND e.emp_code ~ '^[0-9]+$'
     ORDER BY e.full_name;

/* ═══════════════════════════════════════════════════════════════════════
   BULK INGEST — process a whole uploaded sheet in ONE round-trip.

   The Excel import used to call ingest_referral() once per row from Node —
   over a remote DB that's N network round-trips, which the owner saw as a
   slow upload. This wraps the loop SERVER-SIDE: one call, one transaction,
   sequential — so the duplicate-mobile block still sees rows inserted
   earlier in the SAME file (intra-batch dedup works).

   Input: JSONB array of
     {showroom, date, emp_code, emp_name, referrer, referred_name, mobile}
   Output: { inserted, updated, skipped, errors:[{idx, error, existing}] }
   (idx is 1-based position in the input array — Node maps it to the Excel
   row number.)
   ═══════════════════════════════════════════════════════════════════════ */
CREATE OR REPLACE FUNCTION customer_reference.ingest_referral_bulk(p_rows JSONB)
RETURNS JSONB LANGUAGE plpgsql AS $fn$
DECLARE
    rec        JSONB;
    res        JSONB;
    idx        INT := 0;
    v_inserted INT := 0;
    v_updated  INT := 0;
    v_skipped  INT := 0;
    v_errors   JSONB := '[]'::jsonb;
BEGIN
    FOR rec IN SELECT * FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb))
    LOOP
        idx := idx + 1;
        res := customer_reference.ingest_referral(
            rec->>'showroom', rec->>'date', rec->>'emp_code', rec->>'emp_name',
            rec->>'referrer', rec->>'referred_name', rec->>'mobile', 'import');
        IF (res->>'ok')::boolean THEN
            IF res->>'action' = 'updated' THEN v_updated := v_updated + 1;
            ELSE                                v_inserted := v_inserted + 1; END IF;
        ELSE
            v_skipped := v_skipped + 1;
            v_errors  := v_errors || jsonb_build_object(
                'idx', idx, 'error', res->>'error', 'existing', res->'existing');
        END IF;
    END LOOP;
    RETURN jsonb_build_object('inserted', v_inserted, 'updated', v_updated,
                              'skipped', v_skipped, 'errors', v_errors);
END $fn$;
