-- U200 (d), OWNER_DECISIONS batch 8 (19-Sep-2026): a separate receipt state
-- 'represented_in_stock' for pieces a reviewer recorded as already in stock
-- (owner decision OQ-07, legacy disposition represented_before_cutover),
-- kept apart from 'reconciled' (pieces reflected by a verified receipt).
-- stockReceipt.service.js RECEIPT_TRANSITIONS lists it as a final state:
-- no receipt ever moves into or out of it through a receipt action.
--
-- This widens inventory.stock_receipts_state_check to the eight states
-- RECEIPT_STATES lists. Needs inventory.stock_receipts from
-- 2026_09_13_stock_receipts.sql and must run after it: that file re-adds the
-- seven-state CHECK on every deploy, and this one widens it again.
--
-- Guarded: a database without inventory.stock_receipts is left untouched,
-- and a CHECK that already allows 'represented_in_stock' is not dropped or
-- re-added, so a re-run takes no lock and re-validates nothing.
-- Idempotent and schema-qualified: safe to re-run on every deploy.
-- Applying it in production needs separate deployment authorisation.
DO $$
BEGIN
    IF to_regclass('inventory.stock_receipts') IS NULL THEN
        RETURN;
    END IF;
    IF EXISTS (
        SELECT 1
          FROM pg_constraint c
         WHERE c.conrelid = 'inventory.stock_receipts'::regclass
           AND c.conname = 'stock_receipts_state_check'
           AND pg_get_constraintdef(c.oid) LIKE '%represented_in_stock%'
    ) THEN
        RETURN;
    END IF;
    ALTER TABLE inventory.stock_receipts DROP CONSTRAINT IF EXISTS stock_receipts_state_check;
    ALTER TABLE inventory.stock_receipts ADD CONSTRAINT stock_receipts_state_check
        CHECK (state IN ('recorded','exception','verified','reconciled','rejected','reversed','resolved','represented_in_stock'));
END
$$;
