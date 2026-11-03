/* ───────────────────────────────────────────────────────────────────────
   targets schema — Target vs Achievement (Phase 1)

   Design: see /docs/target-vs-achievement.md
     · A "Monthly Scheme" (targets.schemes) is the per-month container.
       Admin copies last month → tweaks → Locks. Everything reads the
       locked scheme for the selected month, so monthly pattern/slab
       changes never need code.
     · 3 layers kept separate: TARGETS (this file, Phase 1),
       ACHIEVEMENT (computed live from sales.transactions), INCENTIVE
       (Phase 2) and SCORING (Phase 3) — added later, in this schema.

   `public` stays empty (AGENTS.md governance). All objects in `targets`.
   Idempotent (IF NOT EXISTS / ON CONFLICT) — safe to re-run via
   `npm run migrate` (db/migrate.js applies this on every boot-migrate).
   ─────────────────────────────────────────────────────────────────── */

CREATE SCHEMA IF NOT EXISTS targets;

-- ─── 1. Monthly scheme (the per-month container) ───────────────────────
CREATE TABLE IF NOT EXISTS targets.schemes (
    id           SERIAL PRIMARY KEY,
    period_month DATE        NOT NULL,            -- always first-of-month (e.g. 2026-06-01)
    title        TEXT,
    status       TEXT        NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft', 'locked')),
    copied_from  INTEGER     REFERENCES targets.schemes(id) ON DELETE SET NULL,
    locked_at    TIMESTAMPTZ,
    locked_by    TEXT,
    created_by   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (period_month)
);
CREATE INDEX IF NOT EXISTS idx_targets_schemes_month  ON targets.schemes (period_month);
CREATE INDEX IF NOT EXISTS idx_targets_schemes_status ON targets.schemes (status);
-- An untouched staff plan retains the legacy two gates; an explicitly saved
-- empty list remains empty, including when every slab list was cleared.
ALTER TABLE targets.schemes ADD COLUMN IF NOT EXISTS staff_incentive_gates_configured TEXT[] NOT NULL DEFAULT '{}';
-- From Nov 2026 a showroom's Target vs Achievement sale is Gold Plain +
-- Diamond + Antique / PJWS only. Others master categories listed here
-- (trimmed, upper case) are added back; empty = none (the default).
ALTER TABLE targets.schemes ADD COLUMN IF NOT EXISTS sale_included_others TEXT[] NOT NULL DEFAULT '{}';

-- ─── 2. Heads (the streams we set targets on) — config ─────────────────
--   Achievement source + category mapping live here so "antique" (which is
--   NOT a category slug) and future heads are adjustable without code.
--   category_filter shapes (JSONB):
--     null                                  → all categories (total Sale)
--     {"_main_category":"diamond-jewellery"}→ exact slug match
--     {"mastercat_ilike":"antique"}         → mastercat ILIKE '%antique%'
CREATE TABLE IF NOT EXISTS targets.heads (
    slug            TEXT PRIMARY KEY,
    label           TEXT    NOT NULL,
    source          TEXT    NOT NULL DEFAULT 'sales_transactions'
                    CHECK (source IN ('sales_transactions', 'external')),
    category_filter JSONB,
    value_basis     TEXT    NOT NULL DEFAULT 'net_sale'
                    CHECK (value_basis IN ('net_sale', 'collection')),
    sort_order      INTEGER NOT NULL DEFAULT 0,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE
);

--   antique == PJWS (owner: "Antique hi PJWS hain") → counted via _main_category='pjws'.
INSERT INTO targets.heads (slug, label, source, category_filter, value_basis, sort_order) VALUES
    ('sale',       'Sale',           'sales_transactions', NULL,                                            'net_sale',   1),
    ('diamond',    'Diamond',        'sales_transactions', '{"_main_category":"diamond-jewellery"}'::jsonb, 'net_sale',   2),
    ('antique',    'Antique / PJWS', 'sales_transactions', '{"_main_category":"pjws"}'::jsonb,              'net_sale',   3),
    ('kitty',      'Kitty',          'external',           NULL,                                            'collection', 4),
    ('collection', 'Collection',     'external',           NULL,                                            'collection', 5)
ON CONFLICT (slug) DO UPDATE
    SET label           = EXCLUDED.label,
        source          = EXCLUDED.source,
        category_filter = EXCLUDED.category_filter,
        value_basis     = EXCLUDED.value_basis,
        sort_order      = EXCLUDED.sort_order;

-- ─── 3. Store (showroom) targets ───────────────────────────────────────
--   Sale = single ₹ (absolute). Diamond / Antique-PJWS / Kitty may carry
--   MULTIPLE entries (tiers), each ₹ OR % of total sale — e.g. diamond 9%,
--   10%, 12.5%. `tier` distinguishes them. (Incentive is NOT here — Phase 2.)
--   method:
--     absolute             → param is the ₹ target (resolved_value = param)
--     ratio_of_total_sale  → param is a % of the store's Sale target
CREATE TABLE IF NOT EXISTS targets.store_targets (
    id             SERIAL PRIMARY KEY,
    scheme_id      INTEGER  NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    branch_id      INTEGER  NOT NULL REFERENCES core.branches(id),
    head_slug      TEXT     NOT NULL REFERENCES targets.heads(slug),
    tier           SMALLINT NOT NULL DEFAULT 1,         -- 1..n entries per head
    method         TEXT     NOT NULL DEFAULT 'absolute'
                   CHECK (method IN ('absolute', 'ratio_of_total_sale')),
    param          NUMERIC(16,4) NOT NULL DEFAULT 0,    -- ₹ amount OR ratio %
    resolved_value NUMERIC(16,2),                        -- target in ₹
    note           TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (scheme_id, branch_id, head_slug, tier)
);
CREATE INDEX IF NOT EXISTS idx_targets_store_scheme ON targets.store_targets (scheme_id);
CREATE INDEX IF NOT EXISTS idx_targets_store_branch ON targets.store_targets (branch_id);

/* If an earlier (single-tier) version of this table was already deployed,
   add `tier` and swap the unique constraint idempotently. */
ALTER TABLE targets.store_targets ADD COLUMN IF NOT EXISTS tier SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE targets.store_targets DROP CONSTRAINT IF EXISTS store_targets_scheme_id_branch_id_head_slug_key;
DO $store_uniq$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'targets.store_targets'::regclass
           AND conname  = 'store_targets_scheme_id_branch_id_head_slug_tier_key'
    ) THEN
        ALTER TABLE targets.store_targets
            ADD CONSTRAINT store_targets_scheme_id_branch_id_head_slug_tier_key
            UNIQUE (scheme_id, branch_id, head_slug, tier);
    END IF;
END
$store_uniq$;

-- ─── 4. RSO salary (entered per month, drives salary_multiple targets) ──
--   Salary lives in the scheme (NOT hr.employees) so the value used that
--   month is pinned to history and no payroll integration is needed.
--   IDENTITY = emp_code (rso_key = 'E:<code>'). branch_id = the RSO's
--   ASSIGNED branch (taken from hr.employees / user record), used only for
--   display + branch-manager scoping. ACHIEVEMENT is matched by emp_code
--   across ALL branches (owner: an RSO may move showroom mid-month).
CREATE TABLE IF NOT EXISTS targets.rso_salary (
    id         SERIAL PRIMARY KEY,
    scheme_id  INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    branch_id  INTEGER REFERENCES core.branches(id),  -- assigned branch (from employee record); NULL = unassigned
    rso_key    TEXT    NOT NULL,            -- 'E:<emp_code>' (emp_code is the stable identity)
    rso_name   TEXT    NOT NULL,
    emp_code   TEXT,                        -- the employee code
    salary     NUMERIC(14,2) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (scheme_id, rso_key)
);
CREATE INDEX IF NOT EXISTS idx_targets_rso_salary_scheme ON targets.rso_salary (scheme_id);
CREATE INDEX IF NOT EXISTS idx_targets_rso_salary_branch ON targets.rso_salary (branch_id);

/* Migrate an earlier (scheme,branch,rso_key) unique → (scheme,rso_key). */
ALTER TABLE targets.rso_salary DROP CONSTRAINT IF EXISTS rso_salary_scheme_id_branch_id_rso_key_key;
ALTER TABLE targets.rso_salary ALTER COLUMN branch_id DROP NOT NULL;
DO $rso_sal_uniq$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'targets.rso_salary'::regclass
           AND conname  = 'rso_salary_scheme_id_rso_key_key'
    ) THEN
        ALTER TABLE targets.rso_salary
            ADD CONSTRAINT rso_salary_scheme_id_rso_key_key UNIQUE (scheme_id, rso_key);
    END IF;
END
$rso_sal_uniq$;

-- ─── 5. RSO targets ────────────────────────────────────────────────────
--   method:
--     salary_multiple → resolved_value = (that RSO's salary) × multiple
--     absolute        → resolved_value = param
CREATE TABLE IF NOT EXISTS targets.rso_targets (
    id             SERIAL PRIMARY KEY,
    scheme_id      INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    rso_key        TEXT    NOT NULL,                    -- 'E:<emp_code>'
    head_slug      TEXT    NOT NULL REFERENCES targets.heads(slug),
    method         TEXT    NOT NULL DEFAULT 'salary_multiple'
                   CHECK (method IN ('salary_multiple', 'absolute')),
    multiple       NUMERIC(12,4),                       -- for salary_multiple (e.g. 6, 60, 167)
    param          NUMERIC(16,4),                       -- for absolute
    resolved_value NUMERIC(16,2),
    note           TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (scheme_id, rso_key, head_slug)
);
CREATE INDEX IF NOT EXISTS idx_targets_rso_scheme ON targets.rso_targets (scheme_id);

/* Migrate an earlier (scheme,branch,rso_key,head) unique → (scheme,rso_key,head). */
ALTER TABLE targets.rso_targets DROP CONSTRAINT IF EXISTS rso_targets_scheme_id_branch_id_rso_key_head_slug_key;
ALTER TABLE targets.rso_targets DROP COLUMN IF EXISTS branch_id;
DO $rso_tgt_uniq$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'targets.rso_targets'::regclass
           AND conname  = 'rso_targets_scheme_id_rso_key_head_slug_key'
    ) THEN
        ALTER TABLE targets.rso_targets
            ADD CONSTRAINT rso_targets_scheme_id_rso_key_head_slug_key UNIQUE (scheme_id, rso_key, head_slug);
    END IF;
END
$rso_tgt_uniq$;

-- ─── 6. RSO active/inactive status ─────────────────────────────────────
--   Lets an admin dismiss an RSO from the "sold/kitty but no target set"
--   alert. Keyed by emp-code rso_key, independent of any scheme — works even
--   for RSOs that have no salary/target row yet. is_active=false → hidden
--   from the alert.
CREATE TABLE IF NOT EXISTS targets.rso_status (
    rso_key    TEXT PRIMARY KEY,             -- 'E:<emp_code>'
    is_active  BOOLEAN NOT NULL DEFAULT TRUE,
    rso_name   TEXT,
    updated_by TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Separate from the manager-editable alert flag. Super Admin removes an RSO
-- from target entry from a chosen month onward; all saved pay/history stays.
ALTER TABLE targets.rso_status ADD COLUMN IF NOT EXISTS target_removed_from_month DATE;
ALTER TABLE targets.rso_status ADD COLUMN IF NOT EXISTS target_removal_revision INTEGER NOT NULL DEFAULT 0;

/* ═══════════════════════════════════════════════════════════════════════
   PHASE 2 — INCENTIVE CONFIG (RSO). Per Monthly Scheme, edit/lock/save.
   Slabs, tag bonuses, gates and base settings all CHANGE monthly → stored as
   data, never hardcoded. staff_class defaults 'rso' (extensible to showroom
   staff later). Payout COMPUTATION is a separate later step. See
   /docs/target-vs-achievement.md §5.
   ─────────────────────────────────────────────────────────────────── */

-- Slab ladders per head (kitty / diamond / antique / collection)
CREATE TABLE IF NOT EXISTS targets.incentive_slabs (
    id            SERIAL PRIMARY KEY,
    scheme_id     INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    head_slug     TEXT     NOT NULL,                      -- kitty | diamond | antique | collection
    staff_class   TEXT     NOT NULL DEFAULT 'rso',
    tier          SMALLINT NOT NULL,                      -- order 1..n (ascending threshold)
    threshold_pct NUMERIC(14,8) NOT NULL,                 -- % at/above which this slab applies (0 = floor): achievement, or showroom share (see basis)
    rate          NUMERIC(18,8) NOT NULL,                 -- the % (5 = 5%) OR flat ₹ amount
    rate_type     TEXT     NOT NULL DEFAULT 'pct' CHECK (rate_type IN ('pct','flat')),
    -- What threshold_pct is measured on, for the RSO Diamond / Antique ladders (owner 9-Oct-2026).
    -- Every row of a head carries the same value; it is read from the head's tier-1 row.
    --   'own_target'     = RSO's own category sale ÷ RSO's own head target        (the default, and every month before Oct-2026)
    --   'showroom_share' = showroom's category sale ÷ showroom's TOTAL sale (actual, not target)
    -- Read for staff_class 'rso' only: a staff row always stores the default and it means nothing there.
    basis         TEXT     NOT NULL DEFAULT 'own_target',
    note          TEXT,
    UNIQUE (scheme_id, head_slug, staff_class, tier)
);
ALTER TABLE targets.incentive_slabs ADD COLUMN IF NOT EXISTS basis TEXT NOT NULL DEFAULT 'own_target';
CREATE INDEX IF NOT EXISTS idx_inc_slabs_scheme ON targets.incentive_slabs (scheme_id);

-- Tag-number bonus: extra rate on line items whose numeric TAG ID is at or below the threshold
-- (owner 28-Jun-2026; it is the tag number, never a rupee value)
CREATE TABLE IF NOT EXISTS targets.incentive_tag_bonuses (
    id            SERIAL PRIMARY KEY,
    scheme_id     INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    head_slug     TEXT     NOT NULL,                      -- diamond | antique | ...
    staff_class   TEXT     NOT NULL DEFAULT 'rso',
    main_category TEXT,                                   -- optional: restrict to a _main_category slug
    tag_threshold NUMERIC(14,2) NOT NULL,                 -- e.g. 40000
    bonus_pct     NUMERIC(12,8) NOT NULL,                 -- extra % (e.g. 0.50)
    min_tier      SMALLINT NOT NULL DEFAULT 1,            -- applies from this slab tier upward
    note          TEXT
);
CREATE INDEX IF NOT EXISTS idx_inc_tagbonus_scheme ON targets.incentive_tag_bonuses (scheme_id);

-- Gates / modifiers: drop N slabs when a metric misses its threshold
CREATE TABLE IF NOT EXISTS targets.incentive_gates (
    id            SERIAL PRIMARY KEY,
    scheme_id     INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    head_slug     TEXT     NOT NULL,                      -- head whose incentive is reduced
    staff_class   TEXT     NOT NULL DEFAULT 'rso',
    gate_metric   TEXT     NOT NULL,                      -- store_total_sale | store_category_sale | kitty_vs_store_kitty | collection
    gate_category TEXT,                                   -- for store_category_sale
    threshold_pct NUMERIC(14,8) NOT NULL,                 -- e.g. 80, 75
    slabs_down    SMALLINT NOT NULL DEFAULT 1,            -- magnitude for BOTH directions (see direction)
    direction     TEXT     NOT NULL DEFAULT 'down',       -- 'down': metric < threshold → slabs down · 'up': metric ≥ threshold → slabs up (owner 2026-07-05)
    note          TEXT
);
ALTER TABLE targets.incentive_gates ADD COLUMN IF NOT EXISTS direction TEXT NOT NULL DEFAULT 'down';
CREATE INDEX IF NOT EXISTS idx_inc_gates_scheme ON targets.incentive_gates (scheme_id);

-- Scheme-level incentive base settings (kitty net/instalment/premature)
CREATE TABLE IF NOT EXISTS targets.incentive_settings (
    scheme_id             INTEGER PRIMARY KEY REFERENCES targets.schemes(id) ON DELETE CASCADE,
    kitty_basis           TEXT    NOT NULL DEFAULT 'net_after_refund' CHECK (kitty_basis IN ('net_after_refund','gross')),
    kitty_from_instalment SMALLINT NOT NULL DEFAULT 6,
    premature_on_net      BOOLEAN NOT NULL DEFAULT TRUE,
    kitty_negative_deduct_pct NUMERIC(12,8) NOT NULL DEFAULT 0,  -- if net (new−pre) < 0, deduct this % of |net| from incentive
    kitty_periods_count   SMALLINT NOT NULL DEFAULT 1,          -- RSO kitty: 1 = monthly (legacy); K≥2 = month split into K day-windows, target = monthly ÷ K each
    -- How a negative kitty WINDOW is cut (K≥2 only; owner 2026-07-31):
    --   'fixed_pct'        = kitty_negative_deduct_pct on |net|                       (legacy, default)
    --   'prev_period_slab' = the rate of the nearest EARLIER window that actually paid (gate-shifted rate);
    --                        none found → kitty_negative_deduct_pct is the fallback
    --   'carry_next_period' = a negative window's Final Value (net + what it carried in) pays 0, is not cut and
    --                        is carried into the next window; the LAST window's negative Final Value is cut
    --                        kitty_negative_deduct_pct and never crosses a month (owner 16-Oct-2026).
    --                        K = 1: the month is that last cycle, a negative month is cut as fixed_pct cuts it.
    --                        A window that has not started (IST) is not computed: no carry into it, no cut.
    --                        migrations/2026_10_16_kitty_carry_next_period.sql widens an older database's CHECK.
    kitty_negative_basis  TEXT NOT NULL DEFAULT 'fixed_pct' CHECK (kitty_negative_basis IN ('fixed_pct','prev_period_slab','carry_next_period')),
    -- "Kitty on bill" rule of the month (owner 9-Oct-2026), stored whole as the save normalised it:
    --   { enabled, min_share_pct, amount_gold_plain, amount_antique, amount_diamond, mix: { <items on the bill>: <rate> ×7 }, others_as, base }
    -- A sale bill whose Kitty (SLS discount + Draw discount) is at least min_share_pct % of the bill value
    -- earns ONE flat amount, at the rate its item mix maps to. NULL = never set for this month (no such head).
    -- base (owner 10-Oct-2026) says what the bill value is: 'mrp_with_tax' (the bill's MRP with tax) or
    -- 'final_price_with_tax' (its final sale price with tax). A rule stored before that day has no base
    -- and is on the final sale price.
    kitty_bill            JSONB,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by            TEXT
);
ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_periods_count SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_negative_basis TEXT NOT NULL DEFAULT 'fixed_pct';
ALTER TABLE targets.incentive_settings ADD COLUMN IF NOT EXISTS kitty_bill JSONB;

-- Special-tag incentives: specific (main_category, tag_id) line items that
-- earn their OWN rate INSTEAD of the head slab (CSV-uploaded; change monthly).
CREATE TABLE IF NOT EXISTS targets.incentive_special_tags (
    id            SERIAL PRIMARY KEY,
    scheme_id     INTEGER NOT NULL REFERENCES targets.schemes(id) ON DELETE CASCADE,
    staff_class   TEXT     NOT NULL DEFAULT 'rso',
    main_category TEXT,                                    -- canonical slug (pjws = antique); optional
    tag_id        TEXT     NOT NULL,                       -- matches sales.transactions.tagid
    rate          NUMERIC(18,8) NOT NULL,                  -- % OR flat ₹
    rate_type     TEXT     NOT NULL DEFAULT 'pct' CHECK (rate_type IN ('pct','flat')),
    note          TEXT
);
CREATE INDEX IF NOT EXISTS idx_inc_special_scheme ON targets.incentive_special_tags (scheme_id);
CREATE INDEX IF NOT EXISTS idx_inc_special_tag    ON targets.incentive_special_tags (scheme_id, tag_id);

/* Widen the incentive RATE + THRESHOLD columns on databases created before
   2026-09-06. They were NUMERIC(_,4) and NUMERIC(_,2), so Postgres silently
   ROUNDED anything finer on INSERT: a Floor-Manager diamond rate of 0.00025
   came back 0.0003 and an antique 0.00005 came back 0.0001 — the admin's
   number was lost at Save with no error. These are % values, not money, so
   they need real decimals.
   Guarded on numeric_scale so a boot-migrate on an already-widened DB skips
   the ALTER (ALTER TYPE rewrites the table + takes an exclusive lock). */
DO $inc_rate_scale$
DECLARE
    c RECORD;
BEGIN
    FOR c IN
        SELECT * FROM (VALUES
            ('incentive_slabs',        'rate',                      'NUMERIC(18,8)'),
            ('incentive_special_tags', 'rate',                      'NUMERIC(18,8)'),
            ('incentive_tag_bonuses',  'bonus_pct',                 'NUMERIC(12,8)'),
            ('incentive_settings',     'kitty_negative_deduct_pct', 'NUMERIC(12,8)'),
            ('incentive_slabs',        'threshold_pct',             'NUMERIC(14,8)'),
            ('incentive_gates',        'threshold_pct',             'NUMERIC(14,8)')
        ) AS v(tbl, col, newtype)
    LOOP
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'targets' AND table_name = c.tbl
               AND column_name = c.col AND numeric_scale < 8
        ) THEN
            EXECUTE format('ALTER TABLE targets.%I ALTER COLUMN %I TYPE %s', c.tbl, c.col, c.newtype);
        END IF;
    END LOOP;
END
$inc_rate_scale$;

/* ─── Phase 3 (scoring) tables will be added in a later migration. ─── */
