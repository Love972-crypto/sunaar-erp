-- From Nov 2026 a showroom's Target vs Achievement sale (and the achievement %,
-- ratio targets and payout gates built on it) counts Gold Plain + Diamond +
-- Antique / PJWS only. Others master categories listed here per month
-- (trimmed, upper case) are added back. Empty = none, the default.
-- Months before Nov 2026 ignore this column, so no past figure changes.
ALTER TABLE targets.schemes
    ADD COLUMN IF NOT EXISTS sale_included_others TEXT[] NOT NULL DEFAULT '{}';
