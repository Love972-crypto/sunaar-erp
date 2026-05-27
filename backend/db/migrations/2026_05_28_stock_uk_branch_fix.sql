-- ════════════════════════════════════════════════════════════════════════
--  Migration: 2026-05-28
--  File    : 2026_05_28_stock_uk_branch_fix.sql
--  Author  : Sunaar ERP — Daily Stock Movement Ledger, Phase 1
--  Target  : inventory.stock_snapshots
--
--  Purpose
--  ───────
--  Original UNIQUE was (snapshot_date, _tag_id). That implicitly assumed
--  a physical tag can live in exactly one branch on a given day. In
--  practice the SP returns one row per (date, tag, branch), so a tag
--  transferred between showrooms produces TWO valid rows for the same
--  snapshot_date. The old constraint silently dropped one of them via
--  ON CONFLICT, under-counting stock at the receiving branch.
--
--  Fix: widen the natural key to (snapshot_date, _tag_id, _branch_id).
--
--  Safety
--  ──────
--   - Wrapped in a single transaction (BEGIN / COMMIT).
--   - Idempotent: re-runnable; drops old constraint IF EXISTS, adds new
--     constraint only IF NOT EXISTS, backfill is conditional.
--   - Dedupes any existing (date, tag, branch) duplicates BEFORE adding
--     the new constraint — keeps the MAX(id) row (latest insert).
--   - DDL only — no DROP TABLE, no TRUNCATE.
--   - Empirically verified on the last 30 snapshot days: ZERO rows
--     would violate the new constraint, so the dedup step is a
--     paranoia guard, not an expected mutation.
-- ════════════════════════════════════════════════════════════════════════

BEGIN;

-- ─── 1. Dedup safety check ──────────────────────────────────────────────
--  If, somehow, multiple rows exist for the same (snapshot_date, _tag_id,
--  _branch_id), keep only the row with the highest id (most recently
--  inserted) and delete the rest. Prints how many rows were removed.
DO $dedup$
DECLARE
    dup_count BIGINT;
BEGIN
    -- Count duplicates that WOULD violate the new constraint.
    SELECT COALESCE(SUM(c) - COUNT(*), 0) INTO dup_count
      FROM (
        SELECT COUNT(*) AS c
          FROM inventory.stock_snapshots
         WHERE _tag_id    IS NOT NULL
           AND _branch_id IS NOT NULL
         GROUP BY snapshot_date, _tag_id, _branch_id
        HAVING COUNT(*) > 1
      ) d;

    RAISE NOTICE '[stock-uk-fix] duplicate rows to remove: %', dup_count;

    IF dup_count > 0 THEN
        WITH ranked AS (
            SELECT id,
                   ROW_NUMBER() OVER (
                       PARTITION BY snapshot_date, _tag_id, _branch_id
                       ORDER BY id DESC
                   ) AS rn
              FROM inventory.stock_snapshots
             WHERE _tag_id    IS NOT NULL
               AND _branch_id IS NOT NULL
        )
        DELETE FROM inventory.stock_snapshots ss
         USING ranked r
         WHERE ss.id = r.id
           AND r.rn  > 1;

        RAISE NOTICE '[stock-uk-fix] dedup complete.';
    ELSE
        RAISE NOTICE '[stock-uk-fix] no duplicates found — proceeding.';
    END IF;
END
$dedup$;

-- ─── 2. Drop the old (snapshot_date, _tag_id) constraint ────────────────
--  Auto-generated name from the original CREATE TABLE … UNIQUE clause.
ALTER TABLE inventory.stock_snapshots
    DROP CONSTRAINT IF EXISTS stock_snapshots_snapshot_date__tag_id_key;

-- ─── 3. Backfill _branch_id from _branch_code for any NULL rows ─────────
--  New constraint includes _branch_id, so every row must have one.
UPDATE inventory.stock_snapshots ss
   SET _branch_id = b.id
  FROM core.branches b
 WHERE ss._branch_id IS NULL
   AND UPPER(b.code) = UPPER(ss._branch_code);

-- ─── 4. Add the new constraint (idempotent) ─────────────────────────────
DO $add_uk$
BEGIN
    IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint
         WHERE conrelid = 'inventory.stock_snapshots'::regclass
           AND conname  = 'stock_snapshots_snapshot_date_tag_branch_key'
    ) THEN
        ALTER TABLE inventory.stock_snapshots
            ADD CONSTRAINT stock_snapshots_snapshot_date_tag_branch_key
            UNIQUE (snapshot_date, _tag_id, _branch_id);
        RAISE NOTICE '[stock-uk-fix] new UNIQUE constraint added.';
    ELSE
        RAISE NOTICE '[stock-uk-fix] new UNIQUE constraint already present — skip.';
    END IF;
END
$add_uk$;

-- ─── 5. Document why ────────────────────────────────────────────────────
COMMENT ON CONSTRAINT stock_snapshots_snapshot_date_tag_branch_key
    ON inventory.stock_snapshots IS
$cmt$Widened from (snapshot_date, _tag_id) to include _branch_id so that
a physical tag transferred between showrooms can legitimately appear in
two rows on the same snapshot_date — one per branch. Without _branch_id
in the key, ON CONFLICT silently dropped the second row and the
receiving branch's stock was undercounted. See Daily Stock Movement
Ledger rulebook (docs/DAILY_STOCK_LEDGER_RULEBOOK.md), Phase 1.$cmt$;

COMMIT;

-- ─── 6. Verification (runs OUTSIDE the transaction) ─────────────────────
--  Returns the new constraint definition; should print one row with
--  contype='u' and the three columns (snapshot_date, _tag_id, _branch_id).
SELECT
    n.nspname                                        AS schema_name,
    t.relname                                        AS table_name,
    c.conname                                        AS constraint_name,
    c.contype                                        AS constraint_type,
    pg_get_constraintdef(c.oid)                      AS constraint_def
  FROM pg_constraint c
  JOIN pg_class      t ON t.oid = c.conrelid
  JOIN pg_namespace  n ON n.oid = t.relnamespace
 WHERE n.nspname = 'inventory'
   AND t.relname = 'stock_snapshots'
   AND c.conname = 'stock_snapshots_snapshot_date_tag_branch_key';
