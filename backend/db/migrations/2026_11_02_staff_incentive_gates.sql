-- Staff gates use the existing targets.incentive_gates.staff_class column.
-- This marker distinguishes an untouched legacy staff plan (implicit sale
-- below 80% drops Diamond/Antique one slab) from a deliberate saved empty
-- gate list. No rules are copied into existing months and no payout changes.
ALTER TABLE targets.schemes
    ADD COLUMN IF NOT EXISTS staff_incentive_gates_configured TEXT[] NOT NULL DEFAULT '{}';
