/* ─────────────────────────────────────────────────────────────────────
   Let the daily ledger record a PARTIAL run instead of dying on one.

   WIDENS ONE CHECK CONSTRAINT. Adds 'partial' to the permitted values of
   analytics.ledger_sync_log.status. Drops no data, rewrites no row, and
   every existing row stays valid (the set only grows). Idempotent, so it
   is safe on every deploy.

   Why
   ---
   computeLedgerForDate closes its audit row with

       missing.length ? 'partial' : 'success'

   deliberately: a run that skipped a showroom is NOT a clean success, and
   Sync Health is supposed to say "built 7 of 8 — N18 missing" rather than
   show a green tick. But the constraint only ever allowed
   ('running','success','failed'), so that UPDATE threw

       new row for relation "ledger_sync_log" violates check constraint
       "ledger_sync_log_status_check"

   and took the WHOLE ledger run down with it. The cron then retried every
   900s indefinitely.

   That is the worst possible failure mode: the exact situation this
   pipeline exists to surface — a missing showroom — is the one situation
   that destroys the report instead of flagging it.

   Observed in production on 2026-09-11: ledger_date 2026-09-10 failed 81
   consecutive times because snap(2026-09-11) was missing N18. It only
   recovered once N18's snapshot was healed, at which point the branch was
   no longer missing and the 'partial' path stopped being reached. The
   defect itself was never fixed — it was merely no longer triggered.

   'partial' is already an established status elsewhere in this codebase
   (schemeCallingSource.service.js, whatsappBusiness.service.js), so the
   service code is right and the constraint was the outlier.

   Keep backend/db/analytics-schema.sql in step with this file — its
   CREATE TABLE is IF NOT EXISTS, so it only shapes a fresh database.
   ───────────────────────────────────────────────────────────────────── */

ALTER TABLE analytics.ledger_sync_log
    DROP CONSTRAINT IF EXISTS ledger_sync_log_status_check;

ALTER TABLE analytics.ledger_sync_log
    ADD CONSTRAINT ledger_sync_log_status_check
    CHECK (status IN ('running', 'success', 'failed', 'partial'));
