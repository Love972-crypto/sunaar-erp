-- RSO Kitty: a negative cycle carries to the next cycle (owner 16-Oct-2026).
--
-- targets.incentive_settings.kitty_negative_basis gets a third value,
-- 'carry_next_period' ("Carry to next cycle, cut on last" on Set RSO
-- Incentive): a negative Kitty window is not cut, it pays 0 and its Final
-- Value is carried into the next window of the same month; the last
-- window's negative Final Value is cut at the Deduct % and never crosses
-- a month (owner 16-Oct-2026, 09:05, replacing the morning's "dropped, no
-- cut"; the engine decides that, this file only widens the CHECK).
-- 'fixed_pct' and 'prev_period_slab' are unchanged, so every old month pays
-- what it paid.
--
-- targets-schema.sql now lists the three values in its inline CHECK, but
-- CREATE TABLE IF NOT EXISTS does not change a table that is already there,
-- so a database built before this day still refuses the new value and the
-- save of such a month fails. This widens that CHECK.
--
-- The old CHECK is found by what it is, not by its name. PostgreSQL names
-- the inline column CHECK incentive_settings_kitty_negative_basis_check, but
-- a table built by hand can carry the same rule under another name; dropping
-- only the usual name would leave that one in place, still refusing
-- 'carry_next_period' with no error here. So every CHECK that constrains the
-- kitty_negative_basis column alone, lists one of its values, and does not
-- allow all three is dropped by its real name. A CHECK that also reads
-- another column, and the kitty_basis CHECK, are never touched.
-- incentive_settings_kitty_negative_basis_check is then added if it is
-- absent: a database whose column was added by the ALTER below the CREATE
-- TABLE (no CHECK at all) ends with the same rule a fresh build has. Every
-- stored row passes it, because the save writes only one of the three.
--
-- Guarded: a database without targets.incentive_settings, or without the
-- column, is left untouched (targets-schema.sql, which runs before this file
-- in migrate.js, creates both). On a table that already allows all three
-- values nothing is dropped or added, so a re-run takes no lock and
-- re-validates nothing.
-- Idempotent and schema-qualified: safe to re-run on every deploy.
-- Applying it in production needs separate deployment authorisation.
BEGIN;

DO $kitty_carry_next_period$
DECLARE
    stale RECORD;
BEGIN
    /* Checked on its own first: the lookups below cast the table name to
       regclass, which would raise on a missing table. */
    IF to_regclass('targets.incentive_settings') IS NULL THEN
        RETURN;
    END IF;
    IF NOT EXISTS (
           SELECT 1 FROM pg_catalog.pg_attribute
            WHERE attrelid = 'targets.incentive_settings'::regclass
              AND attname  = 'kitty_negative_basis'
              AND NOT attisdropped
       ) THEN
        RETURN;
    END IF;

    FOR stale IN
        SELECT con.conname
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_attribute att
            ON att.attrelid = con.conrelid
           AND att.attname  = 'kitty_negative_basis'
           AND NOT att.attisdropped
         WHERE con.conrelid = 'targets.incentive_settings'::regclass
           AND con.contype  = 'c'
           AND con.conkey   = ARRAY[att.attnum]::int2[]      -- the kitty_negative_basis column alone
           AND pg_catalog.pg_get_constraintdef(con.oid) ~ '''(fixed_pct|prev_period_slab|carry_next_period)'''
           AND NOT (    pg_catalog.pg_get_constraintdef(con.oid) LIKE '%''fixed\_pct''%'
                    AND pg_catalog.pg_get_constraintdef(con.oid) LIKE '%''prev\_period\_slab''%'
                    AND pg_catalog.pg_get_constraintdef(con.oid) LIKE '%''carry\_next\_period''%')
    LOOP
        EXECUTE pg_catalog.format('ALTER TABLE targets.incentive_settings DROP CONSTRAINT %I', stale.conname);
    END LOOP;

    IF NOT EXISTS (
           SELECT 1 FROM pg_catalog.pg_constraint
            WHERE conrelid = 'targets.incentive_settings'::regclass
              AND conname  = 'incentive_settings_kitty_negative_basis_check'
       ) THEN
        ALTER TABLE targets.incentive_settings ADD CONSTRAINT incentive_settings_kitty_negative_basis_check
            CHECK (kitty_negative_basis IN ('fixed_pct','prev_period_slab','carry_next_period'));
    END IF;
END
$kitty_carry_next_period$;

COMMIT;
