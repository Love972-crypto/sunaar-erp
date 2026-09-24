-- ═══════════════════════════════════════════════════════════════════════
-- Branch roster — one canonical answer to "which branches exist, and since
-- when?"
--
-- WHY THIS EXISTS (incident 2026-08-19, N18 Sector 18 Noida)
--   A branch is registered in core.branches first and starts trading weeks
--   later. N18 was registered 2026-07-25 and opened 2026-08-15 — 21 days.
--   JMI: registered 2026-05-29, opened 2026-07-19 — 51 days.
--
--   During that gap, and often long after it, the branch is invisible,
--   because ~20 screens and 6 healers answer "which branches exist?" by
--   running DISTINCT _branch_id over their OWN fact table. A branch with no
--   data in the window does not exist. The healers are the worst case: they
--   seed their expected-branch set from their own branch_day_sync, so a
--   branch that never synced can never be detected as missing — the one
--   case the healer exists for is the one case it is blind to.
--
--   The mirror-image failure is just as bad: read core.branches with no
--   start guard and you fabricate zeros and gaps for dates before the
--   branch existed (N18 currently renders a -4,421 piece norm "shortage"
--   that is 100% invented, and 168 un-healable heal cells re-arm every
--   6 hours forever).
--
--   Both failures need the same missing fact: WHEN DID THIS BRANCH START?
--
-- WHY NOT created_at
--   It is a migration seed, not an opening date. CHK/MMK/DLK/PRA/DRG all
--   carry 2026-05-12 while CHK has traded since 2022-03-31.
--
-- WHY NOT crm.customers.created_date in the LEAST()
--   JMI's is 2026-02-10 — five months before its first sale. That is a
--   migrated customer master, not evidence of trading.
--
-- THE THIRD STATE
--   active_since IS NULL means "registered, not yet trading". That is a
--   valid state, NOT an error, and callers must render it as such rather
--   than as zero. See the Branch Roster Contract in AGENTS.md.
--
-- Idempotent — safe to re-run.
-- ═══════════════════════════════════════════════════════════════════════

-- ─── 1. Admin override for the opening date ────────────────────────────
-- Nullable. NULL = derive from data (the COALESCE fallback below). Set it
-- at registration and the branch can be rendered as "opens 15-Aug" from day
-- one, before a single row of its data exists — which is exactly the window
-- where everything currently goes wrong.
ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS opened_on DATE;

-- sells is created here, before the view below selects it. The warehouse
-- update itself lives in 2026_09_28_branch_sells.sql, which must run first.
-- Appended on the view for the same reason as state: a later deploy that
-- omits it dies with "cannot drop columns from view".
ALTER TABLE core.branches
    ADD COLUMN IF NOT EXISTS sells BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN core.branches.opened_on IS
    'Admin-set opening date. NULL = derive from first activity across the '
    'pipelines (see core.v_active_branches.active_since). Never use '
    'created_at for this — it is a migration seed on pre-2026-05 branches.';

-- ─── 2. The canonical roster ───────────────────────────────────────────
-- EVERY list, count, grid, dropdown, filter and expected-set of branches
-- must read from here. Never from DISTINCT _branch_id over a fact table,
-- never from a config table (store_targets / stock_norm_values /
-- hr.employees), never from a literal in code.
--
-- LEAST() ignores NULL arguments in PostgreSQL, so a branch that has landed
-- in only one pipeline still resolves correctly, and a branch that has
-- landed in none resolves to NULL — the third state.
CREATE OR REPLACE VIEW core.v_active_branches AS
SELECT
    b.id,
    b.code,
    b.name,
    b.city,
    b.is_active,
    b.opened_on,
    COALESCE(
        b.opened_on,
        LEAST(
            (SELECT MIN(t.sale_date)::date
               FROM sales.transactions t            WHERE t._branch_id = b.id),
            (SELECT MIN(s.snapshot_date)
               FROM inventory.stock_snapshots s     WHERE s._branch_id = b.id),
            (SELECT MIN(c.invoice_date)::date
               FROM payments.collections c          WHERE c._branch_id = b.id),
            (SELECT MIN(d.collection_date)::date
               FROM collections.daily_performance d WHERE d._branch_id = b.id)
        )
    ) AS active_since,
    -- Appended LAST on purpose. CREATE OR REPLACE VIEW can only ADD columns at
    -- the end -- it can never drop or reorder them. The live view already
    -- carries state here, so a deploy with this file missing it dies on
    -- "cannot drop columns from view" (2026-09-06). Move it up into its
    -- logical spot next to city and every future deploy breaks the same way;
    -- that would need an explicit DROP VIEW first.
    b.state,
    -- Appended LAST, after state. Same rule: never move this up.
    b.sells
  FROM core.branches b;

COMMENT ON VIEW core.v_active_branches IS
    'Canonical branch roster. active_since = opened_on, else the earliest '
    'real activity across sales / stock / payments / collections. '
    'active_since IS NULL means registered-but-not-yet-trading — a valid '
    'third state, not an error. Never queue, compare, chart or flag a '
    'branch for a date before its active_since. sells = FALSE marks a '
    'warehouse: omit it from selling screens, keep it on stock and '
    'organisation tagged Warehouse.';

-- ─── 3. Supporting indexes ─────────────────────────────────────────────
-- The four correlated MIN subqueries are the cost of this view. Each needs
-- a cheap index-only path on (_branch_id, <date>). stock_snapshots already
-- has idx_stock_branch_id but it leads with snapshot_date DESC, so it does
-- not serve MIN(snapshot_date) per branch.
CREATE INDEX IF NOT EXISTS idx_sales_branch_saledate
    ON sales.transactions (_branch_id, sale_date);
CREATE INDEX IF NOT EXISTS idx_stock_branchid_snapdate
    ON inventory.stock_snapshots (_branch_id, snapshot_date);
CREATE INDEX IF NOT EXISTS idx_paycoll_branch_invdate
    ON payments.collections (_branch_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_colldaily_branch_colldate
    ON collections.daily_performance (_branch_id, collection_date);
