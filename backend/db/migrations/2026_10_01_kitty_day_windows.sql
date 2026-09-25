-- Kitty day windows (owner decision 24-Sep-2026: "Haan, roz ka record lo").
--
-- Every Kitty sync also runs SP_RSO-Wise-New-AND-PreMatured-Reports_HO over
-- one IST calendar day (today and yesterday), so FTD on Home and Sales shows
-- that day's gross new value and new accounts instead of "FTD not available".
-- The SP takes any @FromDateInpuT / @ToDateInput range (the RSO periods
-- already run it over 1-10, 11-20, ...), so a day is simply from = to.
--
-- No new table: the day rows live in kitty.period_performance beside the
-- 1..K RSO periods, marked window_kind = 'day', with
--   period_no    = minus the day of the month (-1 .. -31), so it can never be
--                  a period number and the primary key stays as it is;
--   period_start = period_end = the day; period_month = that day's month.
-- The CHECK keeps the two kinds apart for good. Readers of the periods
-- (incentive engine, period sync, Kitty range read) filter period_no > 0, so a
-- day is never summed into P1..PK or the month total; the month figure stays
-- in kitty.monthly_performance, untouched.
--
-- Apply BEFORE (or with) the code that writes day windows. Until it is
-- applied the sync skips the day windows (no SP call, a console warning) and
-- FTD keeps showing the covering period, exactly as before.
-- Needs kitty.period_performance from kitty-schema.sql, so it runs after it.
-- Idempotent: safe to re-run.
--
-- ROLLBACK — read before deploying older code. The column alone is harmless
-- to older code (it defaults to 'period'), but day ROWS are not: code without
-- the period_no > 0 filters (targets.service.js kittyStoredWindows /
-- kittyPeriodsByRso before this change) reads every row of a month as a
-- period, so today's and yesterday's day rows make every K >= 2 month's
-- periods look stale and RSO Kitty incentive silently falls back to the
-- monthly path. KITTY_DAY_WINDOWS=off only stops NEW day rows. So, in order:
--   1. set KITTY_DAY_WINDOWS=off and restart (no more day rows are written),
--   2. DELETE FROM kitty.period_performance WHERE window_kind = 'day'
--   3. only then deploy the older code.
-- Past days are also frozen: a day is re-synced only until the next IST day
-- ends, and there is no backfill of days before this migration.

BEGIN;

ALTER TABLE kitty.period_performance
    ADD COLUMN IF NOT EXISTS window_kind TEXT NOT NULL DEFAULT 'period';

ALTER TABLE kitty.period_performance DROP CONSTRAINT IF EXISTS period_performance_window_kind_check;
ALTER TABLE kitty.period_performance
    ADD CONSTRAINT period_performance_window_kind_check
    CHECK ((window_kind = 'period' AND period_no >= 1)
        OR (window_kind = 'day'
            AND period_start = period_end
            AND period_no = -EXTRACT(DAY FROM period_start)::int
            AND period_month = date_trunc('month', period_start)::date));

CREATE INDEX IF NOT EXISTS idx_kitty_pp_day
    ON kitty.period_performance (period_start, _branch_id) WHERE window_kind = 'day';

COMMENT ON COLUMN kitty.period_performance.window_kind IS
    'period = one of the month''s 1..K RSO incentive periods (period_no >= 1). '
    'day = one IST calendar day recorded for FTD (period_no = -day of month, '
    'period_start = period_end). Never add the two kinds together.';

COMMIT;
