-- Migration: remove the original built-in Vendor Brief specification values.
--
-- Safety:
--   - Schema-qualified and transaction-wrapped.
--   - Deletes only exact rows attributed to the original System seed.
--   - User-created options and historical fulfilment snapshots are untouched.
--   - Idempotent: rerunning it deletes zero rows after the first successful run.

BEGIN;

WITH seeded_defaults(option_type, value) AS (
    VALUES
        ('gold_carat', '14K'),
        ('gold_carat', '18K'),
        ('gold_carat', '22K'),
        ('gold_color', 'Yellow'),
        ('gold_color', 'White'),
        ('gold_color', 'Rose'),
        ('diamond_color', 'D'),
        ('diamond_color', 'E'),
        ('diamond_color', 'F'),
        ('diamond_color', 'G'),
        ('diamond_color', 'H'),
        ('diamond_color', 'I'),
        ('diamond_color', 'J'),
        ('diamond_color', 'K'),
        ('diamond_color', 'L'),
        ('diamond_color', 'M'),
        ('diamond_clarity', 'FL'),
        ('diamond_clarity', 'IF'),
        ('diamond_clarity', 'VVS1'),
        ('diamond_clarity', 'VVS2'),
        ('diamond_clarity', 'VS1'),
        ('diamond_clarity', 'VS2'),
        ('diamond_clarity', 'SI1'),
        ('diamond_clarity', 'SI2'),
        ('diamond_clarity', 'I1'),
        ('diamond_clarity', 'I2'),
        ('diamond_clarity', 'I3')
), removed AS (
    DELETE FROM orders.advance_order_spec_options AS option
    USING seeded_defaults AS seeded
    WHERE option.option_type = seeded.option_type
      AND option.value = seeded.value
      AND option.created_by_type = 'system'
      AND option.created_by_id IS NULL
      AND option.created_by_name = 'System'
    RETURNING option.id
)
SELECT COUNT(*) AS removed_system_defaults
FROM removed;

COMMIT;

-- Verification: review any other System-authored options that remain.
SELECT option_type, value
FROM orders.advance_order_spec_options
WHERE created_by_type = 'system'
  AND created_by_id IS NULL
  AND created_by_name = 'System'
ORDER BY option_type, sort_order, value;
