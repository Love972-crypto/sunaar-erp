-- Owner decision (seventh batch, W1-02 follow-up): a vendor "Dispatched" step
-- for catalog and replacement orders, between confirmed_by_vendor and receipt.
-- The owning vendor (or inventory/admin on its behalf) records the dispatch
-- date and reference. Dispatched pieces stay an incoming commitment until a
-- receipt is verified; capacity is never released by order status.
-- Additive and idempotent: safe to re-run on every deploy.
BEGIN;

ALTER TABLE vendors.orders ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
ALTER TABLE vendors.orders ADD COLUMN IF NOT EXISTS dispatch_reference TEXT;
ALTER TABLE vendors.orders ADD COLUMN IF NOT EXISTS dispatched_by_type VARCHAR(10);
ALTER TABLE vendors.orders ADD COLUMN IF NOT EXISTS dispatched_by_id INTEGER;

DO $vo_dispatch$
BEGIN
    /* Widen the status CHECK once. vendors-schema.sql now also requires
       dispatched in its skip guard, so a later boot of that file never
       narrows this list. This file stays safe to re-run after that schema. */
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'vendors.orders'::regclass
           AND contype  = 'c'
           AND conname  = 'vendors_orders_status_check'
           AND pg_get_constraintdef(oid) LIKE '%dispatched%'
           AND pg_get_constraintdef(oid) LIKE '%pending_approval%'
           AND pg_get_constraintdef(oid) LIKE '%rejected_by_approver%'
    ) THEN
        ALTER TABLE vendors.orders DROP CONSTRAINT IF EXISTS orders_status_check;
        ALTER TABLE vendors.orders DROP CONSTRAINT IF EXISTS vendors_orders_status_check;
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_status_check
            CHECK (status IN ('draft_cart','pending_approval','sent_to_vendor',
                              'confirmed_by_vendor','dispatched','rejected_by_vendor',
                              'rejected_by_approver','cancelled_by_manager','completed'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'vendors.orders'::regclass
           AND conname  = 'vendors_orders_dispatched_by_type_check'
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_dispatched_by_type_check
            CHECK (dispatched_by_type IS NULL OR dispatched_by_type IN ('admin','employee','vendor'));
    END IF;

    /* A dispatched order always names when and under which reference it left
       the vendor. No existing row is dispatched, so the check validates at once. */
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'vendors.orders'::regclass
           AND conname  = 'vendors_orders_dispatch_recorded_check'
    ) THEN
        ALTER TABLE vendors.orders
            ADD CONSTRAINT vendors_orders_dispatch_recorded_check
            CHECK ((dispatch_reference IS NULL OR BTRIM(dispatch_reference) <> '')
               AND (status <> 'dispatched' OR (dispatched_at IS NOT NULL AND dispatch_reference IS NOT NULL)));
    END IF;
END
$vo_dispatch$;

-- In-transit ageing (dispatch to receipt) reads exactly this predicate.
CREATE INDEX IF NOT EXISTS idx_vo_dispatched
    ON vendors.orders (dispatched_at)
    WHERE status = 'dispatched';

COMMIT;
