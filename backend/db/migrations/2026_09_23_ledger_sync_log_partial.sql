-- W5-08 / U096: the Daily Stock Ledger build records a run that skipped a
-- roster showroom as status 'partial' (ledgerStorage.service.js), with the
-- missing codes in `error`, and then queues each missing showroom in
-- analytics.ledger_branch_heal_queue. The original CHECK allowed only
-- running / success / failed, so that UPDATE threw, the run was left
-- 'running' and the missing showroom was never queued for heal.
--
-- This widens the CHECK to running / success / partial / failed.
-- analytics-schema.sql and migrations/2026_05_28_analytics_ledger.sql carry
-- the same list, so fresh builds match. ledgerDaily.js already treats any
-- status other than 'success' as a retry, which is intended.
--
-- The old CHECK is found by what it is, not by its name. PostgreSQL names
-- the inline column CHECK ledger_sync_log_status_check, but a table built by
-- hand can carry the same rule under another name; dropping only the usual
-- name would leave that one in place, still refusing 'partial' with no error
-- here. So every CHECK that constrains the status column alone, lists the
-- build states, and does not allow all four is dropped by its real name.
-- A CHECK that also reads another column, and the sync_kind CHECK, are
-- never touched. ledger_sync_log_status_check is then added if it is absent.
--
-- migrate.js does not create the analytics schema (it comes from
-- 2026_05_28_analytics_ledger.sql), so the change is guarded: a database
-- without analytics.ledger_sync_log is left untouched. On a table that
-- already allows 'partial' nothing is dropped or added, so a re-run takes
-- no lock and re-validates nothing.
-- Idempotent and schema-qualified: safe to re-run on every deploy.
-- Applying it in production needs separate deployment authorisation.
BEGIN;

DO $ledger_sync_log_partial$
DECLARE
    stale RECORD;
BEGIN
    /* Checked on its own first: the lookups below cast the table name to
       regclass, which would raise on a missing table. */
    IF to_regclass('analytics.ledger_sync_log') IS NULL THEN
        RETURN;
    END IF;

    FOR stale IN
        SELECT con.conname
          FROM pg_catalog.pg_constraint con
          JOIN pg_catalog.pg_attribute att
            ON att.attrelid = con.conrelid
           AND att.attname  = 'status'
           AND NOT att.attisdropped
         WHERE con.conrelid = 'analytics.ledger_sync_log'::regclass
           AND con.contype  = 'c'
           AND con.conkey   = ARRAY[att.attnum]::int2[]      -- the status column alone
           AND pg_catalog.pg_get_constraintdef(con.oid) ~ '''(running|success|failed)'''
           AND NOT (    pg_catalog.pg_get_constraintdef(con.oid) LIKE '%''running''%'
                    AND pg_catalog.pg_get_constraintdef(con.oid) LIKE '%''success''%'
                    AND pg_catalog.pg_get_constraintdef(con.oid) LIKE '%''partial''%'
                    AND pg_catalog.pg_get_constraintdef(con.oid) LIKE '%''failed''%')
    LOOP
        EXECUTE pg_catalog.format('ALTER TABLE analytics.ledger_sync_log DROP CONSTRAINT %I', stale.conname);
    END LOOP;

    IF NOT EXISTS (
           SELECT 1 FROM pg_catalog.pg_constraint
            WHERE conrelid = 'analytics.ledger_sync_log'::regclass
              AND conname  = 'ledger_sync_log_status_check'
       ) THEN
        ALTER TABLE analytics.ledger_sync_log ADD CONSTRAINT ledger_sync_log_status_check
            CHECK (status IN ('running','success','partial','failed'));
    END IF;
END
$ledger_sync_log_partial$;

COMMIT;
